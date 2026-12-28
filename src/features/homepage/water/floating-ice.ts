/**
 * water/floating-ice.ts
 *
 * 3D 镜湖物理浮冰池（零 FBO、统一实时风向漂移、水波推动与扭矩、缓慢融化、冰封止波）：
 * - 寒冬深雪期（12 月下旬 ~ 次年 2 月下旬）自动从上风向侧边画外缓缓漂入 1~3 块柔和低眩光浮冰，零画内凭空闪现；
 * - 任意季节均可通过测试按钮即时生成浮冰并支持点击水波推开、块间柔排斥与边缘向内热侵蚀融化。
 */

export const MAX_ICE_FLOES = 6;
const BASE_MELT_DURATION_SEC = 76;

interface IceFloeSlot {
    nx: number;
    ny: number;
    vx: number;
    vy: number;
    angle: number;
    vAngle: number;
    radius: number;
    thickness: number;
    melt: number;
    seed: number;
    isTest: boolean;
    active: boolean;
}

export interface IceSyncParams {
    readonly nowMs: number;
    readonly dayOfYear: number;
    readonly windAmp: number;
    readonly windDirX: number;
    readonly windDirY: number;
    readonly winterWeight: number;
    readonly snowAmt: number;
    readonly dayVis: number;
    readonly skyChasing: boolean;
    readonly reducedMotion: boolean;
}

function isDeepWinterIceDay(day: number): boolean {
    const d = ((day % 365) + 365) % 365;
    return d >= 354 || d <= 52;
}

export class LakeIcePool {
    private readonly slots: IceFloeSlot[];
    public readonly posData = new Float32Array(MAX_ICE_FLOES * 4);
    public readonly stateData = new Float32Array(MAX_ICE_FLOES * 4);
    private lastStepMs = 0;
    private naturalSpawnCooldown = 4.5;

    constructor() {
        this.slots = Array.from({ length: MAX_ICE_FLOES }, () => ({
            nx: 0,
            ny: 0,
            vx: 0,
            vy: 0,
            angle: 0,
            vAngle: 0,
            radius: 0,
            thickness: 1,
            melt: 0,
            seed: 0,
            isTest: false,
            active: false
        }));
        this.clear();
    }

    /** 测试入口：立即在镜湖开阔水面生成一块独立浮冰（避开已有冰块，不受非冬季加速融化限制） */
    public spawnTestFloe(nowMs: number, windDirX: number): void {
        const target = this.allocSlot(true);
        if (!target) return;

        let bestX = 0.22 + Math.random() * 0.56;
        let bestY = 0.28 + Math.random() * 0.50;
        let bestMinDist = -1;
        for (let attempt = 0; attempt < 8; attempt++) {
            const cx = 0.16 + Math.random() * 0.68;
            const cy = 0.26 + Math.random() * 0.56;
            let minDist = 10;
            for (let i = 0; i < MAX_ICE_FLOES; i++) {
                const other = this.slots[i];
                if (!other.active || other === target) continue;
                const d = Math.hypot(cx - other.nx, cy - other.ny);
                if (d < minDist) minDist = d;
            }
            if (minDist > bestMinDist) {
                bestMinDist = minDist;
                bestX = cx;
                bestY = cy;
            }
        }

        const dirSign = windDirX >= -0.08 ? 1 : -1;
        target.nx = bestX;
        target.ny = bestY;
        target.vx = dirSign * (0.0022 + Math.random() * 0.0016);
        target.vy = (Math.random() - 0.5) * 0.0010;
        target.angle = Math.random() * Math.PI * 2;
        target.vAngle = (Math.random() - 0.5) * 0.05;
        target.radius = 0.052 + Math.random() * 0.042;
        target.thickness = 0.78 + Math.random() * 0.42;
        target.melt = 0;
        target.seed = Math.random() * 100;
        target.isTest = true;
        target.active = true;
        if (this.lastStepMs === 0) this.lastStepMs = nowMs;
    }

    /** 点击水面波纹对附近浮冰施加真实径向推力与旋转扭矩 */
    public applyWaveImpulse(clickNx: number, clickNy: number): void {
        for (let i = 0; i < MAX_ICE_FLOES; i++) {
            const s = this.slots[i];
            if (!s.active) continue;
            const dx = s.nx - clickNx;
            const dy = s.ny - clickNy;
            const dist = Math.hypot(dx, dy);
            if (dist < 0.005 || dist > 0.36) continue;
            const falloff = (1 - dist / 0.36) * (1 - dist / 0.36);
            const push = 0.012 * falloff;
            s.vx += (dx / dist) * push;
            s.vy += (dy / dist) * push * 0.65;
            s.vAngle += (dx * 0.7 - dy * 0.3 >= 0 ? 1 : -1) * 0.09 * falloff;
        }
    }

    public clear(): void {
        for (let i = 0; i < MAX_ICE_FLOES; i++) {
            this.slots[i].active = false;
            const off = i * 4;
            this.posData[off] = 0;
            this.posData[off + 1] = 0;
            this.posData[off + 2] = 0;
            this.posData[off + 3] = 0;
            this.stateData[off] = 1;
            this.stateData[off + 1] = 0;
            this.stateData[off + 2] = 0;
            this.stateData[off + 3] = 0;
        }
        this.lastStepMs = 0;
        this.naturalSpawnCooldown = 4.5;
    }

