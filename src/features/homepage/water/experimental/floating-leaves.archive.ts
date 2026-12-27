/**
 * ============================================================================
 * ⚠️ 勿删 / DO NOT DELETE
 * ============================================================================
 * water/experimental/floating-leaves.archive.ts
 *
 * 实验性「3D 镜湖四季落叶与春樱飘落（3D 波面俯仰/侧倾 + 径向滑移推开 + 触水真实物理小水波）」完整存档代码。
 *
 * 说明：
 * - 本文件故意不被插件主入口 import，因此 Vite / Rollup 打包时完全不占用插件体积（0 bytes）；
 * - 已完成多轮深度打磨并通过视觉验收：
 *   1. 植物学解析 SDF：春季淡粉缺口樱花花瓣（3 月初 ~ 5 月初）、深秋真实五裂日本红枫叶与扇形银杏叶
 *      （9 月中 ~ 11 月底，色阶随树冠 witherAmt 同步过渡），零外部纹理开销；
 *   2. 物理边界自洽：全部自屏幕顶边或上风向侧边自然吹入画面，末段紧凑气垫柔滑触水（零磁吸顿挫），
 *      拖动时间/日期过渡期间自动清空；
 *   3. 真实触水物理微涟漪（evalLeafLandingRipples）：落水瞬间零延迟汇入统一水面法线 nTotal 与高度 hTotal，
 *      零假白色贴图光环；
 *   4. 3D 波面刚体倾斜与径向滑推（evalWaterSurfaceAtLeaf + compositeFloatingLeaves）：
 *      采用低频湖涌 + 点击波包高斯单峰包络导数驱动刚体 3D 倾斜平面逆投影（迎浪展面/背浪压薄/斜浪翻斜）、
 *      波脊径向滑移推开（45~90px 优雅滑行 + 顺波转向）、叶面自然拱度与湿润天光掠射扫光，彻底零果冻抖动。
 * - 后续正式上线时，只需：
 *   1. 在 `water-canvas.ts` 引入 `LakeLeafPool`，绑定 `u_leafActive` / `u_leafA[12]` / `u_leafB[12]` / `u_leafC[12]`；
 *   2. 将下方 `FLOATING_LEAVES_GLSL_UNIFORMS`、`FLOATING_LEAVES_GLSL_FUNCS` 拼入 `shaders.ts`，
 *      在 `main()` 波场叠加处调用 `evalLeafLandingRipples`，在前景雾之前调用 `compositeFloatingLeaves`。
 * ============================================================================
 */

export const MAX_LAKE_LEAVES = 12;

export const LEAF_KIND_SAKURA = 0;
export const LEAF_KIND_MAPLE = 1;
export const LEAF_KIND_GINKGO = 2;

export type LeafKind = 0 | 1 | 2;

interface LeafSlot {
    nx: number;
    ny: number;
    vx: number;
    vy: number;
    altitude: number;
    fallSpeed: number;
    angle: number;
    spinSpeed: number;
    flutterPhase: number;
    flutterFreq: number;
    tumblePhase: number;
    tumbleFreq: number;
    scale: number;
    kind: LeafKind;
    tone: number;
    landingAge: number;
    floatAge: number;
    floatLife: number;
    tiltX: number;
    tiltZ: number;
    heave: number;
    active: boolean;
}

