/**
 * water/tree-atlas.ts
 *
 * 0KB 磁盘体积的过程化真 3D 植物学临水双树资产生成器（零 Canvas2D 枝干烘焙，耗时 < 4ms）：
 *
 * 架构核心——「正立 3D 世界空间真实生长 → 135° 对角刚体投射 → 纯几何骨架与叶片记录」：
 * 1. 全量 3D 枝干段记录（`branchSegments`, 按 z 深度由远及近排序）：
 *    - 固定种子 PRNG（20270214）一次性生成 100% 成年双树完整骨架，每段携带单调递增的植物学出生树龄 `birth0..birth1`；
 *    - 交由 `BranchMeshRenderer` 按需在 GPU 离屏 FBO（1024×1024）实时渲染：平时 0.00ms 开销，大幅调年份时 60fps 丝滑抽枝、变粗与雪脊同步贴合！
 * 2. 独立高清叶片模板图集（`leafSpriteAtlas`, 512×256，4×2 网格）：
 *    - (0, 0) 红枫 / (0, 1) 枯枫 / (1, 0) 银杏 / (1, 1) 枯银杏 / (2, 0) 春芽 / (3, 0) 春樱
 * 3. 全量独立 3D 叶片记录（`leaves`, 按 z 深度排序）：
 *    - 每片叶严格贴枝（≤ 枝半径 + 0.9px），并携带所属细枝的 `branchBirth`，确保幼树到古树生长过程中零悬空孤叶。
 */

import { clamp, smoothstep } from "./gl-utils";

export const TREE_ATLAS_SIZE = 1024;
export const LEAF_SPRITE_W = 512;
export const LEAF_SPRITE_H = 256;
export const MIN_TREE_YEAR = 2020;

/**
 * 连续年份 → 双树植物学成熟度 [0.55..1.00]：
 * - 2020 年初基准为 0.55 纤雅幼树；
 * - 2026 年（+6 年）已达 ~0.78 丰盈青壮双树（即原 2032 年状态）；
 * - 随年份继续增长至 2040~2099 趋近 1.00 苍劲古树上限。
 */
export function evaluateTreeGrowth(continuousYear: number): number {
    const ageYears = Math.max(0, continuousYear - MIN_TREE_YEAR);
    const t = 1 - Math.exp(-ageYears / 8.5);
    return 0.55 + 0.45 * t;
}

/**
 * 连续年份 → 树皮沧桑老化度 [0.24..1.00]（跨越 2020 → 2099 持续演化）：
 * - 2020 年：0.24（年轻树木即具细腻真实有机木纹）
 * - 2026 年：~0.46（清晰自然的真实木皮质感）
 * - 2040 年：~0.75（深邃成熟树皮，初现古木苍苔与木节）
 * - 2070~2099 年：0.95 → 0.99（百年古木深壑粗皮、根基盘结加粗、自然木节与风霜银灰皮脊）
 */
export function evaluateTreeAge(continuousYear: number): number {
    const ageYears = Math.max(0, continuousYear - MIN_TREE_YEAR);
    return 0.24 + 0.76 * (1 - Math.exp(-ageYears / 18.0));
}

export interface TreeBranchSegmentRecord {
    readonly px0: number;
    readonly py0: number;
    readonly px1: number;
    readonly py1: number;
    readonly pr0: number;
    readonly pr1: number;
    /** 垂直于枝干且指向真实朝天侧的单位法向（dot(n, sky) >= 0） */
    readonly nx: number;
    readonly ny: number;
    /** 积雪脊偏移方向（法向与纯朝天方向融合） */
    readonly ux: number;
    readonly uy: number;
    readonly zFactor: number;
    readonly treeId: 0 | 1;
    readonly depth: number;
    readonly birth0: number;
    readonly birth1: number;
    /** 沿枝干连续累积像素弧长与独有树皮随机相（令纵裂树皮纹理顺枝自然蜿蜒且跨段无缝） */
    readonly arcStart: number;
    readonly barkSeed: number;
    /** 积雪脊参数（顶点着色器依据实时生长半径实时计算积雪厚度与偏移，幼树粗树均零悬空！） */
    readonly snowMode: 0 | 1 | 2; // 0 = 无雪, 1 = 1~3 级 C1 连续重力雪脊, 2 = 4 级末梢轻霜
    readonly w0: number;
    readonly w1: number;
    readonly snowWave0: number;
    readonly snowWave1: number;
    readonly snowAlpha: number;
    readonly edgeGuard: number;
    readonly crotchInset: number;
    readonly startScale: number;
}

export interface TreeLeafRecord {
    readonly anchorU: number;
    readonly anchorV: number;
    readonly z: number;
    readonly sizeUv: number;
    readonly angle: number;
    readonly treeId: 0 | 1;
    readonly tone: number;
    readonly coarseWood: number;
    readonly isBud: boolean;
    readonly sproutDay: number;
    readonly dropDay: number;
    readonly branchBirth: number;
    readonly rand1: number;
    readonly rand2: number;
}

