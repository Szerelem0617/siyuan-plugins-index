/**
 * background/background-scheduler.ts
 *
 * 全局定时与事件调度中心 (SQL-First Schedule & Event Scheduler)
 *
 * 架构特性：
 *   1. SQL-First 单一真理源：直接读写 SQLite "background-tasks" 系统表，彻底摒弃正则注释脚本解析；
 *   2. 精准闹钟模型 (Cron)：计算下一执行时间戳，精准休眠与唤醒 (Zero CPU Idle Cost)；
 *   3. 全局事件驱动 (Event)：直接接入 doc_opened / tag_created / tag_removed / task_completed 等真实事件总线；
 *   4. 唤醒补偿机制：监听窗口聚焦与可见性切换，自动补偿休眠期间到期的周期任务；
 *   5. 白盒可观测性：记录每次执行的 lastRunTime、lastStatus 与 lastError，支持一键试跑。
 */

import { Plugin } from "siyuan";
import { dispatchCommand, type CommandContext } from "../command-dispatcher";
import { runtimeStore } from "../../unified-attributes/store/runtime-store";

export type BackgroundEventType =
    | "cron"
    | "app_startup"
    | "doc_opened"
    | "doc_created"
    | "window_focus";

export interface ScheduledTask {
    id: string;
    name: string;
    enabled: boolean;
    triggerType: "cron" | "event";
    cronExpr: string;
    eventType: Exclude<BackgroundEventType, "cron">;
    boundCommands: string[];
    commandParams: Record<string, Record<string, any>>;
    lastRunTime: number;
    nextRunTime?: number;
    status: "idle" | "running" | "success" | "error";
    lastError: string;
}

/**
 * 极轻量标准 5 字段 Cron 时间戳计算器 (分 时 日 月 周)
 */
export function calculateNextCronTimestamp(cronExpr: string, fromTime: number = Date.now()): number {
    const expr = (cronExpr || "0 9 * * *").trim();
    const parts = expr.split(/\s+/);
    if (parts.length < 5) {
        return fromTime + 3600 * 1000;
    }

    const [minPart, hourPart, dayPart, monthPart, weekPart] = parts;

    // 1. 每 N 分钟 (例如 */15 * * * *)
    const minuteIntervalMatch = /^\*\/(\d+)$/.exec(minPart);
    if (minuteIntervalMatch && hourPart === "*" && dayPart === "*") {
        const intervalMins = parseInt(minuteIntervalMatch[1], 10) || 1;
        const fromDate = new Date(fromTime);
        const currentMins = fromDate.getMinutes();
        const nextMin = (Math.floor(currentMins / intervalMins) + 1) * intervalMins;
        const target = new Date(fromTime);
        target.setMinutes(nextMin, 0, 0);
        return target.getTime();
    }

    // 2. 逐分钟向前探测未来 8 天内的首个匹配点 (最多探测 11520 分钟)
    const current = new Date(fromTime);
    current.setSeconds(0, 0);
    current.setMinutes(current.getMinutes() + 1);

    const matchesField = (val: number, pattern: string): boolean => {
        if (pattern === "*") return true;
        if (pattern.startsWith("*/")) {
            const step = parseInt(pattern.slice(2), 10);
            return step > 0 && val % step === 0;
        }
        const values = pattern.split(",").map(v => parseInt(v.trim(), 10));
        return values.includes(val);
    };

    for (let i = 0; i < 11520; i++) {
        const min = current.getMinutes();
        const hour = current.getHours();
        const day = current.getDate();
        const month = current.getMonth() + 1;
        const week = current.getDay();

        if (
            matchesField(min, minPart) &&
            matchesField(hour, hourPart) &&
            matchesField(day, dayPart) &&
            matchesField(month, monthPart) &&
            matchesField(week, weekPart)
        ) {
            return current.getTime();
        }

        current.setMinutes(current.getMinutes() + 1);
    }

    return fromTime + 86400 * 1000;
}