export interface LeafSyncContext {
    nowMs: number;
    dayOfYear: number;
    springWeight: number;
    autumnWeight: number;
    matureCut: number;
    budShow: number;
    windAmp: number;
    windDirX: number;
    windDirY: number;
    breezePhase: number;
    seed: readonly [number, number, number, number];
    dropsData: Float32Array;
    dropsActive: boolean;
    aspect: number;
    inTransition: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

function evalSakuraActivity(dayOfYear: number, springWeight: number, budShow: number): number {
    const d = ((dayOfYear % 365) + 365) % 365;
    const window = smoothstep(64, 80, d) * (1 - smoothstep(110, 128, d));
    return clamp(window * Math.max(springWeight, budShow * 0.85), 0, 1);
}

function evalAutumnShedActivity(dayOfYear: number, matureCut: number): number {
    const d = ((dayOfYear % 365) + 365) % 365;
    const seasonWindow = smoothstep(262, 282, d) * (1 - smoothstep(326, 336, d));
    const canopyHasLeaves = smoothstep(0.22, 0.30, matureCut) * (1 - smoothstep(0.76, 0.84, matureCut));
    return clamp(seasonWindow * canopyHasLeaves, 0, 1);
}

function evalWaterSurfaceAtLeaf(
    nx: number,
    ny: number,
    leafAngle: number,
    aspect: number,
    breezePhase: number,
    windAmp: number,
    windDirX: number,
    windDirY: number,
    seed: readonly [number, number, number, number],
    dropsData: Float32Array,
    dropsActive: boolean
): { tiltX: number; tiltZ: number; heave: number; pushAx: number; pushAy: number; torque: number } {
    const wpX = nx * aspect;
    const py = Math.pow(Math.max(ny, 0.02), 0.76);
    const perspFade = smoothstep(0.04, 0.28, ny);
    const windGain = Math.max(0.30, windAmp);
    const windNorm = clamp((windGain - 0.30) / 1.70, 0, 1);
    const swellScale = 0.38 + (1.65 - 0.38) * windNorm;

    const sPh1 = wpX * 7.5 + py * 26.0 - breezePhase;
    const sPh2 = -wpX * 6.4 + py * 34.0 + breezePhase;
    const sPh3 = wpX * 13.5 - py * 48.0 - breezePhase * 2.0 + seed[2] * 6.28;
    const c1 = Math.cos(sPh1);
    const c2 = Math.cos(sPh2);
    const c3 = Math.cos(sPh3);

    const gradX = (0.28 * c1 * 0.52 - 0.30 * c2 * 0.48 + 0.42 * c3 * 0.26) * 0.0155 * perspFade * swellScale;
    const gradY = (0.96 * c1 * 0.52 + 0.95 * c2 * 0.48 - 0.90 * c3 * 0.26) * 0.0155 * perspFade * swellScale;
    const swellH = (Math.sin(sPh1) * 0.44 + Math.sin(sPh2) * 0.36 + Math.sin(sPh3) * 0.20) * 0.022 * perspFade * swellScale;

    let tiltX = gradX * 14.0;
    let tiltZ = -gradY * 14.0;
    let heave = swellH * 6.5;
    let pushAx = 0;
    let pushAy = 0;
    let torque = 0;

    if (dropsActive) {
        const windState = clamp(windGain * 0.45, 0, 1.2);
        const safeAspect = Math.max(0.8, aspect);
        for (let i = 0; i < 8; i++) {
            const off = i * 4;
            const age = dropsData[off + 2];
            if (age < 0 || age > 3.5) continue;
            const dx0 = dropsData[off];
            const dy0 = dropsData[off + 1];
            const strength = dropsData[off + 3];

            const depthScale = 0.58 + (1.18 - 0.58) * clamp(dy0, 0, 1);
            const squash = 0.38 + (0.65 - 0.38) * clamp(dy0, 0, 1);
            const advX = windDirX * 0.0165 * windState * age;
            const advY = windDirY * 0.0165 * windState * age;
            const rx = ((nx - dx0) * aspect - advX) / depthScale;
            const ry = (-(ny - dy0 - advY) / squash) / depthScale;
            const r = Math.hypot(rx, ry);
            const maxReach = 0.16 + age * 0.31;
            if (r < 0.005 || r > maxReach) continue;

            const r0 = age * 0.188;
            const dr = r - r0;
            const sigma = 0.036 + age * 0.024;
            if (Math.abs(dr) > sigma * 3.2) continue;

            const env = Math.exp(-(dr * dr) / (2 * sigma * sigma)) * smoothstep(0.004, 0.024, r);
            const lifeEnv = smoothstep(0, 0.06, age) * Math.exp(-age * 1.05) * smoothstep(3.5, 2.0, age);
            const geomSpread = 1 / Math.sqrt(1 + r * 5.2);
            const power = strength * lifeEnv * geomSpread;

            const dirX = rx / r;
            const dirY = ry / r;

            const u = dr / sigma;
            const tiltFactor = u * env * (u >= 0 ? 1.15 : 0.72);
            const tiltMag = 0.96 * power * tiltFactor;
            tiltX += dirX * tiltMag;
            tiltZ += dirY * tiltMag;

            heave += env * power * 0.55;

            const pushEnv = env * power;
            const pushMag = 0.24 * pushEnv;
            pushAx += (dirX * pushMag) / safeAspect;
            pushAy += (-dirY * pushMag) * squash;

            const waveAng = Math.atan2(-dirY, dirX);
            torque += (Math.sin(2 * (waveAng - leafAngle)) * 1.8 + (dirX >= 0 ? 0.55 : -0.55)) * pushEnv * 2.2;
        }
    }

    return {
        tiltX: clamp(tiltX, -0.78, 0.78),
        tiltZ: clamp(tiltZ, -0.78, 0.78),
        heave: clamp(heave, -0.70, 0.70),
        pushAx,
        pushAy,
        torque
    };
}

export class LakeLeafPool {
    private readonly slots: LeafSlot[];

