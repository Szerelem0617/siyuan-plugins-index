/**
 * water/surface-leaves.ts
 *
 * 零 FBO、纯 GPU 解析 SDF 的 3D 视锥统一双投影落叶与画外春樱物理池：
 *
 * 1. 真实三维相机视锥双投影（与 `shaders.ts` 主斜视相机 100% 数学同源）：
 *    - 湖面为水平镜面 `Y = 0`，相机位于 `(0, H_CAM = 1.0, 0)`，视线斜率 `s(v) = -0.24 - 0.58 * v^0.95`；
 *    - 任意空中 3D 叶片 `P = (X, Y, Z)` 导出同一组横向坐标 `u` 与两张纵向像：
 *      - 空中实体像：`projectWorld3D(X, +Y, Z)` —— 当 `Y > H_CAM - 0.24·Z` 时 `airV < 0`（严格在画框顶缘外，前景跳过）；
 *      - 水中镜像像：`projectWorld3D(X, -Y, Z)` —— 即使头顶实体在画外，倒影仍清晰落于镜湖并随统一水波法线 `nTotal` 折射。
 * 2. 严禁画面内凭空浮现：
 *    - 画外飘入（春樱 / 远风秋叶 / 测试波）仅允许「上风向侧边画外（`u = ±0.048`）」或「顶/底双画外（`v_air < -0.12 && v_refl > 1.12`）」两条路径入画；
 *    - 树冠移交落叶（大风由 `leaf-mesh.ts` 1:1 移交真实枝梢坐标）在画外顶缘之上出生，水中镜像与脱枝点像素级重合。
 * 3. 零模糊解析渲染 + 真实水波物理（继承自验收通过的 `floating-leaves.archive.ts`）：
 *    - 不分配离屏 FBO，打包为 4 组 `vec4[12]` Uniform 直送 `shaders.ts`，由每像素解析 SDF 锐利绘制（省去 3.7MB FBO 显存与双重采样模糊）；
 *    - 落水瞬间零延迟激活 `evalLeafLandingRipples` 微涟漪，并转入 3D 刚体波面俯仰/侧倾、起伏与点击波径向滑推。
 */

import { MAX_DROPS } from "./drop-pool";
import type { DetachedTreeLeafHandoff } from "./leaf-mesh";
import { TREE_UV_SCALE_X, TREE_UV_SCALE_Y } from "./tree-shared-glsl";

export const MAX_SURFACE_LEAVES = 12;

export const SURFACE_KIND_SAKURA = 0;
export const SURFACE_KIND_MAPLE = 1;
export const SURFACE_KIND_GINKGO = 2;

export type SurfaceLeafKind = 0 | 1 | 2;
export type LeafTestKind = "sakura" | "autumn";

// 与 shaders.ts `camY = mix(-0.24, -0.82, pow(v, 0.95))` 及 `rawI.x = (u - 0.5) * aspect * 0.68` 100% 同源
const H_CAM = 1.0;
const SLOPE_TOP = -0.24;
const SLOPE_SPAN = 0.58;
const CAM_X_SCALE = 0.68;

interface SurfaceLeafSlot {
    active: boolean;
    kind: SurfaceLeafKind;
    isTest: boolean;
    /** 真实 3D 世界坐标（湖面 Y = 0，前向深度 Z > 0，横向 X） */
    wx: number;
    wy: number;
    wz: number;
    /** 空中 3D 飘落速度 */
    vx: number;
    vyFall: number;
    vz: number;
    /** 触水后的屏幕水面坐标与漂移速度 */
    nx: number;
    ny: number;
    nvx: number;
    nvy: number;
    /** 姿态与舒缓滑翔参数（杜绝高频虫翅抖动） */
    angle: number;
    spinSpeed: number;
    flutterPhase: number;
    flutterFreq: number;
    tumblePhase: number;
    tumbleFreq: number;
    scale: number;
    tone: number;
    wither: number;
    landingAge: number;
    floatAge: number;
    floatLife: number;
    /** 3D 刚体波面倾角与起伏 */
    tiltX: number;
    tiltZ: number;
    heave: number;
    touchedDown: boolean;
    fadeOut: boolean;
    fadeAlpha: number;
    /** 空中横向飘移限幅：记录入画初始水平坐标与本叶最大横跨距离，避免横穿全屏不落水 */
    airStartVisU: number;
    maxAirUSpan: number;
}

