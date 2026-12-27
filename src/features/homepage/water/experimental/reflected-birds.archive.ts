/**
 * ============================================================================
 * ⚠️ 勿删 / DO NOT DELETE
 * ============================================================================
 * water/experimental/reflected-birds.archive.ts
 *
 * 实验性「3D 镜湖三态小鸟倒影（枝头小翠鸟 + 直线翱翔单鸟 + 绕飞小鸟群）」完整存档代码。
 *
 * 说明：
 * - 本文件故意不被插件主入口 import，因此 Vite / Rollup 打包时完全不占用插件体积（0 bytes）；
 * - 已完成多轮视觉与光学调优：
 *   1. 枝头普通翠鸟（最多 3 只）：鲜艳翡翠蓝青 + 暖橙胸腹 + 白喉斑，精准停落于 tree-atlas 水平枝干，
 *      从容静谧节奏（点头窥水、偶发轻跳换枝、点击惊起），入画与离去严格固定走「树偏上方 (顶边)」或
 *      「树左下 (左边)」贴边通道完整飞出屏幕，不受树冠边缘淡出裁切；
 *   2. 单只翱翔水鸟（白鹭/苍鹭，最多 4 只）：运行于真实 3D 天穹平面 skyP = R_solo.xz / R_solo.y
 *      （有限高度法线混合 mix(N0, N, 0.28) 兼具柔和波纹糊开与清晰鸟形），纯直线稳健横掠，
 *      慢速深沉两段式鸥翼拍翅（~1.1–1.4 Hz）+ ~65% 静谧长滑翔；
 *   3. 20 只灵动小鸟群（湖燕/小雀）：运行于 3D 天穹平面（法线混合 0.36）+ 解析像素足迹抗锯齿零闪烁，
 *      弯月镰刀翼 + 分叉燕尾，birdSize = 0.044（翼展约大单鸟 45%），约 85% 时间高频活跃扇翅，
 *      近似高斯向心聚集，沿双谐波 S 形大弧线蜿蜒绕飞且队形顺曲率自然弯折。
 * - 后续正式启用时，只需：
 *   1. 在 `tree-atlas.ts` 恢复 `TreePerchPoint` / `getTreePerchPoints()`（见下方 `TREE_PERCH_COLLECTOR_NOTE`）；
 *   2. 在 `water-canvas.ts` 引入 `LakeBirdPool`，绑定 `u_birdActive` / `u_soloPos[4]` / `u_soloPose[4]` /
 *      `u_treeBirdPos[3]` / `u_treeBirdPose[3]` / `u_flockA` / `u_flockB` / `u_flockC`，并接入低频自然调度；
 *   3. 将下方 GLSL 片段拼回 `shaders.ts` 对应位置即可完整复现。
 * ============================================================================
 */

export interface TreePerchPoint {
    u: number;
    v: number;
    treeId: 0 | 1;
}

/**
 * 在 `tree-atlas.ts` 绘制枝干循环（第 4 步 `mx/my/mr` 计算后）恢复以下逻辑即可采集真实枝头落脚点：
 *
 * ```ts
 * const avgFlat = (seg.flat0 + seg.flat1) * 0.5;
 * if ((seg.depth === 2 || seg.depth === 3) && avgFlat >= 0.40 && mr >= 1.4 && mr <= 9.0) {
 *     const pu = (mx + nx * (mr + 0.6)) / size;
 *     const pv = (my + ny * (mr + 0.6)) / size;
 *     if (pu >= 0.16 && pu <= 0.76 && pv >= 0.16 && pv <= 0.74) {
 *         let tooClose = false;
 *         for (let k = 0; k < perchCandidates.length; k++) {
 *             if (Math.hypot(pu - perchCandidates[k].u, pv - perchCandidates[k].v) < 0.068) {
 *                 tooClose = true;
 *                 break;
 *             }
 *         }
 *         if (!tooClose) perchCandidates.push({ u: pu, v: pv, treeId: seg.treeId });
 *     }
 * }
 * ```
 */

export const MAX_SOLO_BIRDS = 4;
export const MAX_TREE_BIRDS = 3;

interface SoloBirdSlot {
    skyX: number;
    skyY: number;
    speed: number;
    heading: number;
    scale: number;
    flapPhase: number;
    flapFreq: number;
    glideCycle: number;
    glideOffset: number;
    age: number;
    active: boolean;
}

type TreeBirdPhase = "approach" | "perched" | "crouch" | "hop" | "depart";

interface TreeBirdSlot {
    u: number;
    v: number;
    startU: number;
    startV: number;
    targetU: number;
    targetV: number;
    perchIdx: number;
    scale: number;
    facing: number;
    phase: TreeBirdPhase;
    phaseTime: number;
    phaseDuration: number;
    stayRemaining: number;
    actionTimer: number;
    headPose: number;
    headTarget: number;
    bobTimer: number;
    bobActive: number;
    tailFlick: number;
    landingBounce: number;
    flutterLeft: number;
    flapClock: number;
    pendingHopIdx: number;
    active: boolean;
}

interface FlockState {
    skyX: number;
    skyY: number;
    fromLeft: boolean;
    speed: number;
    heading: number;
    curveAmp: number;
    curveFreq: number;
    curvePhase: number;
    spreadAlong: number;
    spreadAcross: number;
    bank: number;
    scale: number;
    seed: number;
    age: number;
    active: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep01(t: number): number {
    const x = clamp(t, 0, 1);
    return x * x * (3 - 2 * x);
}

function pickTreeEdgePoint(pu: number, pv: number, route: "top" | "bottomLeft"): { u: number; v: number } {
    if (route === "top") {
        return {
            u: clamp(pu + 0.14 + Math.random() * 0.20, 0.22, 0.88),
            v: -0.11
        };
    }
    return {
        u: -0.11,
        v: clamp(pv + 0.14 + Math.random() * 0.20, 0.24, 0.88)
    };
}

export class LakeBirdPool {
    private readonly soloSlots: SoloBirdSlot[];
    private readonly treeSlots: TreeBirdSlot[];
    private readonly flock: FlockState;

    // 3D 天穹平面坐标 skyP = R.xz / R.y
    // u_soloPos[i]  = (skyX, skyY, scale, heading)
    // u_soloPose[i] = (flapPhase, glideAmt 0..1, bankRoll -1..1, alpha 0..1 (<=0 inactive))
    public readonly soloPosData = new Float32Array(MAX_SOLO_BIRDS * 4);
    public readonly soloPoseData = new Float32Array(MAX_SOLO_BIRDS * 4);

    // u_treeBirdPos[i]  = (u, v, scale (<=0 inactive), facing)
    // u_treeBirdPose[i] = (wingFlap 0..1, headPose -1..1, tailBob -1..1, bodyBounce -1..1)
    public readonly treePosData = new Float32Array(MAX_TREE_BIRDS * 4);
    public readonly treePoseData = new Float32Array(MAX_TREE_BIRDS * 4);