    public readonly dataA = new Float32Array(MAX_LAKE_LEAVES * 4);
    public readonly dataB = new Float32Array(MAX_LAKE_LEAVES * 4);
    public readonly dataC = new Float32Array(MAX_LAKE_LEAVES * 4);

    private lastStepMs = 0;
    private spawnCooldown = 0.7;

    constructor() {
        this.slots = Array.from({ length: MAX_LAKE_LEAVES }, () => ({
            nx: 0,
            ny: 0,
            vx: 0,
            vy: 0,
            altitude: 0,
            fallSpeed: 0.18,
            angle: 0,
            spinSpeed: 0,
            flutterPhase: 0,
            flutterFreq: 1.9,
            tumblePhase: 0,
            tumbleFreq: 2.2,
            scale: 1,
            kind: LEAF_KIND_MAPLE,
            tone: 0.5,
            landingAge: 10,
            floatAge: 0,
            floatLife: 28,
            tiltX: 0,
            tiltZ: 0,
            heave: 0,
            active: false
        }));
        this.clear();
    }

    public clear(): void {
        for (let i = 0; i < MAX_LAKE_LEAVES; i++) {
            this.slots[i].active = false;
            this.dataB[i * 4 + 3] = 0;
        }
        this.lastStepMs = 0;
        this.spawnCooldown = 0.65;
    }

    private spawnFromEdge(
        kind: LeafKind,
        windAmp: number,
        windDirX: number,
        windDirY: number,
        aspect: number
    ): void {
        const slot = this.slots.find(s => !s.active);
        if (!slot) return;

        const blowRight = windDirX >= 0;
        if (Math.random() < 0.62) {
            slot.nx = blowRight ? (0.04 + Math.random() * 0.68) : (0.28 + Math.random() * 0.68);
            slot.ny = -0.022;
        } else {
            slot.nx = blowRight ? -0.022 : 1.022;
            slot.ny = 0.04 + Math.random() * 0.40;
        }

        const isPetal = kind === LEAF_KIND_SAKURA;
        const safeAspect = Math.max(0.8, aspect);
        const windDriftScale = 0.014 + 0.020 * clamp((windAmp - 0.3) / 1.7, 0, 1);
        const initAirDrift = windDriftScale * (isPetal ? 2.6 : 2.1);

        slot.vx = (windDirX * initAirDrift) / safeAspect;
        slot.vy = windDirY * initAirDrift * 0.50 + (isPetal ? 0.044 : 0.056);
        slot.altitude = 0.68 + Math.random() * 0.28;
        slot.fallSpeed = (isPetal ? 0.15 : 0.19) + Math.random() * 0.05;
        slot.angle = Math.random() * Math.PI * 2;
        slot.spinSpeed = (Math.random() - 0.5) * (isPetal ? 1.8 : 1.25);
        slot.flutterPhase = Math.random() * Math.PI * 2;
        slot.flutterFreq = (isPetal ? 1.8 : 1.55) + Math.random() * 0.75;
        slot.tumblePhase = Math.random() * Math.PI * 2;
        slot.tumbleFreq = (isPetal ? 2.1 : 1.7) + Math.random() * 0.9;
        slot.scale = (isPetal ? 0.80 : 0.88) + Math.random() * 0.32;
        slot.kind = kind;
        slot.tone = Math.random();
        slot.landingAge = 10;
        slot.floatAge = 0;
        slot.floatLife = (isPetal ? 20 : 26) + Math.random() * 12 + (windAmp < 0.6 ? 5 : 0);
        slot.tiltX = 0;
        slot.tiltZ = 0;
        slot.heave = 0;
        slot.active = true;
    }