    public sync(p: IceSyncParams): boolean {
        if (p.reducedMotion) {
            this.clear();
            return false;
        }

        const dt = this.lastStepMs > 0 ? Math.min(0.12, Math.max(0, (p.nowMs - this.lastStepMs) / 1000)) : 0.016;
        this.lastStepMs = p.nowMs;

        // 寒冬自动漂冰：严格从上风向画外侧缘缓缓漂入，零画内闪现
        const inIceSeason = isDeepWinterIceDay(p.dayOfYear) || (p.winterWeight > 0.65 && p.snowAmt > 0.35);
        if (!p.skyChasing && inIceSeason) {
            let liveCount = 0;
            for (let i = 0; i < MAX_ICE_FLOES; i++) {
                if (this.slots[i].active) liveCount++;
            }
            const maxNatural = p.snowAmt > 0.4 ? 3 : 2;
            if (liveCount < maxNatural) {
                this.naturalSpawnCooldown -= dt;
                if (this.naturalSpawnCooldown <= 0) {
                    this.spawnFromUpwindEdge(p.windDirX);
                    this.naturalSpawnCooldown = 16 + Math.random() * 14;
                }
            }
        }

        const windScale = Math.max(0.3, p.windAmp);
        const targetWindVx = 0.0028 * p.windDirX * windScale;
        const targetWindVy = 0.0012 * p.windDirY * windScale;
        const drag = Math.exp(-dt * 1.45);
        const angDrag = Math.exp(-dt * 0.85);

        // 浮冰块间轻柔防重叠排斥
        for (let i = 0; i < MAX_ICE_FLOES; i++) {
            const a = this.slots[i];
            if (!a.active) continue;
            for (let j = i + 1; j < MAX_ICE_FLOES; j++) {
                const b = this.slots[j];
                if (!b.active) continue;
                const dx = b.nx - a.nx;
                const dy = b.ny - a.ny;
                const dist = Math.hypot(dx, dy);
                const minSep = (a.radius + b.radius) * 0.85;
                if (dist > 0.001 && dist < minSep) {
                    const repel = (minSep - dist) * 0.08 * dt;
                    const rx = (dx / dist) * repel;
                    const ry = (dy / dist) * repel;
                    a.vx -= rx;
                    a.vy -= ry;
                    b.vx += rx;
                    b.vy += ry;
                }
            }
        }

        let anyActive = false;
        for (let i = 0; i < MAX_ICE_FLOES; i++) {
            const s = this.slots[i];
            const off = i * 4;
            if (!s.active) {
                this.stateData[off + 3] = 0;
                continue;
            }

            const baseMeltSpeed = (1 / BASE_MELT_DURATION_SEC) * (1.0 - p.winterWeight * 0.35 + p.dayVis * 0.22);
            const seasonMeltBoost = !s.isTest && !inIceSeason ? 2.8 : 1.0;
            s.melt += dt * baseMeltSpeed * seasonMeltBoost;
            if (s.melt >= 1.0) {
                s.active = false;
                this.stateData[off] = 1;
                this.stateData[off + 3] = 0;
                continue;
            }

            s.vx = targetWindVx + (s.vx - targetWindVx) * drag;
            s.vy = targetWindVy + (s.vy - targetWindVy) * drag;
            s.nx += s.vx * dt;
            s.ny += s.vy * dt;

            if (s.nx > 1.16) {
                if (s.isTest) {
                    s.nx = -0.14;
                } else {
                    s.active = false;
                    this.stateData[off + 3] = 0;
                    continue;
                }
            } else if (s.nx < -0.16) {
                if (s.isTest) {
                    s.nx = 1.14;
                } else {
                    s.active = false;
                    this.stateData[off + 3] = 0;
                    continue;
                }
            }
            s.ny = Math.max(0.16, Math.min(0.92, s.ny));

            s.vAngle *= angDrag;
            s.angle = (s.angle + (s.vAngle + 0.012 * (s.seed % 2 > 1 ? 1 : -1)) * dt) % (Math.PI * 2);

            this.posData[off] = s.nx;
            this.posData[off + 1] = s.ny;
            this.posData[off + 2] = s.radius;
            this.posData[off + 3] = s.angle;

            this.stateData[off] = s.melt;
            this.stateData[off + 1] = s.seed;
            this.stateData[off + 2] = s.thickness;
            this.stateData[off + 3] = 1.0;
            anyActive = true;
        }
        return anyActive;
    }

    private allocSlot(evictMostMelted: boolean): IceFloeSlot | null {
        for (let i = 0; i < MAX_ICE_FLOES; i++) {
            if (!this.slots[i].active) return this.slots[i];
        }
        if (!evictMostMelted) return null;
        let best = this.slots[0];
        for (let i = 1; i < MAX_ICE_FLOES; i++) {
            if (this.slots[i].melt > best.melt) best = this.slots[i];
        }
        return best;
    }

    private spawnFromUpwindEdge(windDirX: number): void {
        const target = this.allocSlot(false);
        if (!target) return;
        const blowRight = windDirX >= -0.08;
        target.nx = blowRight ? -0.11 : 1.11;
        target.ny = 0.24 + Math.random() * 0.56;
        target.vx = (blowRight ? 1 : -1) * (0.0024 + Math.random() * 0.0014);
        target.vy = (Math.random() - 0.5) * 0.0008;
        target.angle = Math.random() * Math.PI * 2;
        target.vAngle = (Math.random() - 0.5) * 0.03;
        target.radius = 0.050 + Math.random() * 0.042;
        target.thickness = 0.78 + Math.random() * 0.40;
        target.melt = 0;
        target.seed = Math.random() * 100;
        target.isTest = false;
        target.active = true;
    }
}