    // u_flockA = (skyX, skyY, heading, ageSec)
    // u_flockB = (spreadAlong, spreadAcross, bank, alpha)
    // u_flockC = (seed, scale, wavePhase, active)
    public readonly flockA = new Float32Array(4);
    public readonly flockB = new Float32Array(4);
    public readonly flockC = new Float32Array(4);

    private lastStepMs = 0;

    constructor() {
        this.soloSlots = Array.from({ length: MAX_SOLO_BIRDS }, () => ({
            skyX: 0,
            skyY: 2.2,
            speed: 0.32,
            heading: 0,
            scale: 1,
            flapPhase: 0,
            flapFreq: 7.5,
            glideCycle: 6.0,
            glideOffset: 0,
            age: 0,
            active: false
        }));

        this.treeSlots = Array.from({ length: MAX_TREE_BIRDS }, () => ({
            u: 0,
            v: 0,
            startU: 0,
            startV: 0,
            targetU: 0,
            targetV: 0,
            perchIdx: -1,
            scale: 1,
            facing: 1,
            phase: "perched",
            phaseTime: 0,
            phaseDuration: 1,
            stayRemaining: 18,
            actionTimer: 0.8,
            headPose: 0,
            headTarget: 0,
            bobTimer: 0,
            bobActive: 0,
            tailFlick: 0,
            landingBounce: 0,
            flutterLeft: 0,
            flapClock: 0,
            pendingHopIdx: -1,
            active: false
        }));

        this.flock = {
            skyX: 0,
            skyY: 2.1,
            fromLeft: true,
            speed: 0.30,
            heading: 0,
            curveAmp: 0.76,
            curveFreq: 0.56,
            curvePhase: 0,
            spreadAlong: 0.62,
            spreadAcross: 0.28,
            bank: 0,
            scale: 1,
            seed: 0,
            age: 0,
            active: false
        };

        this.clear();
    }

    public spawnSoloBird(nowMs: number): void {
        let slot = this.soloSlots.find(s => !s.active);
        if (!slot) {
            slot = this.soloSlots.reduce((oldest, cur) => (cur.age > oldest.age ? cur : oldest), this.soloSlots[0]);
        }

        const fromLeft = Math.random() < 0.54;
        const startSkyY = 1.55 + Math.random() * 1.15;
        const endSkyY = 1.48 + Math.random() * 1.25;
        const startHalfX = 0.66 * startSkyY;
        const endHalfX = 0.66 * endSkyY;
        const startSkyX = fromLeft ? -(startHalfX + 0.28) : (startHalfX + 0.28);
        const endSkyX = fromLeft ? (endHalfX + 0.28) : -(endHalfX + 0.28);

        slot.skyX = startSkyX;
        slot.skyY = startSkyY;
        slot.speed = 0.28 + Math.random() * 0.10;
        slot.heading = Math.atan2(endSkyY - startSkyY, endSkyX - startSkyX);
        slot.scale = 0.92 + Math.random() * 0.24;
        slot.flapPhase = Math.random() * Math.PI * 2;
        slot.flapFreq = 6.8 + Math.random() * 2.0;
        slot.glideCycle = 5.4 + Math.random() * 2.2;
        slot.glideOffset = Math.random() * slot.glideCycle;
        slot.age = 0;
        slot.active = true;

        if (this.lastStepMs === 0) this.lastStepMs = nowMs;
    }

    public spawnFlock(nowMs: number): void {
        const fromLeft = Math.random() < 0.55;
        const startSkyY = 1.72 + Math.random() * 0.72;
        const visHalfX = 0.66 * startSkyY;
        const startSkyX = fromLeft ? -(visHalfX + 0.78) : (visHalfX + 0.78);
        const initOffset = (Math.random() - 0.5) * 0.36;

        this.flock.skyX = startSkyX;
        this.flock.skyY = startSkyY;
        this.flock.fromLeft = fromLeft;
        this.flock.speed = 0.30 + Math.random() * 0.08;
        this.flock.heading = (fromLeft ? 0 : Math.PI) + initOffset;
        this.flock.curveAmp = 0.68 + Math.random() * 0.24;
        this.flock.curveFreq = 0.46 + Math.random() * 0.22;
        this.flock.curvePhase = Math.random() * Math.PI * 2;
        this.flock.spreadAlong = 0.56 + Math.random() * 0.16;
        this.flock.spreadAcross = 0.24 + Math.random() * 0.10;
        this.flock.bank = 0;
        this.flock.scale = 0.94 + Math.random() * 0.18;
        this.flock.seed = Math.random() * 60;
        this.flock.age = 0;
        this.flock.active = true;

        if (this.lastStepMs === 0) this.lastStepMs = nowMs;
    }

    public spawnTreeBirds(nowMs: number, perches: readonly TreePerchPoint[]): void {
        if (perches.length === 0) return;

        const activeCount = this.treeSlots.filter(s => s.active).length;
        const toSpawn = activeCount === 0 ? 2 : 1;

        for (let n = 0; n < toSpawn; n++) {
            const occupied = new Set<number>();
            for (const s of this.treeSlots) {
                if (s.active && s.perchIdx >= 0) occupied.add(s.perchIdx);
            }

            const freeSlot = this.treeSlots.find(s => !s.active) || this.treeSlots[n % MAX_TREE_BIRDS];
            const candidates: number[] = [];
            for (let i = 0; i < perches.length; i++) {
                if (!occupied.has(i)) candidates.push(i);
            }
            let pickIdx = candidates.length > 0
                ? candidates[Math.floor(Math.random() * candidates.length)]
                : Math.floor(Math.random() * perches.length);

            const buddy = this.treeSlots.find(s => s.active && s !== freeSlot);
            if (buddy && candidates.length > 1) {
                const nearBuddy = candidates.filter(idx => {
                    const d = Math.hypot(perches[idx].u - buddy.targetU, perches[idx].v - buddy.targetV);
                    return d >= 0.085 && d <= 0.24;
                });
                if (nearBuddy.length > 0) {
                    pickIdx = nearBuddy[Math.floor(Math.random() * nearBuddy.length)];
                }
            }

            const perch = perches[pickIdx];
            const entryRoute: "top" | "bottomLeft" = Math.random() < 0.5 ? "top" : "bottomLeft";
            const entry = pickTreeEdgePoint(perch.u, perch.v, entryRoute);
            freeSlot.startU = entry.u;
            freeSlot.startV = entry.v;
            freeSlot.u = entry.u;
            freeSlot.v = entry.v;
            freeSlot.targetU = perch.u;
            freeSlot.targetV = perch.v;
            freeSlot.perchIdx = pickIdx;
            freeSlot.scale = 0.94 + Math.random() * 0.22;
            freeSlot.facing = entryRoute === "top" ? -1 : 1;
            freeSlot.phase = "approach";
            freeSlot.phaseTime = 0;
            const entryDist = Math.hypot(perch.u - entry.u, perch.v - entry.v);
            freeSlot.phaseDuration = 0.85 + entryDist * 1.45 + n * 0.28;
            freeSlot.stayRemaining = 24 + Math.random() * 14;
            freeSlot.actionTimer = 1.6 + Math.random() * 1.8;
            freeSlot.headPose = 0;
            freeSlot.headTarget = 0;
            freeSlot.bobTimer = Math.random() * Math.PI * 2;
            freeSlot.bobActive = 0;
            freeSlot.tailFlick = 0;
            freeSlot.landingBounce = 0;
            freeSlot.flutterLeft = 0;
            freeSlot.flapClock = Math.random() * Math.PI * 2;
            freeSlot.pendingHopIdx = -1;
            freeSlot.active = true;
        }

        if (this.lastStepMs === 0) this.lastStepMs = nowMs;
    }