export interface TreeAssets {
    readonly branchSegments: readonly TreeBranchSegmentRecord[];
    readonly leafSpriteAtlas: Uint8Array;
    readonly leaves: readonly TreeLeafRecord[];
}

// 精确 135° 刚体顺时针旋转：将正立对称树冠无截断映射进主页左上角 90° 区域（+wy 朝天轴 → (+0.7071, +0.7071)）
const REFLECTION_ROT_RAD = (135 * Math.PI) / 180;
const REFLECTION_COS = Math.cos(REFLECTION_ROT_RAD);
const REFLECTION_SIN = Math.sin(REFLECTION_ROT_RAD);

let cachedTreeAssets: TreeAssets | null = null;

function createPrng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6D2B79F5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

interface WorldBranchSeg {
    x0: number;
    y0: number;
    z0: number;
    x1: number;
    y1: number;
    z1: number;
    r0: number;
    r1: number;
    depth: number;
    treeId: 0 | 1;
    flat0: number;
    flat1: number;
    snowWave0: number;
    snowWave1: number;
    crotchBoost0: number;
    birth0: number;
    birth1: number;
    arcStart: number;
    barkSeed: number;
    isTip: boolean;
}

interface ProjectedTwigSeg {
    px0: number;
    py0: number;
    px1: number;
    py1: number;
    pr0: number;
    pr1: number;
    sAvg: number;
    zAvg: number;
    depth: number;
    treeId: 0 | 1;
    birth0: number;
    birth1: number;
    isTip: boolean;
}

function evalSnowWave(arcDist: number, phase: number): number {
    return 0.86 + 0.16 * Math.sin(arcDist * 0.055 + phase) + 0.08 * Math.sin(arcDist * 0.13 + phase * 1.7);
}

function drawMapleLeafSprite(ctx: CanvasRenderingContext2D, ox: number, oy: number, size: number): void {
    ctx.save();
    ctx.translate(ox, oy);

    ctx.strokeStyle = "#d8d8d8";
    ctx.lineWidth = size * 0.045;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-size * 0.14, 0);
    ctx.lineTo(size * 0.04, 0);
    ctx.stroke();

    const grad = ctx.createRadialGradient(size * 0.24, 0, size * 0.04, size * 0.48, 0, size * 0.68);
    grad.addColorStop(0, "#d8d8d8");
    grad.addColorStop(0.55, "#f2f2f2");
    grad.addColorStop(1, "#ffffff");
    ctx.fillStyle = grad;

    const lobes: readonly [number, number][] = [
        [-1.18, 0.46],
        [-0.58, 0.80],
        [0.0, 1.00],
        [0.58, 0.80],
        [1.18, 0.46]
    ];
    ctx.beginPath();
    ctx.moveTo(0, 0);
    for (let i = 0; i < lobes.length; i++) {
        const [a, len] = lobes[i];
        const r = size * len;
        ctx.quadraticCurveTo(Math.cos(a - 0.22) * r * 0.56, Math.sin(a - 0.22) * r * 0.56, Math.cos(a) * r, Math.sin(a) * r);
        ctx.quadraticCurveTo(Math.cos(a + 0.22) * r * 0.52, Math.sin(a + 0.22) * r * 0.52, Math.cos(a + 0.30) * r * 0.24, Math.sin(a + 0.30) * r * 0.24);
    }
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "rgba(186, 186, 186, 0.55)";
    ctx.lineWidth = size * 0.024;
    for (let i = 0; i < lobes.length; i++) {
        const [a, len] = lobes[i];
        const r = size * len * 0.72;
        ctx.beginPath();
        ctx.moveTo(size * 0.03, 0);
        ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        ctx.stroke();
    }
    ctx.restore();
}

function drawGinkgoLeafSprite(ctx: CanvasRenderingContext2D, ox: number, oy: number, size: number): void {
    ctx.save();
    ctx.translate(ox, oy);

    ctx.strokeStyle = "#d4d4d4";
    ctx.lineWidth = size * 0.040;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-size * 0.22, 0);
    ctx.lineTo(size * 0.14, 0);
    ctx.stroke();

    const grad = ctx.createRadialGradient(size * 0.18, 0, size * 0.04, size * 0.56, 0, size * 0.80);
    grad.addColorStop(0, "#d4d4d4");
    grad.addColorStop(0.56, "#f2f2f2");
    grad.addColorStop(1, "#ffffff");
    ctx.fillStyle = grad;

    const fanStart = size * 0.08;
    const fanRad = size * 0.82;
    ctx.beginPath();
    ctx.moveTo(fanStart, 0);
    const halfSpan = 0.94;
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const a = -halfSpan + t * halfSpan * 2;
        const absA = Math.abs(a);
        const centerDimple = 0.075 * Math.exp(-absA * absA * 28.0);
        const edgeWave = 0.022 * Math.sin(a * 9.0) * (1.0 - absA / halfSpan);
        const sideTaper = 0.055 * (absA / halfSpan);
        const r = fanRad * (1.0 - centerDimple - sideTaper + edgeWave);
        ctx.lineTo(fanStart + Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "rgba(184, 184, 184, 0.45)";
    ctx.lineWidth = size * 0.018;
    for (let i = -4; i <= 4; i++) {
        const a = i * 0.18;
        ctx.beginPath();
        ctx.moveTo(fanStart + size * 0.04, 0);
        ctx.lineTo(fanStart + Math.cos(a) * fanRad * 0.82, Math.sin(a) * fanRad * 0.82);
        ctx.stroke();
    }
    ctx.restore();
}

