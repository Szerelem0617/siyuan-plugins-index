/**
 * av-projection-toggle.ts
 *
 * 数据库界面原地「虚拟投影 / 原生物理数据」切换胶囊按钮注入器
 *
 * 机制：
 * 1. 自动监听编辑区内所有 Attribute View 头部 (.av__header 与 .av 节点)；
 * 2. 深度多渠道识别该 AV 是否关联 Supertag（绑定记录 / 偏好设置 / 数据库名称 supertag-* / SQL 块属性）；
 * 3. 关联时在视图工具栏插入轻量原生级胶囊按钮：
 *    - 投影模式：[ ⚡ #tag (投影) ] (点击切回物理数据)
 *    - 物理模式：[ 📁 物理数据 ] (点击开启标签虚拟投影)
 * 4. 点击后 0 延迟就地刷新视图，并在控制台输出完整的诊断调试日志。
 */

import { supertagAVProjector } from "./supertag-av-projector";
import { supertagBinder } from "../core/supertag-binder";
import { post } from "../../../shared/api-client/request";
import { isDevInitSysEnabled } from "../../command/registration";
import { isHostedAvContext } from "./av-vault";

export class AVProjectionToggleManager {
    private static instance: AVProjectionToggleManager | null = null;
    private observer: MutationObserver | null = null;
    private isObserving = false;
    private sqlCheckingAvIds = new Set<string>();
    private resizeHandler: (() => void) | null = null;

    public static getInstance(): AVProjectionToggleManager {
        if (!AVProjectionToggleManager.instance) {
            AVProjectionToggleManager.instance = new AVProjectionToggleManager();
        }
        return AVProjectionToggleManager.instance;
    }