    public sync(ctx: LeafSyncContext): { active: boolean; hasAirborne: boolean } {
        const dt = this.lastStepMs > 0 ? Math.min(0.08, Math.max(0, (ctx.nowMs - this.lastStepMs) / 1000)) : 0.016;
        this.lastStepMs = ctx.nowMs;

        if (ctx.inTransition) {
            for (let i = 0; i < MAX_LAKE_LEAVES; i++) {
                if (this.slots[i].active) {
                    this.slots[i].active = false;
                    this.dataB[i * 4 + 3] = 0;
                }
            }
            return { active: false, hasAirborne: false };
        }

        const sakuraAct = evalSakuraActivity(ctx.dayOfYear, ctx.springWeight, ctx.budShow);
        const autumnAct = evalAutumnShedActivity(ctx.dayOfYear, ctx.matureCut);
        const activeSeasonAct = Math.max(sakuraAct, autumnAct);
        const targetMaxCount = activeSeasonAct > 0.05
            ? Math.min(MAX_LAKE_LEAVES, Math.max(3, Math.round(3 + activeSeasonAct * 6 + Math.min(2, ctx.windAmp))))
            : 0;

        let liveCount = 0;
        for (let i = 0; i < MAX_LAKE_LEAVES; i++) {
            if (this.slots[i].active) liveCount++;
        }

        if (activeSeasonAct > 0.05 && liveCount < targetMaxCount) {
            this.spawnCooldown -= dt * (0.65 + ctx.windAmp * 0.60) * (0.45 + activeSeasonAct * 0.85);
            if (this.spawnCooldown <= 0) {
                const kind: LeafKind = sakuraAct >= autumnAct
                    ? LEAF_KIND_SAKURA
                    : (Math.random() < 0.52 ? LEAF_KIND_MAPLE : LEAF_KIND_GINKGO);
                this.spawnFromEdge(kind, ctx.windAmp, ctx.windDirX, ctx.windDirY, ctx.aspect);
                this.spawnCooldown = liveCount < 3 ? (0.65 + Math.random() * 0.75) : (2.1 + Math.random() * 2.5);
            }
        }

        const safeAspect = Math.max(0.8, ctx.aspect);
        const windDriftScale = 0.014 + 0.020 * clamp((ctx.windAmp - 0.3) / 1.7, 0, 1);

        let anyActive = false;
        let hasAirborne = false;

        for (let i = 0; i < MAX_LAKE_LEAVES; i++) {
            const s = this.slots[i];
            const off = i * 4;
            if (!s.active) {
                this.dataB[off + 3] = 0;
                continue;
            }

            const targetWaterVx = (ctx.windDirX * windDriftScale * 0.50) / safeAspect;
            const targetWaterVy = ctx.windDirY * windDriftScale * 0.44;

            if (s.altitude > 0) {
                const flare = smoothstep(0, 0.18, s.altitude);
                const effFallRate = s.fallSpeed * (0.58 + 0.42 * flare);
                s.altitude = Math.max(0, s.altitude - effFallRate * dt);
                s.flutterPhase += s.flutterFreq * (0.60 + 0.40 * flare) * dt;
                s.tumblePhase += s.tumbleFreq * (0.48 + 0.52 * flare) * dt;

                const isPetal = s.kind === LEAF_KIND_SAKURA;
                const swayAmp = (isPetal ? 0.032 : 0.024) * (0.75 + 0.40 * Math.min(1.6, ctx.windAmp)) * flare;
                const perpX = -ctx.windDirY;
                const perpY = ctx.windDirX;
                const swing = Math.cos(s.flutterPhase) * swayAmp;
                const airDrift = windDriftScale * (isPetal ? 2.6 : 2.1);

                const airVx = (ctx.windDirX * airDrift + perpX * swing) / safeAspect;
                const airVy = ctx.windDirY * airDrift * 0.50 + perpY * swing * 0.40 + (isPetal ? 0.044 : 0.056) * flare;

                const goalVx = targetWaterVx + (airVx - targetWaterVx) * flare;
                const goalVy = targetWaterVy + (airVy - targetWaterVy) * flare;
                const airDrag = 1 - Math.exp(-dt * 2.6);
                s.vx += (goalVx - s.vx) * airDrag;
                s.vy += (goalVy - s.vy) * airDrag;

                s.nx += s.vx * dt;
                s.ny += s.vy * dt;

                const spinDamp = Math.exp(-dt * (1.0 - flare) * 2.6);
                s.spinSpeed *= spinDamp;
                s.angle += (s.spinSpeed + Math.sin(s.flutterPhase) * 0.50 * flare) * dt;

                const wave = evalWaterSurfaceAtLeaf(
                    s.nx, s.ny, s.angle, safeAspect, ctx.breezePhase, ctx.windAmp,
                    ctx.windDirX, ctx.windDirY, ctx.seed, ctx.dropsData, ctx.dropsActive
                );
                const preAlign = (1 - flare) * (1 - Math.exp(-dt * 7.0));
                s.tiltX += (wave.tiltX - s.tiltX) * preAlign;
                s.tiltZ += (wave.tiltZ - s.tiltZ) * preAlign;
                s.heave += (wave.heave - s.heave) * preAlign;

                if (s.altitude <= 0) {
                    s.altitude = 0;
                    s.landingAge = 0.015;
                    s.floatAge = 0;
                }
                hasAirborne = true;
            } else {
                s.landingAge = Math.min(10, s.landingAge + dt);
                s.floatAge += dt;

                const wave = evalWaterSurfaceAtLeaf(
                    s.nx, s.ny, s.angle, safeAspect, ctx.breezePhase, ctx.windAmp,
                    ctx.windDirX, ctx.windDirY, ctx.seed, ctx.dropsData, ctx.dropsActive
                );
                const tiltSmooth = 1 - Math.exp(-dt * 7.5);
                s.tiltX += (wave.tiltX - s.tiltX) * tiltSmooth;
                s.tiltZ += (wave.tiltZ - s.tiltZ) * tiltSmooth;
                s.heave += (wave.heave - s.heave) * (1 - Math.exp(-dt * 6.0));

                s.vx += wave.pushAx * dt;
                s.vy += wave.pushAy * dt;
                const waterDrag = 1 - Math.exp(-dt * 1.05);
                s.vx += (targetWaterVx - s.vx) * waterDrag;
                s.vy += (targetWaterVy - s.vy) * waterDrag;

                const curSpeed = Math.hypot(s.vx * safeAspect, s.vy);
                if (curSpeed > 0.16) {
                    const cap = 0.16 / curSpeed;
                    s.vx *= cap;
                    s.vy *= cap;
                }

                s.spinSpeed += wave.torque * dt;
                s.spinSpeed = clamp(s.spinSpeed, -2.2, 2.2);
                s.spinSpeed *= Math.exp(-dt * 1.65);

                const gentleYaw = Math.sin(ctx.nowMs * 0.00055 + i * 2.1) * 0.04;
                s.nx += s.vx * dt;
                s.ny += s.vy * dt;
                s.angle += (s.spinSpeed + gentleYaw) * dt;

                if (s.landingAge < 1.75 || curSpeed > 0.025) {
                    hasAirborne = true;
                }
            }

            if (
                s.floatAge >= s.floatLife ||
                s.nx < -0.10 || s.nx > 1.10 ||
                s.ny < -0.10 || s.ny > 1.08
            ) {
                s.active = false;
                this.dataB[off + 3] = 0;
                continue;
            }

            const vanishAlpha = 1 - smoothstep(s.floatLife - 3.6, s.floatLife, s.floatAge);
            const offSeasonFade = (s.kind === LEAF_KIND_SAKURA ? sakuraAct : autumnAct) < 0.02
                ? Math.max(0, 1 - s.floatAge * 0.25)
                : 1.0;
            if (offSeasonFade <= 0.01) {
                s.active = false;
                this.dataB[off + 3] = 0;
                continue;
            }

            const alpha = clamp(vanishAlpha * offSeasonFade, 0, 1);

            this.dataA[off] = s.nx;
            this.dataA[off + 1] = s.ny;
            this.dataA[off + 2] = s.altitude;
            this.dataA[off + 3] = s.angle;

            this.dataB[off] = s.scale;
            this.dataB[off + 1] = s.kind + s.tone * 0.92;
            this.dataB[off + 2] = s.altitude > 0 ? Math.cos(s.tumblePhase) : s.landingAge;
            this.dataB[off + 3] = alpha;

            this.dataC[off] = s.tiltX;
            this.dataC[off + 1] = s.tiltZ;
            this.dataC[off + 2] = s.heave;
            this.dataC[off + 3] = 0;
            anyActive = true;
        }

        return { active: anyActive, hasAirborne };
    }
}

export const FLOATING_LEAVES_GLSL_UNIFORMS = `
uniform float u_leafActive;
uniform vec4 u_leafA[12];
uniform vec4 u_leafB[12];
uniform vec4 u_leafC[12];
`;

export const FLOATING_LEAVES_GLSL_FUNCS = `
void evalLeafLandingRipples(vec2 uv, float aspect, out vec2 leafGrad, out float leafHeight) {
    leafGrad = vec2(0.0);
    leafHeight = 0.0;
    if (u_leafActive < 0.5) return;

    for (int i = 0; i < 12; i++) {
        vec4 lb = u_leafB[i];
        float alpha = lb.w;
        if (alpha <= 0.01) continue;
        vec4 la = u_leafA[i];
        if (la.z > 0.001) continue;
        float age = lb.z;
        if (age <= 0.001 || age >= 1.70) continue;

        float depthScale = mix(0.58, 1.18, clamp(la.y, 0.0, 1.0));
        float squash = mix(0.38, 0.65, clamp(la.y, 0.0, 1.0));
        vec2 raw = vec2((uv.x - la.x) * aspect, -(uv.y - la.y) / squash) / depthScale;
        if (abs(raw.x) > 0.22 || abs(raw.y) > 0.22) continue;
        float r = length(raw);
        if (r < 0.002 || r > 0.20) continue;

        float isPetal = lb.y < 0.5 ? 1.0 : 0.0;
        float r0 = (isPetal > 0.5 ? 0.014 : 0.020) + age * (isPetal > 0.5 ? 0.082 : 0.096);
        float dr = r - r0;
        float sigma = 0.014 + age * 0.015;
        if (abs(dr) > sigma * 3.0) continue;

        float env = exp(-(dr * dr) / (2.0 * sigma * sigma)) * smoothstep(0.002, 0.012, r);
        float life = smoothstep(0.0, 0.045, age) * exp(-age * 2.05) * smoothstep(1.65, 0.90, age);
        float amp = (isPetal > 0.5 ? 0.036 : 0.052) * lb.x * life * alpha;

        float k = isPetal > 0.5 ? 150.0 : 132.0;
        float ph = k * (r - age * 0.105);
        float sPh = sin(ph);
        float cPh = cos(ph);
        float slopeR = env * (cPh - (dr / (k * sigma * sigma)) * sPh) * amp;

        vec2 dir = raw / r;
        leafGrad += vec2(-slopeR * dir.x, slopeR * dir.y);
        leafHeight += env * sPh * amp * 0.48;
    }
}

float mapleLobeD(vec2 q, float len, float wid) {
    float t = clamp(q.y / len, 0.0, 1.0);
    float profile = sin(pow(t, 0.68) * 3.14159);
    float baseFill = (1.0 - smoothstep(0.0, 0.36, t)) * 0.44;
    float shoulder = 1.0 + 0.14 * sin(t * 9.4248) * smoothstep(0.20, 0.46, t) * (1.0 - smoothstep(0.76, 0.96, t));
    float halfW = wid * (profile * 0.92 + baseFill) * shoulder;
    float dx = abs(q.x) - halfW;
    float dy = max(-q.y - 0.05, q.y - len);
    return max(dx, dy);
}

vec2 evalLeafShapeSDF(vec2 p, float kind) {
    if (kind < 0.5) {
        vec2 q = vec2(p.x * 1.24, p.y - 0.04);
        float r = length(q);
        float a = atan(q.y, q.x);
        float tipNotch = smoothstep(0.65, 1.0, sin(a)) * 0.16 * exp(-abs(q.x) * 4.5);
        float baseTaper = smoothstep(-0.20, -0.95, q.y) * 0.18;
        float rad = 0.62 - tipNotch - baseTaper + 0.06 * cos(a * 2.0);
        float d = r - rad;
        float mask = smoothstep(0.08, -0.05, d);
        float centerGrad = clamp(0.55 - q.y * 0.55, 0.0, 1.0);
        return vec2(mask, centerGrad);
    } else if (kind < 1.5) {
        vec2 q = p - vec2(0.0, -0.22);
        vec2 qM = vec2(abs(q.x), q.y);
        float d0 = mapleLobeD(q, 0.96, 0.27);
        vec2 q1 = vec2(qM.x * 0.6691 - qM.y * 0.7431, qM.x * 0.7431 + qM.y * 0.6691);
        float d1 = mapleLobeD(q1, 0.78, 0.23);
        vec2 q2 = vec2(qM.x * (-0.0698) - qM.y * 0.9976, qM.x * 0.9976 + qM.y * (-0.0698));
        float d2 = mapleLobeD(q2, 0.48, 0.17);
        float palmD = length(q - vec2(0.0, 0.18)) - 0.25;
        float stemD = max(abs(q.x) - 0.028, max(q.y - 0.05, -q.y - 0.42));
        float d = min(min(min(d0, d1), min(d2, palmD)), stemD);
        float mask = smoothstep(0.075, -0.04, d);
        float v0 = exp(-abs(q.x) * 18.0) * smoothstep(0.90, 0.04, q.y) * step(-0.02, q.y);
        float v1 = exp(-abs(q1.x) * 20.0) * smoothstep(0.72, 0.04, q1.y) * step(-0.02, q1.y);
        float tipBright = clamp(length(q) * 0.92 - max(v0, v1 * 0.80) * 0.45, 0.0, 1.0);
        return vec2(mask, tipBright);
    } else {
        vec2 q = p - vec2(0.0, -0.34);
        float r = length(q);
        float a = atan(q.x, q.y);
        float absA = abs(a);
        float outerEdge = 0.86 - 0.14 * exp(-absA * absA * 18.0) - 0.06 * absA;
        float angDist = (absA - 0.96) * max(0.28, r);
        float fanMaskD = max(max(r - outerEdge, angDist), 0.12 - r);
        float stemD = max(abs(q.x) - 0.034, max(q.y - 0.18, -q.y - 0.44));
        float d = min(fanMaskD, stemD);
        float mask = smoothstep(0.08, -0.04, d);
        float fanRib = 0.5 + 0.5 * cos(a * 14.0);
        float fanGrad = clamp(r / 0.88 - fanRib * 0.08, 0.0, 1.0);
        return vec2(mask, fanGrad);
    }
}

vec3 compositeFloatingLeaves(
    vec3 col,
    vec2 uv,
    float aspect,
    vec3 V,
    vec2 nTotal,
    float dayVis,
    float nightVis,
    float fireWeight,
    float sunShade,
    float moonShade
) {
    if (u_leafActive < 0.5) return col;

    float witherAmt = u_treePhenology.z;
    float bodyShade = max(sunShade, moonShade);
    float nightMix = smoothstep(0.05, 0.85, nightVis);
    float squash = mix(0.54, 0.78, smoothstep(0.05, 0.95, uv.y));
    float sinT = squash;
    float cosT = sqrt(max(0.06, 1.0 - sinT * sinT));
    float perspSize = mix(0.72, 1.18, smoothstep(0.04, 0.92, uv.y));

    for (int i = 0; i < 12; i++) {
        vec4 lb = u_leafB[i];
        float alpha = lb.w;
        if (alpha <= 0.005) continue;

        vec4 la = u_leafA[i];
        vec4 lc = u_leafC[i];
        vec2 lPos = la.xy;
        float alt = la.z;
        float ang = la.w;
        float lScale = lb.x;
        float kind = floor(lb.y);
        float tone = fract(lb.y) / 0.92;
        float tumbleVal = lb.z;
        float tiltX = lc.x;
        float tiltZ = lc.y;
        float heave = lc.z;

        float baseSize = (kind < 0.5 ? 0.0115 : 0.0185) * lScale * perspSize;
        float reachX = (baseSize * (2.8 + alt * 1.4)) / max(0.5, aspect);
        float reachY = baseSize * (2.8 + alt * 2.2) + 0.075 * alt + 0.018;
        if (abs(uv.x - lPos.x) > reachX || abs(uv.y - lPos.y) > reachY) continue;

        float airBlend = smoothstep(0.0, 0.18, alt);
        float waterWeight = 1.0 - airBlend;
        float effTiltX = tiltX * waterWeight;
        float effTiltZ = tiltZ * waterWeight;
        vec2 bodyPos = vec2(lPos.x, lPos.y - heave * 0.0055 * waterWeight);

        vec2 flatShadowOff = vec2((0.0022 - effTiltX * 0.0075) / max(0.5, aspect), 0.0038 + max(0.0, heave) * 0.0030 - effTiltZ * 0.0065)
            + vec2(nTotal.x * 0.006, -nTotal.y * 0.009);
        vec2 airShadowOff = vec2(0.004 * alt, 0.072 * alt);
        vec2 shadowPos = bodyPos + mix(flatShadowOff, airShadowOff, airBlend);
        vec2 sdRaw = vec2((uv.x - shadowPos.x) * aspect, (uv.y - shadowPos.y) / squash);
        float shadowR = baseSize * mix(0.86, 1.12, alt);
        float shDist = length(sdRaw) / max(0.001, shadowR);
        if (shDist < 1.65) {
            float shBlur = mix(0.46, 1.15, alt);
            float shMask = smoothstep(1.0 + shBlur * 0.5, 0.15, shDist);
            float shStrength = mix(0.24, 0.09, alt) * alpha * (u_dark > 0.5 ? 0.85 : 1.0);
            col = mix(col, u_deepWater * 0.68, shMask * shStrength);
        }

        vec2 dScr = vec2((uv.x - bodyPos.x) * aspect, uv.y - bodyPos.y);
        float denomY = max(0.20, mix(sinT - effTiltZ * cosT, 1.0, airBlend));
        float uPlane = dScr.x * sqrt(1.0 + effTiltX * effTiltX * 1.25);
        float vPlane = ((dScr.y - dScr.x * effTiltX * cosT * 1.15) / denomY) * sqrt(1.0 + effTiltZ * effTiltZ * 1.15);

        float curSize = baseSize * (1.0 + alt * 0.52 + heave * 0.06 * waterWeight);
        float ca = cos(-ang);
        float sa = sin(-ang);
        vec2 p = vec2(uPlane * ca - vPlane * sa, uPlane * sa + vPlane * ca) / max(0.001, curSize);
        if (airBlend > 0.001) {
            float tumbleSquash = mix(1.0, max(0.32, abs(tumbleVal)), airBlend);
            p.y /= tumbleSquash;
        }
        if (abs(p.x) > 1.25 || abs(p.y) > 1.25) continue;

        vec2 shape = evalLeafShapeSDF(p, kind);
        float mask = shape.x * alpha;
        if (mask <= 0.005) continue;

        vec3 leafCol;
        if (kind < 0.5) {
            vec3 petalTip = mix(vec3(0.99, 0.76, 0.84), vec3(0.96, 0.66, 0.78), tone);
            vec3 petalBase = vec3(1.00, 0.93, 0.95);
            leafCol = mix(petalTip, petalBase, shape.y * 0.68);
        } else if (kind < 1.5) {
            vec3 freshMaple = mix(vec3(0.58, 0.10, 0.09), vec3(0.92, 0.30, 0.13), clamp(tone * 0.45 + shape.y * 0.60, 0.0, 1.0));
            vec3 dryMaple = mix(vec3(0.32, 0.15, 0.10), vec3(0.54, 0.27, 0.15), clamp(tone * 0.45 + shape.y * 0.60, 0.0, 1.0));
            leafCol = mix(freshMaple, dryMaple, clamp(witherAmt * 0.85, 0.0, 0.88));
        } else {
            vec3 freshGinkgo = mix(vec3(0.86, 0.56, 0.12), vec3(0.99, 0.84, 0.28), clamp(tone * 0.50 + shape.y * 0.50, 0.0, 1.0));
            vec3 dryGinkgo = mix(vec3(0.50, 0.35, 0.16), vec3(0.68, 0.52, 0.25), clamp(tone * 0.50 + shape.y * 0.50, 0.0, 1.0));
            leafCol = mix(freshGinkgo, dryGinkgo, clamp(witherAmt * 0.85, 0.0, 0.88));
        }

        vec2 camberLocal = vec2(p.x * 0.30, -p.y * 0.24);
        vec2 camberWorld = vec2(camberLocal.x * ca + camberLocal.y * sa, -camberLocal.x * sa + camberLocal.y * ca);
        vec3 leafN = normalize(vec3(effTiltX * 1.80 + camberWorld.x, 1.0, effTiltZ * 1.80 - camberWorld.y));
        float nDotL = clamp(dot(leafN, u_domLightDir), 0.0, 1.0);
        float slopeLight = mix(0.70, 1.24, smoothstep(0.06, 0.88, nDotL));
        leafCol *= mix(1.0, slopeLight, 0.90);
        leafCol *= (1.0 + clamp(heave * 0.10 * waterWeight, -0.08, 0.10));

        if (fireWeight > 0.01) {
            leafCol = mix(leafCol, leafCol * vec3(1.06, 0.84, 0.68) + vec3(0.08, 0.03, 0.0), fireWeight * 0.46);
        }
        if (bodyShade > 0.004) {
            leafCol *= (1.0 - bodyShade * 0.18);
        }
        if (nightMix > 0.01) {
            vec3 nightTint = u_dark > 0.5 ? vec3(0.06, 0.11, 0.20) : vec3(0.18, 0.26, 0.40);
            leafCol = mix(leafCol, leafCol * (u_dark > 0.5 ? 0.32 : 0.46) + nightTint * 0.35, nightMix);
        }
        if (u_dark > 0.5 && dayVis > 0.01) {
            leafCol *= 0.82;
        }

        if (waterWeight > 0.05) {
            vec3 Hleaf = normalize(u_domLightDir + V);
            float wetSpec = pow(max(dot(leafN, Hleaf), 0.0), 14.0) * (1.0 - bodyShade * 0.50) * (0.24 + 0.42 * dayVis);
            float rimFresnel = pow(1.0 - clamp(dot(leafN, V), 0.0, 1.0), 2.5) * 0.25;
            vec3 sheenCol = mix(mix(u_midSky, u_horizon, 0.55), u_sunTint, 0.48 * dayVis);
            leafCol += sheenCol * (wetSpec * 0.72 + rimFresnel * 0.50) * waterWeight * (u_dark > 0.5 ? 0.76 : 0.88);
        }

        col = mix(col, leafCol, mask * mix(0.93, 0.96, airBlend));
    }

    return col;
}
`;

export const FLOATING_LEAVES_GLSL_MAIN_CALLS = `
    // 波场合成处：
    vec2 leafWaveGrad;
    float leafWaveH;
    evalLeafLandingRipples(v_uv, aspect, leafWaveGrad, leafWaveH);
    vec2 bgWaveGrad = windGrad + rainGrad + leafWaveGrad;
    float hTotal = windHeight + rainHeight + leafWaveH + hC;

    // 波脊微光之后、空气前景雾之前：
    if (u_leafActive > 0.5) {
        col = compositeFloatingLeaves(col, v_uv, aspect, V, nTotal, dayVis, nightVis, fireWeight, sunShade, moonShade);
    }
`;