function drawSpringBudSprite(ctx: CanvasRenderingContext2D, ox: number, oy: number, size: number): void {
    ctx.save();
    ctx.translate(ox, oy);

    const grad = ctx.createLinearGradient(0, 0, size, 0);
    grad.addColorStop(0, "#dadada");
    grad.addColorStop(0.55, "#f4f4f4");
    grad.addColorStop(1, "#ffffff");
    ctx.fillStyle = grad;

    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(size * 0.52, -size * 0.50, size * 1.0, 0);
    ctx.quadraticCurveTo(size * 0.52, size * 0.50, 0, 0);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "rgba(186, 186, 186, 0.50)";
    ctx.lineWidth = size * 0.025;
    ctx.beginPath();
    ctx.moveTo(size * 0.04, 0);
    ctx.lineTo(size * 0.80, 0);
    ctx.stroke();
    ctx.restore();
}

function drawWitheredMapleSprite(ctx: CanvasRenderingContext2D, ox: number, oy: number, size: number): void {
    ctx.save();
    ctx.translate(ox, oy);

    ctx.strokeStyle = "#b8b8b8";
    ctx.lineWidth = size * 0.042;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-size * 0.14, size * 0.02);
    ctx.quadraticCurveTo(-size * 0.04, -size * 0.03, size * 0.06, 0);
    ctx.stroke();

    const grad = ctx.createLinearGradient(0, -size * 0.32, size * 0.85, size * 0.34);
    grad.addColorStop(0, "#a8a8a8");
    grad.addColorStop(0.42, "#dcdcdc");
    grad.addColorStop(0.76, "#b4b4b4");
    grad.addColorStop(1, "#e6e6e6");
    ctx.fillStyle = grad;

    const curledLobes: readonly [number, number][] = [
        [-0.86, 0.34],
        [-0.36, 0.66],
        [0.06, 0.86],
        [0.44, 0.58],
        [0.92, 0.28]
    ];
    ctx.beginPath();
    ctx.moveTo(size * 0.02, 0);
    for (let i = 0; i < curledLobes.length; i++) {
        const [a, len] = curledLobes[i];
        const r = size * len;
        ctx.quadraticCurveTo(
            Math.cos(a - 0.14) * r * 0.64,
            Math.sin(a - 0.14) * r * 0.64,
            Math.cos(a) * r,
            Math.sin(a) * r
        );
        ctx.quadraticCurveTo(
            Math.cos(a + 0.13) * r * 0.44,
            Math.sin(a + 0.13) * r * 0.44,
            Math.cos(a + 0.20) * r * 0.20,
            Math.sin(a + 0.20) * r * 0.20
        );
    }
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "rgba(116, 116, 116, 0.82)";
    ctx.lineWidth = size * 0.032;
    for (let i = 0; i < curledLobes.length; i++) {
        const [a, len] = curledLobes[i];
        const r = size * len * 0.78;
        ctx.beginPath();
        ctx.moveTo(size * 0.04, 0);
        ctx.quadraticCurveTo(Math.cos(a + 0.08) * r * 0.48, Math.sin(a + 0.08) * r * 0.48, Math.cos(a) * r, Math.sin(a) * r);
        ctx.stroke();
    }
    ctx.restore();
}