    public init() {
        if (!isDevInitSysEnabled()) {
            this.destroy();
            return;
        }
        if (this.isObserving || typeof window === "undefined") return;
        this.isObserving = true;

        // 首次全域扫描
        this.scanAndMountToggles();

        // 监听 DOM 树变化，实时挂载/更新切换胶囊按钮
        let timer: any = null;
        this.observer = new MutationObserver(() => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                this.scanAndMountToggles();
            }, 50);
        });

        this.observer.observe(document.body, {
            childList: true,
            subtree: true
        });

        // 窗口尺寸变化与全局点击时兜底补齐扫描
        this.resizeHandler = () => this.scanAndMountToggles();
        window.addEventListener("resize", this.resizeHandler, { passive: true });
    }

    public destroy() {
        if (this.observer) {
            this.observer.disconnect();
            this.observer = null;
        }
        if (this.resizeHandler) {
            window.removeEventListener("resize", this.resizeHandler);
            this.resizeHandler = null;
        }
        this.isObserving = false;
        document.querySelectorAll(".indexos-av-mode-toggle").forEach(el => el.remove());
    }

    public scanAndMountToggles() {
        if (!isDevInitSysEnabled()) {
            this.destroy();
            return;
        }
        // 查找页面中所有 AV 节点
        const avHeaders = document.querySelectorAll(".av__header");
        const avBlocks = document.querySelectorAll(".av, div[data-type='NodeAttributeView']");

        const processedHeaders = new Set<HTMLElement>();

        avHeaders.forEach((headerEl) => {
            processedHeaders.add(headerEl as HTMLElement);
            this.mountToggleToHeader(headerEl as HTMLElement);
        });

        avBlocks.forEach((blockEl) => {
            const header = blockEl.querySelector(".av__header");
            if (header && !processedHeaders.has(header as HTMLElement)) {
                processedHeaders.add(header as HTMLElement);
                this.mountToggleToHeader(header as HTMLElement);
            }
        });
    }

    private mountToggleToHeader(headerEl: HTMLElement) {
        // 1. 多层级查找所属 AV 节点的 avId
        const avRootNode = headerEl.closest(".av") || headerEl.closest("[data-type='NodeAttributeView']") || headerEl.parentElement;
        let avId = avRootNode?.getAttribute("data-av-id") ||
                   headerEl.getAttribute("data-av-id") ||
                   avRootNode?.getAttribute("data-node-id") ||
                   headerEl.getAttribute("data-node-id") ||
                   "";

        if (!avId) {
            // 尝试从 view-id 或内部元素提取
            const viewTab = headerEl.querySelector(".layout-tab-bar .item--focus, .layout-tab-bar .item");
            const viewId = viewTab?.getAttribute("data-id");
            if (!viewId) return;
        }

        if (avRootNode?.getAttribute("custom-index-supertag-db") || 
            avRootNode?.getAttribute("custom-index-command-db") ||
            avRootNode?.getAttribute("custom-index-data-dbs") ||
            headerEl.getAttribute("custom-index-supertag-db") ||
            headerEl.getAttribute("custom-index-command-db") ||
            headerEl.closest("[custom-index-supertag-db]") ||
            headerEl.closest("[custom-index-command-db]")) {
            const existingBtn = headerEl.querySelector(".indexos-av-mode-toggle");
            if (existingBtn) existingBtn.remove();
            return;
        }

        const avBlockId = avRootNode?.getAttribute("data-node-id") || headerEl.closest("[data-node-id]")?.getAttribute("data-node-id") || "";
        const docId = headerEl.closest(".protyle")?.querySelector(".protyle-title")?.getAttribute("data-node-id") || "";
        if (!isHostedAvContext(avBlockId, docId)) {
            const existingBtn = headerEl.querySelector(".indexos-av-mode-toggle");
            if (existingBtn) existingBtn.remove();
            return;
        }

        // 2. 多渠道解析绑定的 Supertag
        let boundTag = this.resolveBoundTag(avId, avRootNode, headerEl);

        if (!boundTag && avId && !this.sqlCheckingAvIds.has(avId)) {
            // 异步从思源块属性中解析（如 supertag-测试一下）
            this.asyncResolveBoundTagFromSql(avId, headerEl);
            return;
        }

        if (!boundTag) {
            const existingBtn = headerEl.querySelector(".indexos-av-mode-toggle");
            if (existingBtn) existingBtn.remove();
            return;
        }

        // 3. 寻找挂载容器 (.av__views)
        const viewsContainer = headerEl.querySelector(".av__views") as HTMLElement || headerEl;
        if (!viewsContainer) return;

        const currentIsVirtual = supertagAVProjector.isVirtualProjection(avId, avBlockId);

        let toggleBtn = headerEl.querySelector(".indexos-av-mode-toggle") as HTMLButtonElement | null;
        if (!toggleBtn) {
            toggleBtn = document.createElement("button");
            toggleBtn.className = "indexos-av-mode-toggle";
            toggleBtn.setAttribute("data-av-id", avId);
            toggleBtn.setAttribute("data-type", "indexos-av-mode-toggle");

            // 拦截 mousedown 防止思源原生选区/聚焦逻辑拦截吞噬点击
            toggleBtn.addEventListener("mousedown", (e) => {
                e.stopPropagation();
            });

            toggleBtn.addEventListener("click", async (e) => {
                e.preventDefault();
                e.stopPropagation();
                toggleBtn!.style.opacity = "0.5";
                try {
                    const nextState = await supertagAVProjector.toggleProjectionMode(avId, boundTag, avBlockId);
                    this.updateToggleState(toggleBtn!, nextState, boundTag);
                } catch (err) {
                    console.error(`[AVProjectionToggle] 点击切换模式异常:`, err);
                } finally {
                    toggleBtn!.style.opacity = "1";
                }
            });

            // 智能定位插入：优先插入在右侧 .av__new (新建按钮) 前面，或 .fn__flex-1 弹性空白前面
            const avNewBtn = viewsContainer.querySelector(".av__new");
            const flexSpacer = viewsContainer.querySelector(".fn__flex-1");

            if (avNewBtn) {
                viewsContainer.insertBefore(toggleBtn, avNewBtn);
            } else if (flexSpacer) {
                viewsContainer.insertBefore(toggleBtn, flexSpacer);
            } else {
                viewsContainer.appendChild(toggleBtn);
            }
        }

        this.updateToggleState(toggleBtn, currentIsVirtual, boundTag);
    }

    private SYSTEM_EXCLUDED_TAGS = new Set(["commanddb", "command-db", "supertagdb", "supertag-db", "command", "supertag", "db", "datadbs", "data-dbs"]);

    /**
     * 多渠道同步解析 AV 绑定的 Supertag 名称 (优先 custom-supertag-* 自定义属性)
     */
    private resolveBoundTag(avId: string, avRootNode: HTMLElement | null, headerEl: HTMLElement): string | undefined {
        // 渠道 1: 优先检查 DOM 节点上的 custom-supertag-* 自定义属性 (真理源)
        const customTag = avRootNode?.getAttribute("custom-supertag-tag") ||
                          headerEl.getAttribute("custom-supertag-tag") ||
                          avRootNode?.getAttribute("custom-supertag-id") ||
                          headerEl.getAttribute("custom-supertag-id");

        if (customTag) {
            const tag = customTag.replace(/^#/, "").trim().toLowerCase();
            if (this.SYSTEM_EXCLUDED_TAGS.has(tag) || /^(supertag|command|data)[-_]dbs?$/i.test(tag)) return undefined;
            if (avId) {
                supertagAVProjector.bindTagToAV(tag, avId);
            }
            return tag;
        }

        if (avId) {
            // 渠道 2: 内存 Projector 映射
            const tag1 = supertagAVProjector.getBoundTag(avId);
            if (tag1 && !this.SYSTEM_EXCLUDED_TAGS.has(tag1.toLowerCase()) && !/^(supertag|command|data)[-_]dbs?$/i.test(tag1)) return tag1.replace(/^#/, "");

            // 渠道 3: Binder 偏好设置
            const tag2 = supertagBinder.findTagByAvId(avId);
            if (tag2 && !this.SYSTEM_EXCLUDED_TAGS.has(tag2.toLowerCase()) && !/^(supertag|command|data)[-_]dbs?$/i.test(tag2)) return tag2.replace(/^#/, "");
        }

        // 渠道 4: DOM 节点属性与标题识别 (例如 name="supertag-测试一下" 或 custom-av-name="supertag-测试一下")
        const namesToCheck = [
            avRootNode?.getAttribute("custom-av-name"),
            avRootNode?.getAttribute("name"),
            headerEl.getAttribute("custom-av-name"),
            headerEl.getAttribute("name"),
            avRootNode?.querySelector(".av__title")?.textContent,
            headerEl.querySelector(".av__title")?.textContent,
        ].filter(Boolean);

        for (const rawName of namesToCheck) {
            const trimmed = String(rawName).trim();
            if (this.SYSTEM_EXCLUDED_TAGS.has(trimmed.toLowerCase())) continue;
            if (/^(supertag|command|data)[-_]dbs?$/i.test(trimmed)) continue;

            const match = trimmed.match(/^supertag-([^\s\/\.]+)/i);
            if (match && match[1]) {
                const inferredTag = match[1].trim().toLowerCase();
                if (this.SYSTEM_EXCLUDED_TAGS.has(inferredTag) || /^(supertag|command|data)[-_]dbs?$/i.test(inferredTag) || inferredTag === "db") continue;

                if (avId) {
                    supertagAVProjector.bindTagToAV(inferredTag, avId);
                    // 自愈持久化自定义属性
                    post("/api/attr/setBlockAttrs", {
                        id: avId,
                        attrs: {
                            "custom-supertag-tag": inferredTag,
                            "custom-supertag-id": inferredTag
                        }
                    }).catch(() => {});
                }
                return inferredTag;
            }
        }

        return undefined;
    }

    /**
     * 异步从思源块数据库查询自定义属性与数据库名称 (真理源识别)
     */
    private async asyncResolveBoundTagFromSql(avId: string, headerEl: HTMLElement) {
        this.sqlCheckingAvIds.add(avId);
        try {
            const rows = await post("/api/query/sql", {
                stmt: `SELECT id, content, ial FROM blocks WHERE id = '${avId}' OR ial LIKE '%${avId}%' LIMIT 1;`
            });
            if (rows && rows.length > 0) {
                const blockId = rows[0].id || avId;
                const ial = rows[0].ial || "";
                const content = rows[0].content || "";

                // 排除系统内部表
                if (ial.includes("custom-index-supertag-db") || ial.includes("custom-index-command-db") || ial.includes("custom-index-data-dbs")) {
                    return;
                }

                // 优先从 ial 中提取 custom-supertag-tag 或 custom-supertag-id
                const customTagMatch = ial.match(/custom-supertag-tag="([^"]+)"/) || ial.match(/custom-supertag-id="([^"]+)"/);
                if (customTagMatch && customTagMatch[1]) {
                    const tag = customTagMatch[1].trim().toLowerCase();
                    if (!this.SYSTEM_EXCLUDED_TAGS.has(tag) && !/^(supertag|command|data)[-_]dbs?$/i.test(tag) && tag !== "db") {
                        supertagAVProjector.bindTagToAV(tag, avId);
                        this.mountToggleToHeader(headerEl);
                    }
                    return;
                }

                // 兜底从 supertag-* 名字匹配并自愈写入属性
                const combined = `${content} ${ial}`;
                const match = combined.match(/supertag-([a-zA-Z0-9_\-\u4e00-\u9fa5]+)/i);
                if (match && match[1]) {
                    const tag = match[1].trim().toLowerCase();
                    if (!this.SYSTEM_EXCLUDED_TAGS.has(tag) && !/^(supertag|command|data)[-_]dbs?$/i.test(tag) && tag !== "db") {
                        supertagAVProjector.bindTagToAV(tag, avId);
                        await post("/api/attr/setBlockAttrs", {
                            id: blockId,
                            attrs: {
                                "custom-supertag-tag": tag,
                                "custom-supertag-id": tag
                            }
                        });
                        this.mountToggleToHeader(headerEl);
                    }
                }
            }
        } catch (err) {
            console.warn(`[AVProjectionToggle] SQL 解析 AV(${avId}) 失败:`, err);
        } finally {
            this.sqlCheckingAvIds.delete(avId);
        }
    }

    private updateToggleState(btn: HTMLButtonElement, isVirtual: boolean, tag: string) {
        const cleanTag = tag.replace(/^#/, "").trim();
        btn.className = `indexos-av-mode-toggle ${isVirtual ? "indexos-av-mode-toggle--virtual" : "indexos-av-mode-toggle--physical"}`;
        btn.title = isVirtual
            ? `当前正在查看 #${cleanTag} 虚拟投影视图，点击切换回原始数据库`
            : `当前正在查看原始数据库，点击切换为 #${cleanTag} 虚拟投影视图`;

        btn.innerHTML = `
            <span class="toggle-icon">${isVirtual ? "⚡" : "📁"}</span>
            <span class="toggle-label">${isVirtual ? `#${cleanTag} (投影)` : "原始数据库"}</span>
        `;
    }
}

export const avProjectionToggle = AVProjectionToggleManager.getInstance();