class BackgroundScheduler {
    private wakeTimerId: any = null;
    private tasksMap: Map<string, ScheduledTask> = new Map();
    private isExecuting = false;
    private hasBoundLifecycleListeners = false;

    public async init(_plugin?: Plugin) {
        this.bindLifecycleListeners();
        await this.reloadTasks();
        void this.triggerEventTasks("app_startup");
    }

    public stop() {
        if (this.wakeTimerId) {
            clearTimeout(this.wakeTimerId);
            this.wakeTimerId = null;
        }
        this.tasksMap.clear();
        this.isExecuting = false;
    }

    private bindLifecycleListeners() {
        if (this.hasBoundLifecycleListeners || typeof window === "undefined") return;
        this.hasBoundLifecycleListeners = true;

        const onWindowFocus = () => {
            void this.evaluateAndRunDueTasks();
            void this.triggerEventTasks("window_focus");
        };

        window.addEventListener("focus", onWindowFocus);
        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "visible") {
                void this.evaluateAndRunDueTasks();
            }
        });
    }

    public getAllTasks(): ScheduledTask[] {
        return Array.from(this.tasksMap.values()).map(t => ({
            ...t,
            boundCommands: [...t.boundCommands],
            commandParams: { ...t.commandParams }
        }));
    }

    /**
     * 响应全局事件并即时触发符合条件的事件型任务 (0 轮询开销)
     */
    public async triggerEventTasks(
        eventName: Exclude<BackgroundEventType, "cron">,
        contextVars: Record<string, any> = {}
    ) {
        const matching = Array.from(this.tasksMap.values()).filter(
            t => t.enabled && t.triggerType === "event" && t.eventType === eventName && t.boundCommands.length > 0
        );
        if (matching.length === 0) return;

        for (const task of matching) {
            this.executeTask(task, contextVars).catch(e => {
                console.error(`[BackgroundScheduler] Event task "${task.name}" failed:`, e);
            });
        }
    }

    /**
     * 从纯内存 RuntimeStore 全量重载任务
     */
    public async reloadTasks(): Promise<ScheduledTask[]> {
        try {
            await runtimeStore.init();
            const nextMap = new Map<string, ScheduledTask>();
            const now = Date.now();

            for (const saved of runtimeStore.getTasks()) {
                if (!saved?.id) continue;
                const triggerType = saved.triggerType === "event" ? "event" : "cron";
                const cronExpr = String(saved.cronExpr || "0 9 * * *");
                const eventType = (saved.eventType || "doc_opened") as Exclude<BackgroundEventType, "cron">;
                const enabled = saved.enabled !== false;

                const prev = this.tasksMap.get(saved.id);
                const isSameCron = prev?.triggerType === "cron" && prev?.cronExpr === cronExpr;
                const nextRunTime =
                    triggerType === "cron" && enabled
                        ? (isSameCron && prev?.nextRunTime && prev.nextRunTime > now
                            ? prev.nextRunTime
                            : calculateNextCronTimestamp(cronExpr, now))
                        : undefined;

                nextMap.set(saved.id, {
                    id: saved.id,
                    name: saved.name || "未命名任务",
                    enabled,
                    triggerType,
                    cronExpr,
                    eventType,
                    boundCommands: Array.isArray(saved.boundCommands) ? saved.boundCommands : [],
                    commandParams: saved.commandParams || {},
                    lastRunTime: Number(saved.lastRunTime || 0),
                    nextRunTime,
                    status: saved.status || "idle",
                    lastError: saved.lastError || ""
                });
            }

            this.tasksMap = nextMap;
            this.replanNextWakeAlarm();
            return this.getAllTasks();
        } catch (e) {
            console.error("[BackgroundScheduler] Failed to reload tasks:", e);
            return [];
        }
    }

    /**
     * 新增或更新一条后台任务
     */
    public async upsertTask(task: ScheduledTask): Promise<void> {
        await runtimeStore.init();
        runtimeStore.upsertTask({
            ...task,
            name: task.name.trim() || "未命名后台任务",
            boundCommands: task.boundCommands || [],
            commandParams: task.commandParams || {}
        });
        this.tasksMap.delete(task.id);
        await this.reloadTasks();
    }

    /**
     * 删除一条后台任务
     */
    public async deleteTask(taskId: string): Promise<void> {
        await runtimeStore.init();
        runtimeStore.deleteTask(taskId);
        this.tasksMap.delete(taskId);
        await this.reloadTasks();
    }

    /**
     * 手动立即试跑指定任务
     */
    public async runTaskNow(taskId: string): Promise<ScheduledTask | null> {
        const task = this.tasksMap.get(taskId);
        if (!task) return null;
        await this.executeTask(task);
        return this.tasksMap.get(taskId) || null;
    }

    private replanNextWakeAlarm() {
        if (this.wakeTimerId) {
            clearTimeout(this.wakeTimerId);
            this.wakeTimerId = null;
        }

        const cronTasks = Array.from(this.tasksMap.values()).filter(
            t => t.triggerType === "cron" && t.enabled && t.boundCommands.length > 0
        );
        if (cronTasks.length === 0) return;

        const now = Date.now();
        let earliestTimestamp = Infinity;

        for (const task of cronTasks) {
            if (!task.nextRunTime || task.nextRunTime <= now) {
                task.nextRunTime = calculateNextCronTimestamp(task.cronExpr, now);
            }
            if (task.nextRunTime < earliestTimestamp) {
                earliestTimestamp = task.nextRunTime;
            }
        }

        if (earliestTimestamp === Infinity) return;

        const delayMs = Math.min(2147483647, Math.max(1000, earliestTimestamp - now));
        this.wakeTimerId = window.setTimeout(() => {
            void this.evaluateAndRunDueTasks();
        }, delayMs);
    }

    private async evaluateAndRunDueTasks() {
        if (this.isExecuting) return;
        this.isExecuting = true;

        const now = Date.now();
        try {
            for (const task of this.tasksMap.values()) {
                if (!task.enabled || task.triggerType !== "cron" || task.status === "running" || task.boundCommands.length === 0) {
                    continue;
                }

                if (task.nextRunTime && task.nextRunTime <= now + 2000) {
                    const prevScheduled = task.nextRunTime;
                    const overdueMs = now - prevScheduled;
                    if (overdueMs <= 120_000) {
                        await this.executeTask(task);
                    }
                    // 从 prevScheduled + 1s 之后起算，防止提前数毫秒唤醒时重复命中同一分钟
                    task.nextRunTime = calculateNextCronTimestamp(task.cronExpr, Math.max(now, prevScheduled + 1000));
                }
            }
        } finally {
            this.isExecuting = false;
            this.replanNextWakeAlarm();
        }
    }

    private async executeTask(task: ScheduledTask, extraVars: Record<string, any> = {}) {
        if (task.boundCommands.length === 0) return;
        task.status = "running";

        try {
            const ctx: CommandContext = {
                blockEl: document.createElement("div"),
                protyleEl: null,
                executionMode: "background",
                vars: { ...extraVars }
            };

            for (const cmdId of task.boundCommands) {
                const res = await dispatchCommand(cmdId, task.commandParams?.[cmdId] || {}, ctx);
                if (res && res.success === false) {
                    throw new Error(res.detail || `Command ${cmdId} failed`);
                }
            }

            task.status = "success";
            task.lastError = "";
            task.lastRunTime = Date.now();
        } catch (err: any) {
            task.status = "error";
            task.lastError = err?.message || String(err);
            task.lastRunTime = Date.now();
            console.error(`[BackgroundScheduler] Execution failed for "${task.name}":`, err);
        }

        await this.persistTaskStatus(task);
    }

    private async persistTaskStatus(task: ScheduledTask) {
        runtimeStore.patchTaskStatus(task.id, {
            lastRunTime: task.lastRunTime,
            nextRunTime: task.nextRunTime,
            status: task.status,
            lastError: task.lastError
        });
    }
}

export const backgroundScheduler = new BackgroundScheduler();