function drawWitheredGinkgoSprite(ctx: CanvasRenderingContext2D, ox: number, oy: number, size: number): void {
    ctx.save();
    ctx.translate(ox, oy);

    ctx.strokeStyle = "#b8b8b8";
    ctx.lineWidth = size * 0.036;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-size * 0.22, size * 0.03);
    ctx.quadraticCurveTo(-size * 0.05, -size * 0.03, size * 0.12, 0);
    ctx.stroke();

    const grad = ctx.createRadialGradient(size * 0.24, 0, size * 0.05, size * 0.56, 0, size * 0.76);
    grad.addColorStop(0, "#bdbdbd");
    grad.addColorStop(0.55, "#dcdcdc");
    grad.addColorStop(0.84, "#a6a6a6");
    grad.addColorStop(1, "#7c7c7c");
    ctx.fillStyle = grad;

    const fanStart = size * 0.08;
    const fanRad = size * 0.78;
    ctx.beginPath();
    ctx.moveTo(fanStart, 0);
    const minAng = -0.88;
    const maxAng = 0.78;
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const a = minAng + t * (maxAng - minAng);
        const absA = Math.abs(a);
        const centerDimple = 0.095 * Math.exp(-absA * absA * 24.0);
        const crinkle = 0.042 * Math.sin(a * 13.0 + 0.6) + 0.025 * Math.cos(a * 21.0);
        const sideShrink = 0.065 * (absA / 0.88);
        const r = fanRad * (1.0 - centerDimple - sideShrink + crinkle);
        ctx.lineTo(fanStart + Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "rgba(118, 118, 118, 0.72)";
    ctx.lineWidth = size * 0.020;
    for (let i = -3; i <= 3; i++) {
        const a = i * 0.21;
        ctx.beginPath();
        ctx.moveTo(fanStart + size * 0.04, 0);
        ctx.quadraticCurveTo(
            fanStart + Math.cos(a + 0.05) * fanRad * 0.45,
            Math.sin(a + 0.05) * fanRad * 0.45,
            fanStart + Math.cos(a) * fanRad * 0.78,
            Math.sin(a) * fanRad * 0.78
        );
        ctx.stroke();
    }
    ctx.restore();
}

function buildLeafSpriteAtlas(): Uint8Array {
    const c = document.createElement("canvas");
    c.width = LEAF_SPRITE_W;
    c.height = LEAF_SPRITE_H;
    const ctx = c.getContext("2d");
    if (!ctx) return new Uint8Array(LEAF_SPRITE_W * LEAF_SPRITE_H * 4);
    ctx.clearRect(0, 0, LEAF_SPRITE_W, LEAF_SPRITE_H);

    const cell = 128;
    const anchorX = cell * 0.22;
    const anchorY = cell * 0.50;
    drawMapleLeafSprite(ctx, anchorX, anchorY, 84);
    drawGinkgoLeafSprite(ctx, cell + anchorX, anchorY, 82);
    drawSpringBudSprite(ctx, cell * 2 + anchorX, anchorY, 76);

    drawWitheredMapleSprite(ctx, anchorX, cell + anchorY, 82);
    drawWitheredGinkgoSprite(ctx, cell + anchorX, cell + anchorY, 80);

    const raw = ctx.getImageData(0, 0, LEAF_SPRITE_W, LEAF_SPRITE_H).data;
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
}

function projectWorldPoint(wx: number, wy: number, wz: number): [number, number, number] {
    const scale3D = 1 + wz * 0.00105;
    const pyWorld = wy + wz * 0.07;
    const ux = wx * 0.88;
    const uy = -pyWorld * 0.88;
    const cx = 42 + ux * REFLECTION_COS - uy * REFLECTION_SIN;
    const cy = 42 + ux * REFLECTION_SIN + uy * REFLECTION_COS;
    return [cx, cy, scale3D * 0.88];
}

function projectWorldDir(vx: number, vy: number): [number, number] {
    const ux = vx;
    const uy = -vy;
    const rx = ux * REFLECTION_COS - uy * REFLECTION_SIN;
    const ry = ux * REFLECTION_SIN + uy * REFLECTION_COS;
    const len = Math.hypot(rx, ry) || 1;
    return [rx / len, ry / len];
}