    public startleTreeBirdsNear(clickNx: number, clickNy: number, perches: readonly TreePerchPoint[]): void {
        if (clickNx > 0.50 || clickNy > 0.58) return;
        for (const s of this.treeSlots) {
            if (!s.active || s.phase !== "perched") continue;
            if (Math.random() < 0.70 && perches.length > 1) {
                this.queueHop(s, perches);
            } else {
                this.startDepart(s);
            }
        }
    }

    private findHopTarget(s: TreeBirdSlot, perches: readonly TreePerchPoint[]): number {
        const occupied = new Set<number>();
        for (const other of this.treeSlots) {
            if (other.active && other !== s && other.perchIdx >= 0) occupied.add(other.perchIdx);
        }
        let bestIdx = -1;
        let bestScore = Infinity;
        for (let i = 0; i < perches.length; i++) {
            if (i === s.perchIdx || occupied.has(i)) continue;
            const d = Math.hypot(perches[i].u - s.u, perches[i].v - s.v);
            if (d >= 0.068 && d <= 0.28) {
                const score = Math.abs(d - 0.15) + Math.random() * 0.11;
                if (score < bestScore) {
                    bestScore = score;
                    bestIdx = i;
                }
            }
        }
        return bestIdx;
    }

    private queueHop(s: TreeBirdSlot, perches: readonly TreePerchPoint[]): boolean {
        const nextIdx = this.findHopTarget(s, perches);
        if (nextIdx < 0) return false;
        const next = perches[nextIdx];
        s.pendingHopIdx = nextIdx;
        s.facing = (next.u - s.u) - (next.v - s.v) >= 0 ? 1 : -1;
        s.phase = "crouch";
        s.phaseTime = 0;
        s.phaseDuration = 0.11;
        s.tailFlick = 0.9;
        return true;
    }

    private launchHop(s: TreeBirdSlot, perches: readonly TreePerchPoint[]): void {
        const idx = s.pendingHopIdx;
        if (idx < 0 || idx >= perches.length) {
            s.phase = "perched";
            return;
        }
        const next = perches[idx];
        s.startU = s.u;
        s.startV = s.v;
        s.targetU = next.u;
        s.targetV = next.v;
        s.perchIdx = idx;
        s.pendingHopIdx = -1;
        s.phase = "hop";
        s.phaseTime = 0;
        const dist = Math.hypot(next.u - s.startU, next.v - s.startV);
        s.phaseDuration = 0.26 + Math.min(0.16, dist * 0.65);
        s.flutterLeft = 0.32;
    }

    private startDepart(s: TreeBirdSlot): void {
        s.startU = s.u;
        s.startV = s.v;
        const exitRoute: "top" | "bottomLeft" = Math.random() < 0.5 ? "top" : "bottomLeft";
        const exit = pickTreeEdgePoint(s.u, s.v, exitRoute);
        s.targetU = exit.u;
        s.targetV = exit.v;
        const exitDist = Math.hypot(exit.u - s.startU, exit.v - s.startV);
        s.phase = "depart";
        s.phaseTime = 0;
        s.phaseDuration = 0.95 + exitDist * 1.45;
        s.facing = exitRoute === "top" ? 1 : -1;
    }

    public clear(): void {
        for (let i = 0; i < MAX_SOLO_BIRDS; i++) {
            this.soloSlots[i].active = false;
            this.soloPoseData[i * 4 + 3] = 0;
        }
        for (let i = 0; i < MAX_TREE_BIRDS; i++) {
            this.treeSlots[i].active = false;
            this.treePosData[i * 4 + 2] = 0;
        }
        this.flock.active = false;
        this.flockC[3] = 0;
        this.lastStepMs = 0;
    }