export interface SurfaceLeafSyncParams {
    readonly dt: number;
    readonly nowMs: number;
    readonly dayOfYear: number;
    readonly witherAmt: number;
    readonly windStrength: number;
    readonly windDirX: number;
    readonly windDirY: number;
    readonly breezePhase: number;
    readonly seed: readonly [number, number, number, number];
    readonly aspect: number;
    readonly skyChasing: boolean;
    readonly reducedMotion: boolean;
    readonly dropsData: Float32Array;
    readonly dropsActive: boolean;
}

export interface SurfaceLeafSyncResult {
    readonly active: boolean;
    readonly needsHighFps: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

function screenVToSlope(v: number): number {
    return SLOPE_TOP - SLOPE_SPAN * Math.pow(Math.max(0.0001, v), 0.95);
}

function slopeToScreenV(s: number): number {
    const t = (SLOPE_TOP - s) / SLOPE_SPAN;
    if (t <= 0) return t * 1.15;
    return Math.pow(t, 1 / 0.95);
}

function projectWorld3D(x: number, y: number, z: number, aspect: number): { u: number; v: number; persp: number } {
    const invZ = 1 / Math.max(0.25, z);
    const s = (y - H_CAM) * invZ;
    const u = 0.5 + (x * invZ) / (CAM_X_SCALE * aspect);
    const v = slopeToScreenV(s);
    return { u, v, persp: clamp(1.74 * invZ, 0.54, 1.42) };
}

/** 湖面 Y = 0 上屏幕纵坐标 ny 对应的精确 1/Z 透视缩放（与 projectWorld3D(x, 0, z) 100% 连续无跳变） */
function waterSurfacePersp(ny: number): number {
    const invZ = -screenVToSlope(clamp(ny, 0.001, 1.2)) / H_CAM;
    return clamp(1.74 * invZ, 0.54, 1.42);
}

function isSpringSakuraDay(day: number): boolean {
    return day >= 76 && day <= 128;
}

function isAutumnLeafDay(day: number): boolean {
    return day >= 265 && day <= 346;
}

/**
 * 湖面长波涌浪 + 用户点击波包高斯导数在浮叶位置的真实 3D 刚体倾角、起伏、径向滑推与顺波扭矩（零果冻抖动）。
 */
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
        for (let i = 0; i < MAX_DROPS; i++) {
            const off = i * 4;
            const age = dropsData[off + 2];
            if (age < 0 || age > 3.5) continue;
            const strength = dropsData[off + 3];
            if (strength < 0.40) continue;

            const dx0 = dropsData[off];
            const dy0 = dropsData[off + 1];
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

export class SurfaceLeafPool {
    private readonly slots: SurfaceLeafSlot[];

    /**
     * 打包给 `shaders.ts` 的 4 组零分配 Uniform 数组（共 48 vec4，安全低于 WebGL1 128 下限）：
     * - dataA[i] = (u, airV, wy, angle)
     * - dataB[i] = (airScale, kind + tone * 0.90, cos(tumblePhase), alpha)
     * - dataC[i] = (tiltX, tiltZ, heave, reflV)
     * - dataD[i] = (reflScale, wither, landingAge, 0)
     */
    public readonly dataA = new Float32Array(MAX_SURFACE_LEAVES * 4);
    public readonly dataB = new Float32Array(MAX_SURFACE_LEAVES * 4);
    public readonly dataC = new Float32Array(MAX_SURFACE_LEAVES * 4);
    public readonly dataD = new Float32Array(MAX_SURFACE_LEAVES * 4);
    /** 屏幕空间紧致包围盒 [minU, minV, maxU, maxV]：供片元着色器单分支跳过 85%+ 无关像素 */
    public readonly fgBounds = new Float32Array([2, 2, -1, -1]);
    public readonly reflBounds = new Float32Array([2, 2, -1, -1]);
    public readonly rippleBounds = new Float32Array([2, 2, -1, -1]);

    private spawnTimerSec = 2.2;
    private activeCount = 0;

    constructor() {
        this.slots = Array.from({ length: MAX_SURFACE_LEAVES }, () => ({
            active: false,
            kind: SURFACE_KIND_MAPLE,
            isTest: false,
            wx: 0,
            wy: 0,
            wz: 2,
            vx: 0,
            vyFall: 0.15,
            vz: 0,
            nx: 0,
            ny: 0,
            nvx: 0,
            nvy: 0,
            angle: 0,
            spinSpeed: 0,
            flutterPhase: 0,
            flutterFreq: 1.5,
            tumblePhase: 0,
            tumbleFreq: 1.2,
            scale: 1,
            tone: 0.5,
            wither: 0,
            landingAge: 10,
            floatAge: 0,
            floatLife: 24,
            tiltX: 0,
            tiltZ: 0,
            heave: 0,
            touchedDown: false,
            fadeOut: false,
            fadeAlpha: 1,
            airStartVisU: -1,
            maxAirUSpan: 0.36
        }));
        this.clear();
    }

    public clear(): void {
        for (let i = 0; i < MAX_SURFACE_LEAVES; i++) {
            this.slots[i].active = false;
            this.dataB[i * 4 + 3] = -1;
        }
        this.fgBounds[0] = 2; this.fgBounds[1] = 2; this.fgBounds[2] = -1; this.fgBounds[3] = -1;
        this.reflBounds[0] = 2; this.reflBounds[1] = 2; this.reflBounds[2] = -1; this.reflBounds[3] = -1;
        this.rippleBounds[0] = 2; this.rippleBounds[1] = 2; this.rippleBounds[2] = -1; this.rippleBounds[3] = -1;
        this.activeCount = 0;
        this.spawnTimerSec = 2.0;
    }

    /**
     * 接收 `leaf-mesh.ts` 大风阵风 1:1 移交的真实脱枝树叶：
     * - 反解枝梢真实 3D 坐标 `(X, Y_tree, Z)`（实体严格位于画面顶缘之上，水影精确重合刚消失的树叶）；
     * - 约 65% 向镜头前下方湖心沉降，越过屏幕顶缘滑入画面、与上升水影于 `Y = 0` 精确汇合触水；
     * - 约 35% 吹向远岸高空，实体全程未入画，仅于水面反射层目送其掠湖远去。
     */
    public spawnFromTreeHandoffs(
        handoffs: readonly DetachedTreeLeafHandoff[],
        windStrength: number,
        windDirX: number,
        aspect: number,
        isTest = false
    ): void {
        const windNorm = clamp((windStrength - 0.30) / 1.70, 0, 1);
        for (let k = 0; k < handoffs.length; k++) {
            const slot = this.allocSlot(isTest);
            if (!slot) break;

            const h = handoffs[k];
            const uTwig = (h.anchorU * TREE_UV_SCALE_X) / Math.max(0.25, aspect);
            const vTwig = clamp(h.anchorV * TREE_UV_SCALE_Y, 0.04, 0.62);
            const sRefl = screenVToSlope(vTwig);

            const entersCamera = isTest ? true : (k % 3 !== 2);
            const yTree = entersCamera
                ? 0.66 + Math.random() * 0.24
                : 1.06 + Math.random() * 0.38;
            const z0 = (-yTree - H_CAM) / sRefl;
            const x0 = (uTwig - 0.5) * CAM_X_SCALE * aspect * z0;

            const driftSpd = (0.065 + windNorm * 0.115) * (0.84 + Math.random() * 0.32);
            slot.active = true;
            slot.kind = h.treeId === 1 ? SURFACE_KIND_GINKGO : SURFACE_KIND_MAPLE;
            slot.isTest = isTest;
            slot.wx = x0;
            slot.wy = yTree;
            slot.wz = z0;
            slot.vx = Math.max(0.048, windDirX * driftSpd + 0.028);
            slot.vyFall = entersCamera ? (0.072 + Math.random() * 0.022) : (0.052 + Math.random() * 0.022);
            slot.vz = entersCamera
                ? -(0.16 + Math.random() * 0.12)
                : (0.10 + Math.random() * 0.16);
            slot.nx = uTwig;
            slot.ny = vTwig;
            slot.nvx = 0;
            slot.nvy = 0;
            slot.angle = h.angle;
            slot.spinSpeed = (Math.random() - 0.5) * 0.22;
            slot.flutterPhase = (windDirX >= 0 ? 0 : Math.PI) + (Math.random() - 0.5) * 1.1;
            slot.flutterFreq = 0.96 + Math.random() * 0.36;
            slot.tumblePhase = Math.random() * Math.PI * 2;
            slot.tumbleFreq = 0.72 + Math.random() * 0.34;
            slot.scale = 0.92 + Math.random() * 0.26;
            slot.tone = h.tone;
            slot.wither = h.wither;
            slot.landingAge = 10;
            slot.floatAge = 0;
            slot.floatLife = 22 + Math.random() * 12;
            slot.tiltX = 0;
            slot.tiltZ = 0;
            slot.heave = 0;
            slot.touchedDown = false;
            slot.fadeOut = false;
            slot.fadeAlpha = 1;
            slot.airStartVisU = -1;
            slot.maxAirUSpan = 0.26 + Math.random() * 0.24;
        }
    }

    /**
     * 调试测试波：任意季节/日期均可即时召唤一波严格从画外飘入的春樱或秋叶（红枫+黄绿银杏），
     * 错峰排布于侧缘外与顶/底双画外，零画内凭空闪现，不受非当季淡出约束。
     */
    public spawnTestWave(
        testKind: LeafTestKind,
        windStrength: number,
        windDirX: number,
        aspect: number
    ): void {
        const effWind = Math.max(1.05, windStrength);
        const count = testKind === "sakura" ? 6 : 5;
        for (let k = 0; k < count; k++) {
            const kind: SurfaceLeafKind = testKind === "sakura"
                ? SURFACE_KIND_SAKURA
                : (k % 2 === 0 ? SURFACE_KIND_MAPLE : SURFACE_KIND_GINKGO);
            // 秋叶测试混合鲜明红枫、黄绿银杏与少量微枯叶缘，便于直观对比形色与水波质感
            const wither = testKind === "sakura" ? 0 : (k === 4 ? 0.55 : k === 3 ? 0.24 : 0.04);
            this.spawnFromOutsideViewport(kind, wither, effWind, windDirX, aspect, true, k);
        }
    }

    public sync(p: SurfaceLeafSyncParams): SurfaceLeafSyncResult {
        if (p.reducedMotion) {
            this.clear();
            return { active: false, needsHighFps: false };
        }

        const d = ((p.dayOfYear % 365) + 365) % 365;
        const inSakura = isSpringSakuraDay(d);
        const inAutumn = isAutumnLeafDay(d);
        const windNorm = clamp((p.windStrength - 0.30) / 1.70, 0, 1);

        // 自然画外飘入调度（拖动日期过渡期间暂停生成，绝不在画内浮现）
        if (!p.skyChasing && (inSakura || inAutumn)) {
            this.spawnTimerSec -= p.dt;
            if (this.spawnTimerSec <= 0) {
                if (inSakura) {
                    const maxSakura = Math.min(9, Math.round(4 + windNorm * 4));
                    if (this.activeCount < maxSakura) {
                        this.spawnFromOutsideViewport(SURFACE_KIND_SAKURA, 0, p.windStrength, p.windDirX, p.aspect, false, -1);
                    }
                    this.spawnTimerSec = (1.8 + Math.random() * 2.0) / (0.65 + windNorm * 0.85);
                } else {
                    if (this.activeCount < 5) {
                        const kind: SurfaceLeafKind = Math.random() < 0.50 ? SURFACE_KIND_MAPLE : SURFACE_KIND_GINKGO;
                        const seasonWither = Math.max(p.witherAmt, d >= 326 ? 0.82 : 0);
                        const w = clamp(seasonWither + (Math.random() - 0.40) * 0.32, 0, 0.92);
                        this.spawnFromOutsideViewport(kind, w, p.windStrength, p.windDirX, p.aspect, false, -1);
                    }
                    this.spawnTimerSec = (5.2 + Math.random() * 4.2) / (0.65 + windNorm * 0.80);
                }
            }
        }

        const safeAspect = Math.max(0.8, p.aspect);
        const windDriftScale = 0.014 + 0.020 * windNorm;
        let packedCount = 0;
        let needsHighFps = false;
        let fgMinU = 2, fgMinV = 2, fgMaxU = -1, fgMaxV = -1;
        let rfMinU = 2, rfMinV = 2, rfMaxU = -1, rfMaxV = -1;
        let rpMinU = 2, rpMinV = 2, rpMaxU = -1, rpMaxV = -1;

        for (let i = 0; i < MAX_SURFACE_LEAVES; i++) {
            const lf = this.slots[i];
            if (!lf.active) continue;

            if (!lf.isTest && ((lf.kind === SURFACE_KIND_SAKURA && !inSakura) || (lf.kind !== SURFACE_KIND_SAKURA && !inAutumn))) {
                lf.fadeOut = true;
            }
            if (lf.fadeOut) {
                lf.fadeAlpha -= p.dt * 1.45;
                if (lf.fadeAlpha <= 0) {
                    lf.active = false;
                    continue;
                }
            }

            const targetWaterVx = (p.windDirX * windDriftScale * 0.50) / safeAspect;
            const targetWaterVy = p.windDirY * windDriftScale * 0.44;
            let uOut: number;
            let airVOut: number;
            let airScaleOut: number;
            let reflVOut: number;
            let reflScaleOut: number;

            if (!lf.touchedDown) {
                const flare = smoothstep(0, 0.22, lf.wy);
                const isPetal = lf.kind === SURFACE_KIND_SAKURA;
                lf.flutterPhase += lf.flutterFreq * (0.64 + 0.36 * flare) * p.dt;
                lf.tumblePhase += lf.tumbleFreq * (0.52 + 0.48 * flare) * p.dt;

                // 真实纸片/落叶的耦合钟摆滑翔 + 横跨距离柔和阻尼（保留 S 形摇曳，但绝大多数叶片自然落入镜湖而非横穿出屏！）
                const swingCos = Math.cos(lf.flutterPhase);
                const swingSin = Math.sin(lf.flutterPhase);
                const glideLift = 0.55 + 0.65 * (swingCos * swingCos);
                const effFall = lf.vyFall * (0.50 + 0.50 * flare) * glideLift;
                lf.wy = Math.max(0, lf.wy - effFall * p.dt);

                const curVisU = projectWorld3D(lf.wx, lf.wy, lf.wz, p.aspect).u;
                if (lf.airStartVisU < 0 && curVisU >= 0 && curVisU <= 1) {
                    lf.airStartVisU = curVisU;
                }
                let driftDamp = 1.0;
                if (lf.airStartVisU >= 0) {
                    const travelU = Math.abs(curVisU - lf.airStartVisU);
                    driftDamp = 1.0 - 0.82 * smoothstep(lf.maxAirUSpan * 0.55, lf.maxAirUSpan, travelU);
                }

                const swayLat = swingCos * (isPetal ? 0.175 : 0.155) * (0.84 + 0.25 * windNorm) * flare;
                const swayDepth = swingSin * (isPetal ? 0.070 : 0.058) * flare;
                lf.wx += (lf.vx * driftDamp * (0.48 + 0.52 * flare) + swayLat) * p.dt;
                lf.wz = Math.max(0.78, lf.wz + (lf.vz * (0.45 + 0.55 * flare) + swayDepth) * p.dt);

                const spinDamp = Math.exp(-p.dt * (1 - flare) * 2.2);
                lf.spinSpeed *= spinDamp;
                lf.angle += (lf.spinSpeed + swingSin * (isPetal ? 0.88 : 0.70) * flare) * p.dt;

                const waterProj = projectWorld3D(lf.wx, 0, lf.wz, p.aspect);
                lf.nx = waterProj.u;
                lf.ny = waterProj.v;

                const wave = evalWaterSurfaceAtLeaf(
                    lf.nx, lf.ny, lf.angle, safeAspect, p.breezePhase, p.windStrength,
                    p.windDirX, p.windDirY, p.seed, p.dropsData, p.dropsActive
                );
                const preAlign = (1 - flare) * (1 - Math.exp(-p.dt * 6.5));
                lf.tiltX += (wave.tiltX - lf.tiltX) * preAlign;
                lf.tiltZ += (wave.tiltZ - lf.tiltZ) * preAlign;
                lf.heave += (wave.heave - lf.heave) * preAlign;

                const airProj = projectWorld3D(lf.wx, lf.wy, lf.wz, p.aspect);
                const reflProj = projectWorld3D(lf.wx, -lf.wy, lf.wz, p.aspect);
                if (
                    lf.wz > 7.8 ||
                    (airProj.u < -0.36 && reflProj.u < -0.36 && lf.vx <= 0) ||
                    (airProj.u > 1.36 && reflProj.u > 1.36 && lf.vx >= 0) ||
                    (airProj.v > 1.18 && reflProj.v > 1.18)
                ) {
                    lf.active = false;
                    continue;
                }

                if (lf.wy <= 0) {
                    lf.wy = 0;
                    lf.touchedDown = true;
                    lf.floatAge = 0;
                    if (lf.nx < -0.06 || lf.nx > 1.06 || lf.ny < 0.02 || lf.ny > 1.06) {
                        lf.active = false;
                        continue;
                    }
                    lf.landingAge = 0.015;
                    lf.nvx = targetWaterVx * 1.12;
                    lf.nvy = targetWaterVy * 1.12;
                    lf.spinSpeed *= 0.20;
                    uOut = lf.nx;
                    airVOut = lf.ny;
                    airScaleOut = lf.scale * waterSurfacePersp(lf.ny);
                    reflVOut = lf.ny;
                    reflScaleOut = airScaleOut;
                } else {
                    uOut = airProj.u;
                    airVOut = airProj.v;
                    airScaleOut = lf.scale * airProj.persp;
                    reflVOut = reflProj.v;
                    reflScaleOut = lf.scale * reflProj.persp;
                }
                needsHighFps = true;
            } else {
                lf.landingAge = Math.min(10, lf.landingAge + p.dt);
                lf.floatAge += p.dt;

                const wave = evalWaterSurfaceAtLeaf(
                    lf.nx, lf.ny, lf.angle, safeAspect, p.breezePhase, p.windStrength,
                    p.windDirX, p.windDirY, p.seed, p.dropsData, p.dropsActive
                );
                const tiltSmooth = 1 - Math.exp(-p.dt * 7.5);
                lf.tiltX += (wave.tiltX - lf.tiltX) * tiltSmooth;
                lf.tiltZ += (wave.tiltZ - lf.tiltZ) * tiltSmooth;
                lf.heave += (wave.heave - lf.heave) * (1 - Math.exp(-p.dt * 6.0));

                lf.nvx += wave.pushAx * p.dt;
                lf.nvy += wave.pushAy * p.dt;
                const waterDrag = 1 - Math.exp(-p.dt * 1.05);
                lf.nvx += (targetWaterVx - lf.nvx) * waterDrag;
                lf.nvy += (targetWaterVy - lf.nvy) * waterDrag;

                const curSpeed = Math.hypot(lf.nvx * safeAspect, lf.nvy);
                if (curSpeed > 0.16) {
                    const cap = 0.16 / curSpeed;
                    lf.nvx *= cap;
                    lf.nvy *= cap;
                }

                lf.spinSpeed = clamp(lf.spinSpeed + wave.torque * p.dt, -2.2, 2.2) * Math.exp(-p.dt * 1.65);
                const gentleYaw = Math.sin(p.nowMs * 0.00055 + i * 2.1) * 0.04;
                lf.nx += lf.nvx * p.dt;
                lf.ny += lf.nvy * p.dt;
                lf.angle += (lf.spinSpeed + gentleYaw) * p.dt;

                if (lf.landingAge < 1.72 || curSpeed > 0.025) {
                    needsHighFps = true;
                }

                if (
                    lf.floatAge >= lf.floatLife ||
                    lf.nx < -0.10 || lf.nx > 1.10 ||
                    lf.ny < -0.06 || lf.ny > 1.08
                ) {
                    lf.active = false;
                    continue;
                }

                uOut = lf.nx;
                airVOut = lf.ny;
                airScaleOut = lf.scale * waterSurfacePersp(lf.ny);
                reflVOut = lf.ny;
                reflScaleOut = airScaleOut;
            }

            const vanishAlpha = lf.touchedDown
                ? (1 - smoothstep(lf.floatLife - 3.6, lf.floatLife, lf.floatAge))
                : 1;
            const alpha = clamp(vanishAlpha * lf.fadeAlpha, 0, 1);
            if (alpha <= 0.005) continue;

            // 紧凑写入 0..packedCount-1，配合哨兵值 -1.0 让着色器提前 break
            const off = packedCount * 4;
            this.dataA[off] = uOut;
            this.dataA[off + 1] = airVOut;
            this.dataA[off + 2] = lf.wy;
            this.dataA[off + 3] = lf.angle;

            this.dataB[off] = airScaleOut;
            this.dataB[off + 1] = lf.kind + clamp(lf.tone, 0, 1) * 0.90;
            this.dataB[off + 2] = Math.cos(lf.tumblePhase);
            this.dataB[off + 3] = alpha;

            this.dataC[off] = lf.tiltX;
            this.dataC[off + 1] = lf.tiltZ;
            this.dataC[off + 2] = lf.heave;
            this.dataC[off + 3] = reflVOut;

            this.dataD[off] = reflScaleOut;
            this.dataD[off + 1] = lf.wither;
            this.dataD[off + 2] = lf.landingAge;
            this.dataD[off + 3] = 0;

            const isPetal = lf.kind === SURFACE_KIND_SAKURA;
            const baseUnit = isPetal ? 0.0125 : 0.0205;

            if (lf.wy <= 0.001 || airVOut >= -0.06) {
                const sz = baseUnit * airScaleOut;
                const rx = (sz * 2.5) / safeAspect + 0.01;
                const ry = sz * 2.5 + 0.02;
                if (uOut - rx < fgMinU) fgMinU = uOut - rx;
                if (airVOut - ry < fgMinV) fgMinV = airVOut - ry;
                if (uOut + rx > fgMaxU) fgMaxU = uOut + rx;
                if (airVOut + ry > fgMaxV) fgMaxV = airVOut + ry;
            }
            if (lf.wy > 0.001 && reflVOut >= -0.06 && reflVOut <= 1.08) {
                const sz = baseUnit * reflScaleOut;
                // 预留水波法线折射偏移余量，绝不裁切倒影边缘
                const rx = (sz * 1.65) / safeAspect + 0.032;
                const ry = sz * 1.65 + 0.045;
                if (uOut - rx < rfMinU) rfMinU = uOut - rx;
                if (reflVOut - ry < rfMinV) rfMinV = reflVOut - ry;
                if (uOut + rx > rfMaxU) rfMaxU = uOut + rx;
                if (reflVOut + ry > rfMaxV) rfMaxV = reflVOut + ry;
            }
            if (lf.wy <= 0.001 && lf.landingAge > 0.001 && lf.landingAge < 1.70) {
                const depthScale = 0.58 + 0.60 * clamp(airVOut, 0, 1);
                const squash = 0.38 + 0.27 * clamp(airVOut, 0, 1);
                const rx = (0.22 * depthScale) / safeAspect;
                const ry = 0.22 * depthScale * squash;
                if (uOut - rx < rpMinU) rpMinU = uOut - rx;
                if (airVOut - ry < rpMinV) rpMinV = airVOut - ry;
                if (uOut + rx > rpMaxU) rpMaxU = uOut + rx;
                if (airVOut + ry > rpMaxV) rpMaxV = airVOut + ry;
            }

            packedCount++;
        }

        if (packedCount < MAX_SURFACE_LEAVES) {
            this.dataB[packedCount * 4 + 3] = -1;
        }
        this.fgBounds[0] = fgMinU; this.fgBounds[1] = fgMinV; this.fgBounds[2] = fgMaxU; this.fgBounds[3] = fgMaxV;
        this.reflBounds[0] = rfMinU; this.reflBounds[1] = rfMinV; this.reflBounds[2] = rfMaxU; this.reflBounds[3] = rfMaxV;
        this.rippleBounds[0] = rpMinU; this.rippleBounds[1] = rpMinV; this.rippleBounds[2] = rpMaxU; this.rippleBounds[3] = rpMaxV;

        this.activeCount = packedCount;
        return { active: packedCount > 0, needsHighFps };
    }

    private allocSlot(evictOldest = false): SurfaceLeafSlot | null {
        for (let i = 0; i < MAX_SURFACE_LEAVES; i++) {
            if (!this.slots[i].active) return this.slots[i];
        }
        if (!evictOldest) return null;
        let oldest: SurfaceLeafSlot | null = null;
        for (let i = 0; i < MAX_SURFACE_LEAVES; i++) {
            const s = this.slots[i];
            if (!oldest || (s.touchedDown && !oldest.touchedDown) || s.floatAge > oldest.floatAge) {
                oldest = s;
            }
        }
        return oldest;
    }

    /**
     * 严禁画内凭空浮现（实体与水影均如此）：
     * - 路径 A（侧边画外入画）：`u < -0.048` 或 `u > 1.048`，实体与水影一同自然越过侧缘吹入；
     * - 路径 B（近中景顶/底双画外入画）：`v_air < -0.12 && v_refl > 1.12`，实体自顶缘滑下、水影自底缘升起，于湖心汇合触水。
     */
    private spawnFromOutsideViewport(
        kind: SurfaceLeafKind,
        wither: number,
        windStrength: number,
        windDirX: number,
        aspect: number,
        isTest: boolean,
        staggerIdx: number
    ): void {
        const slot = this.allocSlot(isTest);
        if (!slot) return;

        const isPetal = kind === SURFACE_KIND_SAKURA;
        const windNorm = clamp((windStrength - 0.30) / 1.70, 0, 1);
        const blowRight = windDirX >= -0.08;
        const useSidePath = staggerIdx >= 0 ? (staggerIdx % 3 !== 2) : (Math.random() < 0.68);
        const stagger = staggerIdx >= 0 ? staggerIdx : 0;

        let z0: number;
        let u0: number;
        let y0: number;
        if (useSidePath) {
            z0 = 1.48 + Math.random() * 1.35;
            const yCeiling = H_CAM + SLOPE_TOP * z0;
            const edgeOffset = 0.036 + stagger * 0.018;
            u0 = blowRight ? -edgeOffset : (1 + edgeOffset);
            // 侧缘入画高度更贴近湖面，配合限幅水平风漂，确保 90%+ 叶片自然落于镜湖之中
            y0 = 0.18 + Math.random() * Math.max(0.14, Math.min(0.44, yCeiling) - 0.18);
        } else {
            z0 = 1.46 + Math.random() * 0.46;
            const yCeiling = H_CAM + SLOPE_TOP * z0;
            const yReflBottom = Math.max(0, 0.82 * z0 - H_CAM);
            u0 = blowRight ? (0.14 + Math.random() * 0.56) : (0.30 + Math.random() * 0.56);
            y0 = Math.max(yCeiling, yReflBottom) + (0.06 + stagger * 0.02 + Math.random() * 0.05) * z0;
        }

        const x0 = (u0 - 0.5) * CAM_X_SCALE * aspect * z0;
        const airDrift = (0.048 + windNorm * 0.072) * (isPetal ? 1.02 : 0.92) * (0.85 + Math.random() * 0.30);

        slot.active = true;
        slot.kind = kind;
        slot.isTest = isTest;
        slot.wx = x0;
        slot.wy = y0;
        slot.wz = z0;
        slot.vx = (blowRight ? 1 : -1) * Math.max(0.038, Math.abs(windDirX) * airDrift + 0.022);
        slot.vyFall = (isPetal ? 0.056 : 0.072) + Math.random() * 0.018;
        slot.vz = (Math.random() - 0.52) * 0.060;
        slot.nx = u0;
        slot.ny = projectWorld3D(x0, 0, z0, aspect).v;
        slot.nvx = 0;
        slot.nvy = 0;
        slot.angle = Math.random() * Math.PI * 2;
        slot.spinSpeed = (Math.random() - 0.5) * (isPetal ? 0.28 : 0.18);
        slot.flutterPhase = useSidePath
            ? (blowRight ? 0 : Math.PI) + (Math.random() - 0.5) * 0.85
            : Math.random() * Math.PI * 2;
        slot.flutterFreq = (isPetal ? 1.15 : 0.98) + Math.random() * 0.35;
        slot.tumblePhase = Math.random() * Math.PI * 2;
        slot.tumbleFreq = (isPetal ? 0.86 : 0.72) + Math.random() * 0.34;
        slot.scale = (isPetal ? 0.86 : 0.92) + Math.random() * 0.28;
        slot.tone = 0.22 + Math.random() * 0.72;
        slot.wither = wither;
        slot.landingAge = 10;
        slot.floatAge = 0;
        slot.floatLife = (isPetal ? 20 : 26) + Math.random() * 10;
        slot.tiltX = 0;
        slot.tiltZ = 0;
        slot.heave = 0;
        slot.touchedDown = false;
        slot.fadeOut = false;
        slot.fadeAlpha = 1;
        slot.airStartVisU = -1;
        slot.maxAirUSpan = 0.24 + Math.random() * 0.28;
    }
}