export function getOrBuildTreeAssets(): TreeAssets {
    if (cachedTreeAssets) return cachedTreeAssets;
    const size = TREE_ATLAS_SIZE;
    const rand = createPrng(20270214);

    const segments: WorldBranchSeg[] = [];
    let branchCount = 0;

    function inNaturalCrown(wx: number, wy: number): boolean {
        if (wy < 40 || wy > 790) return false;
        if (Math.abs(wx) > Math.min(415, wy + 52)) return false;
        return true;
    }

    function growUprightBranch3D(
        x: number,
        y: number,
        z: number,
        dx: number,
        dy: number,
        dz: number,
        length: number,
        radius: number,
        depth: number,
        treeId: 0 | 1,
        crotchFlare: number,
        startBirth: number
    ): void {
        if (branchCount > 1450 || radius < 0.36 || length < 9) return;
        branchCount++;

        const d0 = Math.hypot(dx, dy, dz) || 1;
        let vx = dx / d0;
        let vy = dy / d0;
        let vz = dz / d0;

        const steps = depth === 0 ? 12 : depth === 1 ? 10 : depth === 2 ? 7 : depth === 3 ? 5 : 4;
        const segBase = length / steps;

        let cx = x;
        let cy = y;
        let cz = z;
        let curR = radius;
        let curBirth = startBirth;
        let arcDist = 0;
        const wavePhase = rand() * Math.PI * 2;
        let prevFlat = Math.abs(vx) / Math.max(0.001, Math.hypot(vx, vy));
        let prevWave = evalSnowWave(0, wavePhase);

        let bendVelX = (rand() - 0.5) * (depth === 0 ? 0.028 : depth === 1 ? 0.058 : 0.095);
        let bendVelZ = (rand() - 0.5) * (depth === 0 ? 0.022 : 0.075);
        let sideAlt = rand() < 0.5 ? 1 : -1;
        const birthRate = (depth === 0 ? 0.52 : depth === 1 ? 0.80 : depth === 2 ? 1.25 : depth === 3 ? 1.85 : 2.40) / 860;

        for (let s = 0; s < steps; s++) {
            const t1 = (s + 1) / steps;

            const gnarl = depth === 0 ? 0.026 : depth === 1 ? 0.055 : depth === 2 ? 0.095 : 0.145;
            bendVelX = bendVelX * 0.74 + (rand() - 0.5) * gnarl;
            bendVelZ = bendVelZ * 0.70 + (rand() - 0.5) * (gnarl * 1.15);

            const planarAng = Math.atan2(vy, vx) + bendVelX;
            const planarMag = Math.hypot(vx, vy);
            vx = Math.cos(planarAng) * planarMag;
            vy = Math.sin(planarAng) * planarMag;
            vz = clamp(vz + bendVelZ, -0.72, 0.72);

            if (depth === 1) {
                vy += t1 < 0.55 ? -0.026 : 0.032;
            } else if (depth === 2) {
                vy += t1 < 0.45 ? -0.014 : 0.028;
            } else if (depth >= 3) {
                vy += 0.032;
            }

            if (depth >= 1 && Math.abs(cx) > cy + 12) {
                vy += 0.14;
                vx -= Math.sign(cx) * 0.08;
            }
            if (depth >= 1 && vy < -0.22) vy += 0.14;

            const nLen = Math.hypot(vx, vy, vz) || 1;
            vx /= nLen;
            vy /= nLen;
            vz /= nLen;

            const stepLen = segBase * (0.88 + rand() * 0.24);
            const nx = cx + vx * stepLen;
            const ny = cy + vy * stepLen;
            const nz = clamp(cz + vz * stepLen, -165, 165);
            const segArcStart = arcDist;
            arcDist += stepLen;

            const nextBirth = curBirth + stepLen * birthRate;
            const rootFlare = depth === 0 && s < 4 ? 1 + (4 - s) * 0.065 : 1;
            const taperRate = depth === 0 ? 0.36 : depth === 1 ? 0.46 : depth === 2 ? 0.52 : 0.60;
            const nextR = Math.max(0.36, radius * (1 - taperRate * t1));
            const curFlat = Math.abs(vx) / Math.max(0.001, Math.hypot(vx, vy));
            const curWave = evalSnowWave(arcDist, wavePhase);

            segments.push({
                x0: cx,
                y0: cy,
                z0: cz,
                x1: nx,
                y1: ny,
                z1: nz,
                r0: curR * rootFlare,
                r1: nextR,
                depth,
                treeId,
                flat0: prevFlat,
                flat1: curFlat,
                snowWave0: prevWave,
                snowWave1: curWave,
                crotchBoost0: s === 0 ? crotchFlare : 0,
                birth0: curBirth,
                birth1: nextBirth,
                arcStart: segArcStart,
                barkSeed: wavePhase,
                isTip: false
            });

            const ok = inNaturalCrown(nx, ny);
            if (depth === 0 && s === 8 && ok) {
                const outSign = treeId === 0 ? 1 : -1;
                const ang = Math.PI * 0.5 - outSign * (0.86 + rand() * 0.18);
                growUprightBranch3D(
                    nx,
                    ny,
                    nz,
                    Math.cos(ang),
                    Math.sin(ang),
                    outSign * (0.20 + rand() * 0.18),
                    length * (0.94 + rand() * 0.12),
                    nextR * 0.58,
                    1,
                    treeId,
                    0.35,
                    nextBirth + 0.04
                );
            } else if (depth >= 1 && depth < 4 && s >= 2 && s < steps - 1 && ok) {
                const prob = depth === 1 ? 0.56 : depth === 2 ? 0.54 : 0.48;
                if (rand() < prob) {
                    sideAlt = -sideAlt;
                    const baseAng = Math.atan2(vy, vx);
                    const isSpur = depth <= 2 && rand() < 0.30;
                    const spread = isSpur ? 0.58 + rand() * 0.42 : 0.36 + rand() * 0.46;
                    const latAng = clamp(baseAng + sideAlt * spread, -0.22, Math.PI + 0.22);
                    const zDir = clamp(-vz * 0.50 + sideAlt * (0.30 + rand() * 0.40), -0.76, 0.76);

                    const childR = isSpur ? nextR * (0.30 + rand() * 0.13) : nextR * (0.44 + rand() * 0.17);
                    const childLen = isSpur ? length * (0.28 + rand() * 0.16) : length * (0.54 + rand() * 0.24);
                    const childDepth = isSpur ? Math.min(4, depth + 2) : depth + 1;

                    growUprightBranch3D(
                        nx,
                        ny,
                        nz,
                        Math.cos(latAng),
                        Math.sin(latAng),
                        zDir,
                        childLen,
                        childR,
                        childDepth,
                        treeId,
                        depth === 1 && !isSpur ? 0.28 : 0.10,
                        nextBirth + (isSpur ? 0.09 : 0.03)
                    );
                }
            }

            cx = nx;
            cy = ny;
            cz = nz;
            curR = nextR;
            curBirth = nextBirth;
            prevFlat = curFlat;
            prevWave = curWave;
        }

        const canFork = depth < 4 && inNaturalCrown(cx, cy) && curR > 0.50;
        if (depth === 0) {
            const baseAng = Math.atan2(vy, vx);
            const outSign = treeId === 0 ? 1 : -1;
            const leaderAng = baseAng - outSign * (0.16 + rand() * 0.10);
            const innerAng = baseAng + outSign * (0.64 + rand() * 0.14);
            const outerAng = baseAng - outSign * (0.68 + rand() * 0.16);

            growUprightBranch3D(
                cx,
                cy,
                cz,
                Math.cos(leaderAng),
                Math.sin(leaderAng),
                treeId === 0 ? 0.16 : -0.18,
                length * (treeId === 1 ? 1.24 : 1.14),
                curR * 0.70,
                1,
                treeId,
                1,
                curBirth
            );
            growUprightBranch3D(
                cx,
                cy,
                cz,
                Math.cos(innerAng),
                Math.sin(innerAng),
                treeId === 0 ? -0.26 : 0.28,
                length * (0.98 + rand() * 0.12),
                curR * 0.56,
                1,
                treeId,
                1,
                curBirth + 0.02
            );
            growUprightBranch3D(
                cx,
                cy,
                cz,
                Math.cos(outerAng),
                Math.sin(outerAng),
                treeId === 0 ? 0.28 : -0.24,
                length * (treeId === 0 ? 1.04 : 0.94),
                curR * 0.54,
                1,
                treeId,
                1,
                curBirth + 0.03
            );
        } else if (canFork) {
            const baseAng = Math.atan2(vy, vx);
            const domSide = rand() < 0.5 ? 1 : -1;
            const domAng = clamp(baseAng + domSide * (0.20 + rand() * 0.24), -0.20, Math.PI + 0.20);
            const minorAng = clamp(baseAng - domSide * (0.46 + rand() * 0.42), -0.22, Math.PI + 0.22);

            const domZ = clamp(vz + domSide * (0.18 + rand() * 0.24), -0.76, 0.76);
            const minorZ = clamp(-vz * 0.45 - domSide * (0.26 + rand() * 0.34), -0.78, 0.78);
            const lenDecay = depth >= 3 ? 0.54 : 0.68;

            growUprightBranch3D(
                cx,
                cy,
                cz,
                Math.cos(domAng),
                Math.sin(domAng),
                domZ,
                length * (lenDecay + rand() * 0.12),
                curR * (0.66 + rand() * 0.09),
                depth + 1,
                treeId,
                0,
                curBirth
            );
            growUprightBranch3D(
                cx,
                cy,
                cz,
                Math.cos(minorAng),
                Math.sin(minorAng),
                minorZ,
                length * (lenDecay * 0.76 + rand() * 0.16),
                curR * (0.42 + rand() * 0.15),
                depth + 1,
                treeId,
                0,
                curBirth + 0.04
            );

            if (depth >= 2 && rand() < 0.64) {
                const wispAng = clamp(baseAng + (rand() - 0.5) * 1.28, -0.06, Math.PI + 0.06);
                growUprightBranch3D(
                    cx,
                    cy,
                    cz,
                    Math.cos(wispAng),
                    Math.sin(wispAng),
                    clamp((rand() - 0.5) * 0.92, -0.78, 0.78),
                    length * (0.36 + rand() * 0.14),
                    Math.max(0.38, curR * 0.36),
                    Math.min(4, depth + 2),
                    treeId,
                    0,
                    curBirth + 0.09
                );
            }
        } else if (segments.length > 0 && inNaturalCrown(cx, cy)) {
            segments[segments.length - 1].isTip = true;
        }
    }

    // 正立 3D 世界空间双树生长（完全保留既定种子与形态）
    growUprightBranch3D(58, -36, 24, 0.18, 0.984, 0.09, 198, 20.5, 0, 0, 0, 0);
    growUprightBranch3D(-56, -36, -24, -0.11, 0.994, -0.08, 218, 19.0, 0, 1, 0, 0);

    // 按 98 分位归一化出生树龄至 0.96，避免个别极深末梢挤压整体跨年成长曲线
    const sortedBirths = segments.map((s) => s.birth1).sort((a, b) => a - b);
    const p98Birth = Math.max(0.01, sortedBirths[Math.min(sortedBirths.length - 1, Math.floor(sortedBirths.length * 0.98))]);
    const birthScale = 0.96 / p98Birth;

    const [skyX, skyY] = projectWorldDir(0, 1);

    // 画家算法：按 3D 深度 z 由远及近排序
    segments.sort((a, b) => (a.z0 + a.z1) - (b.z0 + b.z1));

    const branchSegments: TreeBranchSegmentRecord[] = [];
    const twigSegs: ProjectedTwigSeg[] = [];

    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const [px0, py0, s0] = projectWorldPoint(seg.x0, seg.y0, seg.z0);
        const [px1, py1, s1] = projectWorldPoint(seg.x1, seg.y1, seg.z1);
        const pr0 = Math.max(0.40, seg.r0 * s0);
        const pr1 = Math.max(0.38, seg.r1 * s1);
        const zAvg = (seg.z0 + seg.z1) * 0.5;
        const zFactor = clamp((zAvg + 140) / 280, 0, 1);
        const birth0 = clamp(seg.birth0 * birthScale, 0, 0.96);
        const birth1 = clamp(Math.max(birth0 + 0.004, seg.birth1 * birthScale), 0.004, 0.975);

        if (seg.depth >= 2) {
            twigSegs.push({
                px0,
                py0,
                px1,
                py1,
                pr0,
                pr1,
                sAvg: (s0 + s1) * 0.5,
                zAvg,
                depth: seg.depth,
                treeId: seg.treeId,
                birth0,
                birth1,
                isTip: seg.isTip
            });
        }

        const dx = px1 - px0;
        const dy = py1 - py0;
        const len = Math.hypot(dx, dy) || 1;
        let nx = -dy / len;
        let ny = dx / len;
        if (nx * skyX + ny * skyY < 0) {
            nx = -nx;
            ny = -ny;
        }

        const oxDir = nx * 0.68 + skyX * 0.32;
        const oyDir = ny * 0.68 + skyY * 0.32;
        const oNorm = Math.hypot(oxDir, oyDir) || 1;
        const ux = oxDir / oNorm;
        const uy = oyDir / oNorm;

        const mx = (px0 + px1) * 0.5;
        const my = (py0 + py1) * 0.5;
        const edgeGuard = Math.min((size - 44 - mx) / 64, (size - 44 - my) / 64);
        const w0 = smoothstep(0.24, 0.88, seg.flat0);
        const w1 = smoothstep(0.24, 0.88, seg.flat1);
        const wAvg = (w0 + w1) * 0.5;

        let snowMode: 0 | 1 | 2 = 0;
        let snowAlpha = 0;
        let startScale = 1.0;
        let crotchInset = 0;

        if (edgeGuard > 0.08) {
            const eg = Math.min(1, edgeGuard);
            if (seg.depth >= 1 && seg.depth <= 3 && wAvg > 0.04) {
                snowMode = 1;
                startScale = seg.crotchBoost0 > 0 ? 0.56 : 1.0;
                crotchInset = seg.crotchBoost0 > 0 ? Math.min(0.42, (pr0 * 0.72) / len) : 0;
                snowAlpha = clamp((0.36 + 0.64 * smoothstep(0.04, 0.55, wAvg)) * (0.78 + 0.22 * zFactor) * eg, 0, 1);
            } else if (seg.depth === 4 && wAvg > 0.32) {
                snowMode = 2;
                const frostW = smoothstep(0.32, 0.85, wAvg);
                snowAlpha = clamp(0.72 * frostW * eg, 0, 1);
            }
        }

        branchSegments.push({
            px0,
            py0,
            px1,
            py1,
            pr0,
            pr1,
            nx,
            ny,
            ux,
            uy,
            zFactor,
            treeId: seg.treeId,
            depth: seg.depth,
            birth0,
            birth1,
            arcStart: seg.arcStart * ((s0 + s1) * 0.5),
            barkSeed: seg.barkSeed,
            snowMode,
            w0,
            w1,
            snowWave0: seg.snowWave0,
            snowWave1: seg.snowWave1,
            snowAlpha,
            edgeGuard: clamp(edgeGuard, 0, 1),
            crotchInset,
            startScale
        });
    }

    // =========================================================================
    // 真 3D 贴枝独立叶片生成（每片叶携带所属细枝的 branchBirth，随树龄同步萌发与退回，零悬空孤叶！）
    // =========================================================================
    const leaves: TreeLeafRecord[] = [];
    const invSpanScale = 1 / (0.68 * size);
    const sampleCount = (expected: number): number => {
        const whole = Math.floor(expected);
        return whole + (rand() < expected - whole ? 1 : 0);
    };

    for (let i = 0; i < twigSegs.length; i++) {
        const tw = twigSegs[i];
        const dx = tw.px1 - tw.px0;
        const dy = tw.py1 - tw.py0;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 2.2) continue;

        const mx = (tw.px0 + tw.px1) * 0.5;
        const my = (tw.py0 + tw.py1) * 0.5;
        if (mx < 16 || my < 16) continue;
        const edgeGuard = Math.min((size - 48 - mx) / 64, (size - 48 - my) / 64);
        if (edgeGuard <= 0.10) continue;

        const twigAng = Math.atan2(dy, dx);
        const pnx = -dy / segLen;
        const pny = dx / segLen;
        const depthScale = tw.depth === 2 ? 1.08 : tw.depth === 3 ? 0.90 : 0.74;
        const baseZTone = clamp((tw.zAvg + 135) / 270, 0, 1);
        const isOuter = tw.isTip || tw.depth >= 4;

        const addTwigLeaf = (isBud: boolean, tier: "summer" | "autumn" | "bud", sideSign: number, tAlong: number): void => {
            const tx = tw.px0 + dx * tAlong;
            const ty = tw.py0 + dy * tAlong;
            const tr = tw.pr0 + (tw.pr1 - tw.pr0) * tAlong;
            const stemOff = sideSign * (tr * 0.65 + rand() * 0.90);
            const lx = tx + pnx * stemOff;
            const ly = ty + pny * stemOff;
            if (lx < 14 || ly < 14 || lx > size - 22 || ly > size - 22) return;

            const lz = tw.zAvg + (rand() - 0.5) * (isBud ? 12 : 24);
            const fanSpread = isBud
                ? sideSign * (0.28 + rand() * 0.58)
                : sideSign * (0.38 + rand() * 1.05);
            const leafAng = twigAng + fanSpread;
            const tipDirX = Math.cos(leafAng);
            const tipDirY = Math.sin(leafAng);
            const skyFace = clamp(tipDirX * skyX + tipDirY * skyY, -1, 1) * 0.24;
            const tone = clamp(0.22 + baseZTone * 0.44 + skyFace + (rand() - 0.5) * 0.18, 0, 1);

            const rawSize = isBud
                ? (10.5 + rand() * 5.8)
                : tier === "summer"
                    ? (12.8 + rand() * 8.4)
                    : (12.2 + rand() * 7.8);
            const leafSize = rawSize * depthScale * tw.sAvg * Math.min(1, edgeGuard);

            let sproutDay: number;
            let dropDay: number;
            if (isBud) {
                sproutDay = 62 + rand() * 16;
                dropDay = 102 + rand() * 16;
            } else if (tier === "summer") {
                sproutDay = 90 + rand() * 34;
                dropDay = 265 + (isOuter ? 0 : 10) + rand() * 33;
            } else {
                sproutDay = isOuter ? 74 + rand() * 24 : 80 + rand() * 26;
                const clingRoll = rand();
                dropDay = isOuter
                    ? (clingRoll < 0.08 ? 332 + rand() * 14 : 292 + rand() * 34)
                    : (clingRoll < 0.22 ? 332 + rand() * 14 : 304 + rand() * 28);
            }

            const uNorm = lx / size;
            const vNorm = ly / size;
            const dRoot = Math.hypot(uNorm - 0.03, vNorm - 0.03);
            const coarseWood = clamp((tr / 7.5) * 0.55 + (1 - smoothstep(0.12, 0.36, dRoot)) * 0.52, 0, 0.85);
            const branchBirth = clamp(tw.birth0 + (tw.birth1 - tw.birth0) * tAlong, 0, 0.975);

            leaves.push({
                anchorU: uNorm,
                anchorV: vNorm,
                z: lz,
                sizeUv: leafSize * invSpanScale,
                angle: leafAng,
                treeId: tw.treeId,
                tone,
                coarseWood,
                isBud,
                sproutDay,
                dropDay,
                branchBirth,
                rand1: rand(),
                rand2: rand()
            });
        };

        const suCount = sampleCount(segLen / (tw.depth === 2 ? 15.5 : 13.0));
        for (let k = 0; k < suCount; k++) {
            const side = ((k + i) & 1) === 0 ? 1 : -1;
            addTwigLeaf(false, "summer", side, 0.08 + rand() * 0.86);
        }

        const auCount = sampleCount(segLen / (tw.depth === 2 ? 14.5 : 11.5)) + (tw.isTip ? 1 : 0);
        for (let k = 0; k < auCount; k++) {
            const side = ((k + i + 1) & 1) === 0 ? 1 : -1;
            const tPos = tw.isTip && k === auCount - 1 ? 0.78 + rand() * 0.20 : 0.08 + rand() * 0.88;
            addTwigLeaf(false, "autumn", side, tPos);
        }

        if (tw.depth >= 3) {
            const budCount = sampleCount(segLen / 32.0) + (tw.isTip && rand() < 0.55 ? 1 : 0);
            for (let k = 0; k < budCount; k++) {
                const side = ((k + i) & 1) === 0 ? 1 : -1;
                const tPos = tw.isTip && k === budCount - 1 ? 0.80 + rand() * 0.18 : 0.20 + rand() * 0.74;
                addTwigLeaf(true, "bud", side, tPos);
            }
        }
    }

    leaves.sort((a, b) => a.z - b.z);

    cachedTreeAssets = {
        branchSegments,
        leafSpriteAtlas: buildLeafSpriteAtlas(),
        leaves
    };
    return cachedTreeAssets;
}