    public sync(
        nowMs: number,
        perches: readonly TreePerchPoint[]
    ): { soloActive: boolean; treeActive: boolean; flockActive: boolean } {
        const dt = this.lastStepMs > 0 ? Math.min(0.08, Math.max(0, (nowMs - this.lastStepMs) / 1000)) : 0.016;
        this.lastStepMs = nowMs;

        // 1. 单只飞鸟（纯直线）
        let soloActive = false;
        for (let i = 0; i < MAX_SOLO_BIRDS; i++) {
            const s = this.soloSlots[i];
            const off = i * 4;
            if (!s.active) {
                this.soloPoseData[off + 3] = 0;
                continue;
            }

            s.age += dt;
            s.skyX += Math.cos(s.heading) * s.speed * dt;
            s.skyY += Math.sin(s.heading) * s.speed * dt;
            s.flapPhase = (s.flapPhase + dt * s.flapFreq) % (Math.PI * 200);
            s.glideOffset = (s.glideOffset + dt) % s.glideCycle;

            const maxBoundX = 0.78 * Math.max(1.2, s.skyY) + 0.50;
            if (s.age > 1.5 && (Math.abs(s.skyX) > maxBoundX || s.skyY < 0.90 || s.skyY > 4.8)) {
                s.active = false;
                this.soloPoseData[off + 3] = 0;
                continue;
            }

            const cyc = s.glideOffset / s.glideCycle;
            const glideAmt =
                smoothstep01((cyc - 0.30) / 0.12) *
                (1 - smoothstep01((cyc - 0.92) / 0.08));

            const fadeIn = smoothstep01(s.age / 0.55);
            const horizonFade = smoothstep01((4.65 - s.skyY) / 0.95) * smoothstep01((s.skyY - 0.98) / 0.30);
            const alpha = fadeIn * horizonFade;

            this.soloPosData[off] = s.skyX;
            this.soloPosData[off + 1] = s.skyY;
            this.soloPosData[off + 2] = s.scale;
            this.soloPosData[off + 3] = s.heading;

            this.soloPoseData[off] = s.flapPhase;
            this.soloPoseData[off + 1] = glideAmt;
            this.soloPoseData[off + 2] = 0;
            this.soloPoseData[off + 3] = alpha;
            soloActive = true;
        }

        // 2. 枝头玩耍翠鸟
        let treeActive = false;
        for (let i = 0; i < MAX_TREE_BIRDS; i++) {
            const s = this.treeSlots[i];
            const off = i * 4;
            if (!s.active) {
                this.treePosData[off + 2] = 0;
                continue;
            }

            s.phaseTime += dt;
            s.flapClock += dt * 22.0;
            s.bobTimer += dt * 7.8;

            s.headPose += (s.headTarget - s.headPose) * (1 - Math.exp(-dt * 24.0));
            s.tailFlick *= Math.exp(-dt * 7.5);
            s.landingBounce *= Math.exp(-dt * 10.5);
            if (s.bobActive > 0) s.bobActive = Math.max(0, s.bobActive - dt);
            if (s.flutterLeft > 0) s.flutterLeft = Math.max(0, s.flutterLeft - dt);

            let wingFlap = 0;
            let bodyBounce = Math.sin(s.landingBounce * 18.0) * s.landingBounce * 0.42;
            let tailBob = Math.sin(s.phaseTime * 3.2 + i * 1.9) * 0.16 + Math.sin(s.tailFlick * 14.0) * s.tailFlick * 0.85;

            if (s.phase === "approach") {
                const p = Math.min(1, s.phaseTime / s.phaseDuration);
                const ease = 1 - Math.pow(1 - p, 2.5);
                const arcSky = Math.sin(p * Math.PI) * 0.032;
                s.u = s.startU + (s.targetU - s.startU) * ease + arcSky * 0.7071;
                s.v = s.startV + (s.targetV - s.startV) * ease + arcSky * 0.7071;
                wingFlap = 1.0 - smoothstep01((p - 0.72) / 0.28);
                if (p >= 1) {
                    s.phase = "perched";
                    s.phaseTime = 0;
                    s.u = s.targetU;
                    s.v = s.targetV;
                    s.landingBounce = 0.75;
                    s.tailFlick = 0.90;
                    s.bobActive = 0.95;
                }
            } else if (s.phase === "crouch") {
                const p = Math.min(1, s.phaseTime / s.phaseDuration);
                bodyBounce = -Math.sin(p * Math.PI * 0.5) * 0.55;
                s.headTarget = 0.55;
                if (p >= 1) {
                    this.launchHop(s, perches);
                }
            } else if (s.phase === "hop") {
                const p = Math.min(1, s.phaseTime / s.phaseDuration);
                const ease = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
                const hopArc = Math.sin(p * Math.PI) * 0.036;
                s.u = s.startU + (s.targetU - s.startU) * ease + hopArc * 0.7071;
                s.v = s.startV + (s.targetV - s.startV) * ease + hopArc * 0.7071;
                wingFlap = Math.sin(p * Math.PI) * 0.52;
                bodyBounce = Math.sin(p * Math.PI) * 0.28;
                if (p >= 1) {
                    s.phase = "perched";
                    s.phaseTime = 0;
                    s.u = s.targetU;
                    s.v = s.targetV;
                    s.landingBounce = 0.80;
                    s.tailFlick = 0.85;
                    s.bobActive = 0.75;
                    for (const other of this.treeSlots) {
                        if (other.active && other !== s && other.phase === "perched") {
                            other.facing = (s.u - other.u) - (s.v - other.v) >= 0 ? 1 : -1;
                            other.bobActive = 0.65;
                            other.tailFlick = 0.65;
                        }
                    }
                }
            } else if (s.phase === "perched") {
                s.stayRemaining -= dt;
                s.actionTimer -= dt;

                if (s.bobActive > 0) {
                    const bobWave = Math.sin(s.bobTimer);
                    bodyBounce += bobWave * 0.28 * Math.min(1, s.bobActive * 1.6);
                    tailBob += -bobWave * 0.36 * Math.min(1, s.bobActive * 1.6);
                }

                if (s.actionTimer <= 0) {
                    s.actionTimer = 1.9 + Math.random() * 2.2;
                    const roll = Math.random();
                    if (roll < 0.14 && perches.length > 1) {
                        if (!this.queueHop(s, perches)) {
                            s.bobActive = 0.9;
                            s.tailFlick = 0.7;
                        }
                    } else if (roll < 0.52) {
                        s.facing = Math.random() < 0.45 ? -s.facing : s.facing;
                        s.headTarget = (Math.random() - 0.38) * 1.45;
                        s.tailFlick = 0.55;
                    } else if (roll < 0.82) {
                        s.bobActive = 0.95 + Math.random() * 0.65;
                        s.headTarget = 0.45 + Math.random() * 0.40;
                        s.tailFlick = 0.50;
                    } else {
                        s.headTarget = 0;
                    }
                }

                if (s.stayRemaining <= 0) {
                    this.startDepart(s);
                }
            } else if (s.phase === "depart") {
                const p = Math.min(1, s.phaseTime / s.phaseDuration);
                const ease = p * p * 0.58 + p * 0.42;
                const arcSky = Math.sin(p * Math.PI) * 0.028;
                s.u = s.startU + (s.targetU - s.startU) * ease + arcSky * 0.7071;
                s.v = s.startV + (s.targetV - s.startV) * ease + arcSky * 0.7071;
                wingFlap = smoothstep01(p / 0.16);
                if (p >= 1) {
                    s.active = false;
                    this.treePosData[off + 2] = 0;
                    continue;
                }
            }

            this.treePosData[off] = s.u;
            this.treePosData[off + 1] = s.v;
            this.treePosData[off + 2] = s.scale;
            this.treePosData[off + 3] = s.facing;

            this.treePoseData[off] = Math.max(0, Math.min(1, wingFlap));
            this.treePoseData[off + 1] = Math.max(-1, Math.min(1, s.headPose));
            this.treePoseData[off + 2] = Math.max(-1, Math.min(1, tailBob));
            this.treePoseData[off + 3] = Math.max(-1, Math.min(1, bodyBounce));
            treeActive = true;
        }

        // 3. 20 只灵动小鸟群（大弧线蜿蜒绕飞）
        let flockActive = false;
        if (this.flock.active) {
            const f = this.flock;
            f.age += dt;
            const baseDir = f.fromLeft ? 0 : Math.PI;
            const rawWander =
                Math.sin(f.age * f.curveFreq + f.curvePhase) * f.curveAmp +
                Math.sin(f.age * f.curveFreq * 0.57 + f.curvePhase * 1.9) * (f.curveAmp * 0.45);
            let depthGuard = 0;
            if (f.skyY < 1.62) depthGuard = (1.62 - f.skyY) * 1.40;
            else if (f.skyY > 2.58) depthGuard = -(f.skyY - 2.58) * 1.15;
            const signedGuard = f.fromLeft ? depthGuard : -depthGuard;
            const desiredOffset = clamp(rawWander + signedGuard, -1.12, 1.12);
            const desiredHeading = baseDir + desiredOffset;
            const diff = Math.atan2(Math.sin(desiredHeading - f.heading), Math.cos(desiredHeading - f.heading));
            const angVel = diff * 2.1;
            f.heading += angVel * dt;

            const targetBank = clamp(angVel * 1.35, -0.76, 0.76);
            f.bank += (targetBank - f.bank) * (1 - Math.exp(-dt * 3.4));

            f.skyX += Math.cos(f.heading) * f.speed * dt;
            f.skyY += Math.sin(f.heading) * f.speed * dt;

            const maxX = 0.76 * Math.max(1.2, f.skyY) + f.spreadAlong + 0.72;
            const exitedOpposite = f.fromLeft ? f.skyX > maxX : f.skyX < -maxX;
            if (f.age > 3.5 && (exitedOpposite || f.skyY < 0.85 || f.skyY > 4.9)) {
                f.active = false;
                this.flockC[3] = 0;
            } else {
                const alpha = smoothstep01(f.age / 0.85) * smoothstep01((4.75 - f.skyY) / 0.9);
                this.flockA[0] = f.skyX;
                this.flockA[1] = f.skyY;
                this.flockA[2] = f.heading;
                this.flockA[3] = f.age;

                this.flockB[0] = f.spreadAlong;
                this.flockB[1] = f.spreadAcross;
                this.flockB[2] = f.bank;
                this.flockB[3] = alpha;

                this.flockC[0] = f.seed;
                this.flockC[1] = f.scale;
                this.flockC[2] = (f.age * 1.35) % (Math.PI * 20);
                this.flockC[3] = 1.0;
                flockActive = true;
            }
        } else {
            this.flockC[3] = 0;
        }

        return { soloActive, treeActive, flockActive };
    }
}

export const REFLECTED_BIRDS_GLSL_UNIFORMS = `
// 3D 镜湖三态灵动小鸟倒影：u_birdActive = (soloActive, treeActive, flockActive)
uniform vec3 u_birdActive;
uniform vec4 u_soloPos[4];
uniform vec4 u_soloPose[4];
uniform vec4 u_treeBirdPos[3];
uniform vec4 u_treeBirdPose[3];
uniform vec4 u_flockA;
uniform vec4 u_flockB;
uniform vec4 u_flockC;
`;

/**
 * 插入 `compositeTreeReflection` 内：
 * 1. 将 `u_treeTex` 边界判断改为 `bool inTreeTex = ...; if (!inTreeTex && u_birdActive.y < 0.5) return baseWater; vec4 tr = inTreeTex ? texture2D(u_treeTex, treeUv) : vec4(0.0);`
 * 2. 在树/叶/雪合成之后立即乘 `coverA *= smoothstep(0.99, 0.82, max(treeUv.x, treeUv.y));`
 * 3. 在其后插入下方代码块（树鸟不被 edgeFade 裁切，完整飞出屏幕顶边/左边）
 */
export const TREE_BIRDS_GLSL_BLOCK = `
    if (u_birdActive.y > 0.5) {
        vec2 birdUp = vec2(0.7071068, 0.7071068);
        vec2 birdRight = vec2(0.7071068, -0.7071068);

        float nightMix = smoothstep(0.05, 0.85, nightVis);
        vec3 kfTurquoise = mix(vec3(0.06, 0.62, 0.80), vec3(0.09, 0.34, 0.50), nightMix);
        vec3 kfCyanHi = mix(vec3(0.16, 0.84, 0.92), vec3(0.18, 0.52, 0.68), nightMix);
        vec3 kfOrange = mix(vec3(0.95, 0.46, 0.14), vec3(0.46, 0.25, 0.16), nightMix);
        vec3 kfOrangeHi = mix(vec3(1.00, 0.68, 0.28), vec3(0.58, 0.36, 0.22), nightMix);
        vec3 kfWhite = mix(vec3(0.96, 0.98, 1.00), vec3(0.52, 0.62, 0.74), nightMix);
        vec3 kfBeak = mix(vec3(0.10, 0.14, 0.19), vec3(0.06, 0.09, 0.14), nightMix);

        if (fireWeight > 0.01) {
            kfTurquoise = mix(kfTurquoise, vec3(0.10, 0.52, 0.66), fireWeight * 0.35);
            kfOrange = mix(kfOrange, vec3(1.00, 0.52, 0.16), fireWeight * 0.48);
            kfWhite = mix(kfWhite, vec3(1.00, 0.86, 0.72), fireWeight * 0.45);
        }
        if (sunShade > 0.004) {
            float sh = 1.0 - sunShade * 0.20;
            kfTurquoise *= sh;
            kfCyanHi *= sh;
            kfOrange *= sh;
            kfOrangeHi *= sh;
            kfWhite *= sh;
        }
        if (u_dark > 0.5) {
            kfTurquoise *= 0.88;
            kfCyanHi *= 0.88;
            kfOrange *= 0.86;
            kfOrangeHi *= 0.86;
            kfWhite *= 0.82;
        }

        for (int bi = 0; bi < 3; bi++) {
            vec4 bPos = u_treeBirdPos[bi];
            if (bPos.z <= 0.01) continue;
            vec4 bPose = u_treeBirdPose[bi];
            vec2 delta = treeUv - bPos.xy;
            float sz = 0.032 * bPos.z;
            if (abs(delta.x) > sz * 2.1 || abs(delta.y) > sz * 2.1) continue;

            float facing = bPos.w >= 0.0 ? 1.0 : -1.0;
            float flightDrive = bPose.x;
            float headPose = bPose.y;
            float tailBob = bPose.z;
            float bodyBounce = bPose.w;

            vec2 rawLp = vec2(dot(delta, birdRight) * facing, dot(delta, birdUp)) / sz;
            float squashY = 1.0 + bodyBounce * 0.16;
            float squashX = 1.0 - bodyBounce * 0.09;
            vec2 lp = vec2(rawLp.x / squashX, (rawLp.y - max(0.0, bodyBounce) * 0.08) / squashY);

            if (flightDrive > 0.02) {
                float pitch = -flightDrive * 0.56;
                float pc = cos(pitch);
                float ps = sin(pitch);
                vec2 pivot = vec2(0.0, 0.48);
                vec2 relP = lp - pivot;
                lp = vec2(relP.x * pc - relP.y * ps, relP.x * ps + relP.y * pc) + pivot;
            }

            float lean = headPose * 0.10 * (1.0 - flightDrive);
            vec2 bBody = (lp - vec2(-0.02 + lean * 0.5, 0.44)) * vec2(mix(0.92, 0.78, flightDrive), mix(1.28, 1.48, flightDrive));
            float bodyD = length(bBody) - 0.36;

            vec2 headC = vec2(0.22 + lean + flightDrive * 0.14, 0.78 - max(0.0, headPose) * 0.06 - flightDrive * 0.18);
            float headD = length(lp - headC) - mix(0.22, 0.18, flightDrive);
            float beakAng = mix(-0.14 - headPose * 0.24, -0.02, flightDrive);
            float bc = cos(beakAng);
            float bs = sin(beakAng);
            vec2 beakRel = lp - (headC + vec2(0.16, -0.01));
            vec2 beakP = vec2(beakRel.x * bc - beakRel.y * bs, beakRel.x * bs + beakRel.y * bc);
            float beakHalfW = max(0.0, 0.060 * (1.0 - beakP.x / 0.38));
            float beakD = max(abs(beakP.y) - beakHalfW, max(-beakP.x, beakP.x - 0.38));

            float tAng = mix(-0.30 + tailBob * 0.30, -0.04, flightDrive);
            float tc = cos(tAng);
            float ts = sin(tAng);
            vec2 tailP = lp - vec2(-0.32 - flightDrive * 0.08, 0.34 + flightDrive * 0.08);
            vec2 trP = vec2(tailP.x * tc - tailP.y * ts, tailP.x * ts + tailP.y * tc);
            float tailHalfW = mix(0.088, 0.034, clamp(-trP.x / 0.46, 0.0, 1.0));
            float tailD = max(abs(trP.y) - tailHalfW, max(trP.x, -trP.x - 0.46));

            float legD = 1.0;
            if (flightDrive < 0.18) {
                float lx = min(abs(lp.x - 0.04), abs(lp.x + 0.08));
                legD = max(lx - 0.026, max(-rawLp.y - 0.02, rawLp.y - 0.22));
            }

            float wingMask = 0.0;
            if (flightDrive > 0.04) {
                float beatT = u_breezeTime.w * 26.0 + float(bi) * 2.3;
                float stroke = sin(beatT);
                float strokeLag = sin(beatT - 0.85);
                vec2 wBase = lp - vec2(0.02, 0.50);
                float span = mix(0.45, 0.92, flightDrive);
                float wingYDir = stroke * 0.72 + strokeLag * 0.28;
                float wingLen = length(wBase);
                if (wingLen < span * 1.15) {
                    float wAng = atan(wBase.y, wBase.x);
                    float targetAng = wingYDir >= 0.0
                        ? mix(2.25, 1.48, clamp(wingYDir, 0.0, 1.0))
                        : mix(-2.25, -1.55, clamp(-wingYDir, 0.0, 1.0));
                    float angDiff = abs(atan(sin(wAng - targetAng), cos(wAng - targetAng)));
                    float rFrac = clamp(wingLen / max(0.05, span), 0.0, 1.0);
                    float fanSpread = mix(0.44, 0.16, rFrac) + abs(cos(beatT)) * 0.22;
                    float radialFade = smoothstep(1.05, 0.42, rFrac) * smoothstep(0.06, 0.22, rFrac);
                    float angFade = smoothstep(fanSpread + 0.26, fanSpread * 0.25, angDiff);
                    wingMask = radialFade * angFade * flightDrive * mix(0.55, 0.76, abs(wingYDir));
                }
            }

            float bodyOnlyD = min(min(bodyD, headD), min(beakD, min(tailD, legD)));
            float bodyMask = smoothstep(0.065, -0.055, bodyOnlyD);
            float birdMask = max(bodyMask, wingMask);
            if (birdMask > 0.01) {
                float chestZone = smoothstep(0.32, -0.02, length((lp - vec2(0.12, 0.34)) * vec2(1.05, 1.15)));
                float throatWhite = smoothstep(0.14, 0.02, length((lp - (headC + vec2(0.03, -0.17))) * vec2(1.15, 1.45)));
                float crownHi = smoothstep(0.28, 0.02, length((lp - (headC + vec2(-0.04, 0.08))) * vec2(0.95, 1.35)));

                vec3 bCol = mix(kfTurquoise, kfCyanHi, clamp(crownHi + wingMask * 0.55, 0.0, 1.0));
                vec3 orangeTone = mix(kfOrange, kfOrangeHi, smoothstep(-0.04, 0.24, lp.x));
                bCol = mix(bCol, orangeTone, chestZone * 0.94 * bodyMask);
                bCol = mix(bCol, kfWhite, throatWhite * 0.90 * bodyMask);

                float isBeak = smoothstep(0.02, -0.02, beakD) * (1.0 - smoothstep(0.0, -0.03, headD));
                float eyeDot = smoothstep(0.042, 0.014, length(lp - (headC + vec2(0.09, 0.04))));
                bCol = mix(bCol, kfBeak, clamp(isBeak + eyeDot, 0.0, 1.0) * bodyMask);
                if (legD < 0.02 && bodyD > 0.01) {
                    bCol = mix(bCol, kfOrange, 0.85);
                }

                float birdA = birdMask * 0.96;
                float outA = coverA * (1.0 - birdA) + birdA;
                treeCol = coverA > 0.005 ? mix(treeCol, bCol, birdA / max(0.005, outA)) : bCol;
                coverA = outA;
            }
        }
    }
`;

export const SKY_BIRDS_GLSL_FUNCS = `
vec3 evalSoaringBirdSkySDF(vec2 p, float flapPhase, float glideAmt, float bankRoll, float pxInBird) {
    float frontTaper = 1.0 - smoothstep(0.08, 0.62, p.x);
    float neckSlim = mix(1.0, 0.46, smoothstep(0.16, 0.42, p.x));
    float rearTaper = smoothstep(-0.68, -0.06, p.x);
    float bodyHalfW = max(0.022, 0.096 * frontTaper * neckSlim * rearTaper);
    float bodyEffW = max(bodyHalfW, pxInBird * 0.68);
    float bodyD = max(abs(p.y) - bodyEffW, max(p.x - 0.62, -p.x - 0.68));
    float bodyEnergy = clamp(bodyHalfW / max(0.0001, bodyEffW), 0.24, 1.0);

    float side = p.y >= 0.0 ? 1.0 : -1.0;
    float innerBeat = sin(flapPhase) * (1.0 - glideAmt) + 0.12 * glideAmt;
    float outerBeat = sin(flapPhase - 0.96) * (1.0 - glideAmt) - 0.05 * glideAmt;

    float wingTilt = clamp(innerBeat * 0.66 + outerBeat * 0.34 + side * bankRoll * 0.56, -1.16, 1.16);
    float cosProj = clamp(cos(wingTilt), 0.44, 1.0);
    float bankSpan = clamp(1.0 + side * bankRoll * 0.20, 0.70, 1.22);
    float effSpan = 1.56 * cosProj * bankSpan;

    float ay = abs(p.y);
    float wingMask = 0.0;
    float wingTipZone = 0.0;
    if (ay < effSpan + pxInBird * 2.0) {
        float s = clamp(ay / max(0.02, effSpan), 0.0, 1.0);
        float wrist = smoothstep(0.0, 0.46, s);
        float hand = smoothstep(0.40, 1.0, s);
        float carpalFwd = sin(wrist * 1.5708) * 0.15;
        float primarySweep = -hand * (0.40 + max(0.0, innerBeat) * 0.12);
        float perspectiveBend = innerBeat * 0.09 * wrist + outerBeat * 0.16 * hand;
        float wingCenterX = 0.04 + carpalFwd + primarySweep + perspectiveBend + side * bankRoll * 0.05 * s;

        float rawChord = mix(0.28, 0.048, pow(s, 1.05)) * (0.88 + 0.12 * cosProj);
        float effHalfChord = max(rawChord * 0.5, pxInBird * 0.70);
        float wingEnergy = clamp((rawChord * 0.5) / max(0.0001, effHalfChord), 0.24, 1.0);

        float tipCut = smoothstep(effSpan + pxInBird * 0.9, effSpan - pxInBird * 0.6 - 0.04, ay);
        float wingD = abs(p.x - wingCenterX) - effHalfChord;
        float aa = max(0.042, pxInBird * 1.15);
        wingMask = smoothstep(aa, -aa * 0.55, wingD) * tipCut * wingEnergy;
        wingTipZone = s;
    }

    float bodyAA = max(0.042, pxInBird * 1.15);
    float bodyMask = smoothstep(bodyAA, -bodyAA * 0.55, bodyD) * bodyEnergy;
    return vec3(max(bodyMask, wingMask), bodyMask, wingTipZone);
}

vec2 evalSmallSwallowSkySDF(vec2 p, float flapPhase, float boundAmt, float bankRoll, float pxInBird) {
    float frontTaper = 1.0 - smoothstep(0.05, 0.44, p.x);
    float rearTaper = smoothstep(-0.46, -0.04, p.x);
    float bodyHalfW = max(0.036, 0.135 * frontTaper * rearTaper);
    float bodyEffW = max(bodyHalfW, pxInBird * 0.72);
    float bodyD = max(abs(p.y) - bodyEffW, max(p.x - 0.44, -p.x - 0.46));
    float bodyEnergy = clamp(bodyHalfW / max(0.0001, bodyEffW), 0.28, 1.0);

    float tailMask = 0.0;
    if (p.x < -0.26 && p.x > -0.76) {
        float tf = clamp((-p.x - 0.26) / 0.50, 0.0, 1.0);
        float forkY = tf * 0.16;
        float rawW = mix(0.058, 0.022, tf);
        float effW = max(rawW, pxInBird * 0.68);
        float tD = abs(abs(p.y) - forkY) - effW;
        float tAA = max(0.048, pxInBird * 1.15);
        tailMask = smoothstep(tAA, -tAA * 0.5, tD) * clamp(rawW / max(0.0001, effW), 0.26, 1.0);
    }

    float side = p.y >= 0.0 ? 1.0 : -1.0;
    float beat = sin(flapPhase) * (1.0 - boundAmt);
    float beatLag = sin(flapPhase - 0.68) * (1.0 - boundAmt);
    float wingTilt = clamp(beat * 0.78 + side * bankRoll * 0.42, -1.16, 1.16);
    float cosProj = clamp(cos(wingTilt), 0.44, 1.0);
    float tuckSpan = mix(1.0, 0.58, boundAmt);
    float effSpan = 1.26 * cosProj * tuckSpan * clamp(1.0 + side * bankRoll * 0.15, 0.78, 1.16);

    float ay = abs(p.y);
    float wingMask = 0.0;
    if (ay < effSpan + pxInBird * 2.0) {
        float s = clamp(ay / max(0.02, effSpan), 0.0, 1.0);
        float sickleSweep = 0.10 * sin(s * 2.2) - s * s * mix(0.68, 0.92, boundAmt) + beatLag * 0.14 * s;
        float rawChord = mix(0.24, 0.032, pow(s, 0.85));
        float effHalfChord = max(rawChord * 0.5, pxInBird * 0.72);
        float wEnergy = clamp((rawChord * 0.5) / max(0.0001, effHalfChord), 0.26, 1.0);

        float tipCut = smoothstep(effSpan + pxInBird * 0.9, effSpan - pxInBird * 0.6 - 0.03, ay);
        float wD = abs(p.x - sickleSweep) - effHalfChord;
        float wAA = max(0.048, pxInBird * 1.15);
        wingMask = smoothstep(wAA, -wAA * 0.5, wD) * tipCut * wEnergy;
    }

    float bAA = max(0.048, pxInBird * 1.15);
    float bodyMask = smoothstep(bAA, -bAA * 0.5, bodyD) * bodyEnergy;
    return vec2(max(max(bodyMask, tailMask), wingMask), bodyMask);
}

vec3 compositeSoloBirdsReflection(
    vec3 reflected,
    vec3 R,
    float waveEnergy,
    float dayVis,
    float nightVis,
    float fireWeight,
    float sunShade,
    float moonShade
) {
    if (u_birdActive.x < 0.5 || R.y < 0.09) return reflected;

    vec2 skyP = R.xz / max(0.09, R.y);
    float skyPx = (0.58 * skyP.y * skyP.y) / max(1.0, u_resolution.y);
    float horizonHaze = smoothstep(0.11, 0.30, R.y);

    float bodyShade = max(sunShade, moonShade);
    float nightMix = smoothstep(0.05, 0.85, nightVis);

    vec3 wingSlate = mix(vec3(0.18, 0.24, 0.32), vec3(0.08, 0.14, 0.24), nightMix);
    vec3 underIvory = mix(vec3(0.62, 0.66, 0.72), vec3(0.26, 0.34, 0.46), nightMix);
    if (fireWeight > 0.01) {
        wingSlate = mix(wingSlate, vec3(0.28, 0.19, 0.22), fireWeight * 0.45);
        underIvory = mix(underIvory, vec3(0.84, 0.64, 0.48), fireWeight * 0.52);
    }
    float sh = 1.0 - bodyShade * 0.18;
    wingSlate *= sh;
    underIvory *= sh;

    float reflAlphaBase = mix(0.78, 0.54, clamp(waveEnergy * 0.85, 0.0, 1.0)) * (u_dark > 0.5 ? 0.84 : 0.80) * horizonHaze;

    for (int i = 0; i < 4; i++) {
        vec4 pose = u_soloPose[i];
        if (pose.w <= 0.005) continue;
        vec4 pos = u_soloPos[i];

        float birdSize = 0.078 * pos.z;
        vec2 raw = skyP - pos.xy;
        if (abs(raw.x) > birdSize * 2.0 || abs(raw.y) > birdSize * 2.0) continue;

        float ch = cos(-pos.w);
        float shRot = sin(-pos.w);
        vec2 p = vec2(raw.x * ch - raw.y * shRot, raw.x * shRot + raw.y * ch) / birdSize;
        float pxInBird = skyPx / birdSize;

        vec3 res = evalSoaringBirdSkySDF(p, pose.x, pose.y, pose.z, pxInBird);
        float mask = res.x * pose.w;
        if (mask > 0.005) {
            float closeVis = smoothstep(3.2, 1.50, pos.y) * (1.0 - nightMix * 0.65);
            vec3 bCol = mix(wingSlate, underIvory, (res.y * 0.55 + (1.0 - res.z) * 0.28) * closeVis);
            float distMist = clamp(smoothstep(1.4, 4.1, pos.y) * 0.40, 0.0, 0.46);
            bCol = mix(bCol, reflected, distMist + 0.12);
            reflected = mix(reflected, bCol, mask * reflAlphaBase);
        }
    }

    return reflected;
}

vec3 compositeBirdFlockReflection(
    vec3 reflected,
    vec3 R,
    float waveEnergy,
    float dayVis,
    float nightVis,
    float fireWeight,
    float sunShade,
    float moonShade
) {
    if (u_birdActive.z < 0.5 || u_flockC.w < 0.5 || R.y < 0.09) return reflected;

    vec2 skyP = R.xz / max(0.09, R.y);
    float skyPx = (0.58 * skyP.y * skyP.y) / max(1.0, u_resolution.y);
    float horizonHaze = smoothstep(0.10, 0.28, R.y);

    vec2 center = u_flockA.xy;
    float heading = u_flockA.z;
    float age = u_flockA.w;
    float spreadAlong = u_flockB.x;
    float spreadAcross = u_flockB.y;
    float flockBank = u_flockB.z;
    float flockAlpha = u_flockB.w;
    float seed = u_flockC.x;
    float flockScale = u_flockC.y;
    float wavePhase = u_flockC.z;

    float maxAlong = spreadAlong * 1.48 + 0.12;
    float maxAcross = spreadAcross * 1.55 + spreadAlong * spreadAlong * abs(flockBank) * 0.72 + 0.12;
    vec2 deltaC = skyP - center;
    float maxReach = max(maxAlong, maxAcross) * 1.45;
    if (abs(deltaC.x) > maxReach || abs(deltaC.y) > maxReach) return reflected;

    float ch = cos(-heading);
    float shRot = sin(-heading);
    vec2 fSpace = vec2(deltaC.x * ch - deltaC.y * shRot, deltaC.x * shRot + deltaC.y * ch);
    if (abs(fSpace.x) > maxAlong || abs(fSpace.y) > maxAcross) return reflected;

    float nightMix = smoothstep(0.05, 0.85, nightVis);
    vec3 swallowDark = mix(vec3(0.12, 0.19, 0.30), vec3(0.07, 0.13, 0.23), nightMix);
    vec3 swallowBelly = mix(vec3(0.36, 0.42, 0.50), vec3(0.18, 0.25, 0.36), nightMix);
    if (fireWeight > 0.01) {
        swallowDark = mix(swallowDark, vec3(0.26, 0.16, 0.20), fireWeight * 0.52);
        swallowBelly = mix(swallowBelly, vec3(0.56, 0.38, 0.32), fireWeight * 0.48);
    }
    if (max(sunShade, moonShade) > 0.01) {
        swallowDark = mix(swallowDark, vec3(0.16, 0.22, 0.32), max(sunShade, moonShade) * 0.25);
    }

    float reflBase = mix(0.74, 0.50, clamp(waveEnergy * 0.85, 0.0, 1.0)) * (u_dark > 0.5 ? 0.82 : 0.78) * horizonHaze;

    const int FLOCK_N = 20;
    for (int k = 0; k < FLOCK_N; k++) {
        float fk = float(k);
        vec2 r1 = hash22(vec2(fk * 1.37 + seed, seed * 0.73 + fk * 0.41));
        vec2 r2 = hash22(vec2(fk * 2.91 + 7.1, seed * 1.19 + fk * 0.83));

        float tNorm = (fk + 0.5) / float(FLOCK_N);
        float gaussAlong = ((r1.x + r2.x) - 1.0);
        float gaussAcross = ((r1.y + r2.y) - 1.0);
        float along = gaussAlong * spreadAlong * 1.08 + (0.50 - tNorm) * spreadAlong * 0.38;
        float turnArc = along * along * flockBank * 0.42;
        float waveRibbon = sin(along * 4.2 - wavePhase * 0.90 + seed) * (spreadAcross * 0.24);
        float across = turnArc + waveRibbon + gaussAcross * spreadAcross * 1.02;

        float birdAltScale = mix(0.82, 1.14, r2.y);
        float birdSize = 0.044 * flockScale * birdAltScale;
        vec2 bp = fSpace - vec2(along, across);
        if (abs(bp.x) > birdSize * 1.85 || abs(bp.y) > birdSize * 1.85) continue;

        float boundWave = sin(age * (1.35 + r2.x * 0.55) + fk * 2.47);
        float boundAmt = smoothstep(0.68, 0.92, boundWave) * 0.85;
        float flapPhase = age * (19.5 + r1.x * 5.5) + fk * 2.13;
        float bBank = clamp(flockBank + sin(age * 0.95 + fk * 1.3) * 0.16, -0.76, 0.76);

        vec2 p = bp / birdSize;
        float pxInBird = skyPx / birdSize;
        vec2 res = evalSmallSwallowSkySDF(p, flapPhase, boundAmt, bBank, pxInBird);
        float mask = res.x * flockAlpha;
        if (mask > 0.005) {
            float altFade = mix(0.70, 1.0, smoothstep(0.74, 1.12, birdAltScale));
            float distHaze = clamp(smoothstep(1.5, 4.3, skyP.y) * 0.42, 0.0, 0.50);
            vec3 bCol = mix(swallowDark, swallowBelly, res.y * 0.45 * (1.0 - nightMix * 0.6));
            bCol = mix(bCol, reflected, distHaze + (1.0 - altFade) * 0.25);
            reflected = mix(reflected, bCol, mask * reflBase * altFade);
        }
    }

    return reflected;
}
`;

export const SKY_BIRDS_GLSL_MAIN_CALL = `
    if (u_birdActive.z > 0.5) {
        vec3 R_flock = reflect(I, normalize(mix(N0, N, 0.36)));
        reflected = compositeBirdFlockReflection(reflected, R_flock, combinedEnergy, dayVis, nightVis, fireWeight, sunShade, moonShade);
    }
    if (u_birdActive.x > 0.5) {
        vec3 R_solo = reflect(I, normalize(mix(N0, N, 0.28)));
        reflected = compositeSoloBirdsReflection(reflected, R_solo, combinedEnergy, dayVis, nightVis, fireWeight, sunShade, moonShade);
    }
`;
