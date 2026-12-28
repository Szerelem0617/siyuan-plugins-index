/**
 * water/tree-atlas.ts
 *
 * 0KB 磁盘体积的过程化真 3D 植物学临水双树资产生成器（模块级一次性预烘焙，耗时 ~18ms）：
 *
 * 架构核心——「正立 3D 世界空间真实生长 → 135° 对角刚体投射 + 枝雪/动态叶片彻底解耦」：
 * 1. 静态枝干与积雪图集（`woodAtlas`, 1024×1024）：
 *    - R 通道：枝干与细梢轮廓不透明度
 *    - B 通道：双树种与真 3D 圆柱树皮光影（0.04~0.44=红枫，0.56~0.96=银杏，绝不被叶片像素覆写串色）
 *    - A 通道：寒冬 C1 连续真重力积雪脊
 * 2. 独立高清叶片模板图集（`leafSpriteAtlas`, 512×256，4×2 网格，每格 128×128，零黑边抗锯齿）：
 *    - (0, 0)：饱满五裂红枫叶     (0, 1)：焦枯蜷缩干枫叶
 *    - (1, 0)：饱满双裂银杏扇叶   (1, 1)：焦枯折皱干银杏叶
 *    - (2, 0)：早春细长新芽       (3, 0)：画外飘落春樱花瓣
 * 3. 全量独立 3D 叶片记录（`leaves`, 按 z 深度由远及近排序）：
 *    - 每片叶子的叶柄锚点严格生长在真实细枝线段上（零悬空孤叶），并附带本地树干刚度与独立发芽/落叶日。
 */

export const TREE_ATLAS_SIZE = 1024;
export const LEAF_SPRITE_W = 512;
export const LEAF_SPRITE_H = 256;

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
    readonly rand1: number;
    readonly rand2: number;
}

export interface TreeAssets {
    readonly woodAtlas: Uint8Array;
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
    isTip: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

function encodeToneByte(treeId: 0 | 1, tone01: number): number {
    const t = clamp(tone01, 0, 1);
    const mapped = treeId === 0 ? 0.04 + t * 0.40 : 0.56 + t * 0.40;
    return Math.round(mapped * 255);
}

function evalSnowWave(arcDist: number, phase: number): number {
    return 0.86 + 0.16 * Math.sin(arcDist * 0.055 + phase) + 0.08 * Math.sin(arcDist * 0.13 + phase * 1.7);
}

function drawMapleLeafSprite(ctx: CanvasRenderingContext2D, ox: number, oy: number, size: number): void {
    ctx.save();
    ctx.translate(ox, oy);

    // 纤细叶柄
    ctx.strokeStyle = "#d8d8d8";
    ctx.lineWidth = size * 0.045;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-size * 0.14, 0);
    ctx.lineTo(size * 0.04, 0);
    ctx.stroke();

    // 五裂掌状红枫轮廓 + 柔和叶片通透渐变（高亮度底色配合抗锯齿零黑边）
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

    // 柔和放射叶脉明暗细节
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

    // 真实银杏标志性纤长叶柄
    ctx.strokeStyle = "#d4d4d4";
    ctx.lineWidth = size * 0.040;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-size * 0.22, 0);
    ctx.lineTo(size * 0.14, 0);
    ctx.stroke();

    // 真实宽阔舒展的银杏扇面（~112° 宽扇、微波浪圆润外缘、中央仅极浅微凹，绝非双耳/蝴蝶翅膀！）
    const grad = ctx.createRadialGradient(size * 0.18, 0, size * 0.04, size * 0.56, 0, size * 0.80);
    grad.addColorStop(0, "#d4d4d4");
    grad.addColorStop(0.56, "#f2f2f2");
    grad.addColorStop(1, "#ffffff");
    ctx.fillStyle = grad;

    const fanStart = size * 0.08;
    const fanRad = size * 0.82;
    ctx.beginPath();
    ctx.moveTo(fanStart, 0);
    // 两侧平滑舒展的楔形叶基
    const halfSpan = 0.94; // ~54° 每侧，总展角 ~108°
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const a = -halfSpan + t * halfSpan * 2;
        const absA = Math.abs(a);
        // 真实银杏扇缘：圆润宽扇 + 极浅自然中凹（仅 7% 深度）+ 微弱波浪起伏
        const centerDimple = 0.075 * Math.exp(-absA * absA * 28.0);
        const edgeWave = 0.022 * Math.sin(a * 9.0) * (1.0 - absA / halfSpan);
        const sideTaper = 0.055 * (absA / halfSpan);
        const r = fanRad * (1.0 - centerDimple - sideTaper + edgeWave);
        ctx.lineTo(fanStart + Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();

    // 细腻扇形放射叶脉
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

/**
 * 焦枯蜷缩干枫叶（Cell (0, 1)）：叶片失水向内不对称卷缩、裂尖干枯钩曲、深暗中脉褶皱，彻底告别鲜活饱满轮廓
 */
function drawWitheredMapleSprite(ctx: CanvasRenderingContext2D, ox: number, oy: number, size: number): void {
    ctx.save();
    ctx.translate(ox, oy);

    // 干脆细弯叶柄
    ctx.strokeStyle = "#b8b8b8";
    ctx.lineWidth = size * 0.042;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-size * 0.14, size * 0.02);
    ctx.quadraticCurveTo(-size * 0.04, -size * 0.03, size * 0.06, 0);
    ctx.stroke();

    // 不对称失水蜷缩五裂（两侧叶裂严重内卷变窄、上下不对称干瘪）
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

    // 深刻枯裂褶皱与暗色干脉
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

/**
 * 失水枯萎干银杏叶（Cell (1, 1)）：完整保留真实宽扇轮廓（绝不撕成两片虫翅！），
 * 仅扇缘微微干皱波卷、一侧略微失水收窄、放射褶皱加深，与参考图真实枯银杏一致
 */
function drawWitheredGinkgoSprite(ctx: CanvasRenderingContext2D, ox: number, oy: number, size: number): void {
    ctx.save();
    ctx.translate(ox, oy);

    ctx.strokeStyle = "#b8b8b8";
    ctx.lineWidth = size * 0.038;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-size * 0.22, -size * 0.02);
    ctx.quadraticCurveTo(-size * 0.04, size * 0.02, size * 0.12, 0);
    ctx.stroke();

    const grad = ctx.createRadialGradient(size * 0.20, 0, size * 0.04, size * 0.54, 0, size * 0.76);
    grad.addColorStop(0, "#bababa");
    grad.addColorStop(0.55, "#e0e0e0");
    grad.addColorStop(0.84, "#c4c4c4");
    grad.addColorStop(1, "#a8a8a8");
    ctx.fillStyle = grad;

    const fanStart = size * 0.08;
    const fanRad = size * 0.80;
    const minA = -0.82;
    const maxA = 0.74; // 一侧轻微失水微卷，保留饱满扇形识别度
    const steps = 26;
    ctx.beginPath();
    ctx.moveTo(fanStart, 0);
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const a = minA + t * (maxA - minA);
        const absA = Math.abs(a);
        const dimple = 0.11 * Math.exp(-absA * absA * 22.0);
        const crinkle = 0.045 * Math.sin(a * 11.5 + 0.6) + 0.025 * Math.cos(a * 17.0);
        const r = fanRad * (1.0 - dimple - 0.05 * absA + crinkle);
        ctx.lineTo(fanStart + Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();

    // 干枯放射褶皱暗纹
    ctx.strokeStyle = "rgba(120, 120, 120, 0.72)";
    ctx.lineWidth = size * 0.024;
    const creases = [-0.52, -0.26, -0.05, 0.18, 0.44];
    for (let i = 0; i < creases.length; i++) {
        const a = creases[i];
        ctx.beginPath();
        ctx.moveTo(fanStart + size * 0.04, 0);
        ctx.lineTo(fanStart + Math.cos(a) * fanRad * 0.80, Math.sin(a) * fanRad * 0.80);
        ctx.stroke();
    }
    ctx.restore();
}

/**
 * 画外飘落春樱花瓣（Cell (3, 0)）：以单元中心为重心，顶端带精致樱瓣缺口，轻透柔和渐变
 */
function drawSakuraPetalSprite(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number): void {
    ctx.save();
    ctx.translate(cx, cy);

    const grad = ctx.createRadialGradient(-radius * 0.35, 0, radius * 0.06, radius * 0.15, 0, radius * 1.15);
    grad.addColorStop(0, "#dedede");
    grad.addColorStop(0.55, "#f5f5f5");
    grad.addColorStop(1, "#ffffff");
    ctx.fillStyle = grad;

    ctx.beginPath();
    ctx.moveTo(-radius * 0.88, 0);
    ctx.bezierCurveTo(-radius * 0.42, -radius * 0.74, radius * 0.56, -radius * 0.80, radius * 0.92, -radius * 0.24);
    ctx.quadraticCurveTo(radius * 0.64, -radius * 0.04, radius * 0.58, 0);
    ctx.quadraticCurveTo(radius * 0.64, radius * 0.04, radius * 0.92, radius * 0.24);
    ctx.bezierCurveTo(radius * 0.56, radius * 0.80, -radius * 0.42, radius * 0.74, -radius * 0.88, 0);
    ctx.closePath();
    ctx.fill();

    // 极轻花瓣基部柔脉
    ctx.strokeStyle = "rgba(205, 205, 205, 0.42)";
    ctx.lineWidth = radius * 0.045;
    ctx.beginPath();
    ctx.moveTo(-radius * 0.74, 0);
    ctx.lineTo(radius * 0.42, 0);
    ctx.stroke();
    ctx.restore();
}

/**
 * 预烘焙 512×256（4×2 单元，每格 128×128）高清植物叶片与樱瓣模板图集：
 * - 透明背景 RGB 统一预填充为中性亮灰（236），彻底消除 WebGL 双线性/Mipmap 过滤边缘黑晕！
 * - 上排 (0..2, 0) 与下排 (0..1, 1) 叶柄锚点严格对齐 (0.22, 0.50)，支持鲜叶↔枯叶像素级形态融合；
 * - Cell (3, 0) 为画外春樱花瓣（以单元中心 (0.50, 0.50) 为重心）。
 */
function buildLeafSpriteAtlas(): Uint8Array {
    const w = LEAF_SPRITE_W;
    const h = LEAF_SPRITE_H;
    const cell = 128;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("[Homepage Water] 2D canvas unavailable for leaf sprite atlas.");
    ctx.clearRect(0, 0, w, h);

    const ox = cell * 0.22;
    const oy = cell * 0.50;
    const leafSpan = cell * 0.68;

    // Row 0：饱满鲜叶 + 早春嫩芽 + 画外春樱花瓣
    drawMapleLeafSprite(ctx, ox, oy, leafSpan);
    drawGinkgoLeafSprite(ctx, cell + ox, oy, leafSpan);
    drawSpringBudSprite(ctx, cell * 2 + ox, oy, leafSpan * 0.94);
    drawSakuraPetalSprite(ctx, cell * 3 + cell * 0.50, oy, cell * 0.38);

    // Row 1：失水焦枯卷缩干枫叶 + 干银杏叶（与 Row 0 严格同列，着色器直接 v + 0.5 形态融合）
    drawWitheredMapleSprite(ctx, ox, cell + oy, leafSpan);
    drawWitheredGinkgoSprite(ctx, cell + ox, cell + oy, leafSpan);

    const src = ctx.getImageData(0, 0, w, h).data;
    const out = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
        const off = i * 4;
        const a = src[off + 3];
        // 保留焦枯暗褶皱（下限允许到 110），透明背景填中性亮灰避免 Mipmap 黑边
        const shade = a > 12 ? clamp(Math.round(src[off]), 110, 255) : 236;
        out[off] = shade;
        out[off + 1] = shade;
        out[off + 2] = shade;
        out[off + 3] = a;
    }
    return out;
}

/**
 * 模拟 WebGL `texture2D(u_treeTex, uv, 3.2).r` 的局部模糊树干覆盖度，
 * 令挂在粗干旁与细梢端的每片叶子拥有与主着色器一致的风动柔韧刚度。
 */
function sampleCoarseWoodAlpha(woodImg: Uint8ClampedArray, size: number, px: number, py: number): number {
    const cx = clamp(Math.round(px), 0, size - 1);
    const cy = clamp(Math.round(py), 0, size - 1);
    let sum = 0;
    let count = 0;
    for (let dy = -6; dy <= 6; dy += 3) {
        const sy = clamp(cy + dy, 0, size - 1);
        const row = sy * size;
        for (let dx = -6; dx <= 6; dx += 3) {
            const sx = clamp(cx + dx, 0, size - 1);
            sum += woodImg[(row + sx) * 4 + 3];
            count++;
        }
    }
    return sum / (count * 255);
}

function makeLayerCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("[Homepage Water] 2D canvas unavailable for tree atlas.");
    ctx.clearRect(0, 0, size, size);
    return [c, ctx];
}

function traceTaperedCapsule(
    ctx: CanvasRenderingContext2D,
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number
): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 0.01) {
        ctx.beginPath();
        ctx.arc(x0, y0, Math.max(0.40, r0), 0, Math.PI * 2);
        ctx.fill();
        return;
    }
    const nx = -dy / len;
    const ny = dx / len;
    ctx.beginPath();
    ctx.moveTo(x0 + nx * r0, y0 + ny * r0);
    ctx.lineTo(x1 + nx * r1, y1 + ny * r1);
    ctx.arc(x1, y1, r1, Math.atan2(ny, nx), Math.atan2(-ny, -nx), true);
    ctx.lineTo(x0 - nx * r0, y0 - ny * r0);
    ctx.arc(x0, y0, r0, Math.atan2(-ny, -nx), Math.atan2(ny, nx), true);
    ctx.closePath();
    ctx.fill();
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

    const [, woodCtx] = makeLayerCanvas(size);
    const [, hueCtx] = makeLayerCanvas(size);
    const [, snowCtx] = makeLayerCanvas(size);

    const segments: WorldBranchSeg[] = [];
    let branchCount = 0;

    // 135° 映射下，自然树冠圆锥 |wx| <= wy + 52 与主页左上角 90° 画框完美重合，无任何生硬截枝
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
        crotchFlare: number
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
        let arcDist = 0;
        const wavePhase = rand() * Math.PI * 2;
        let prevFlat = Math.abs(vx) / Math.max(0.001, Math.hypot(vx, vy));
        let prevWave = evalSnowWave(0, wavePhase);

        // 优雅的平滑曲率惯性：形成苍劲自然的长弧线，绝不机械笔直或尖锐折角
        let bendVelX = (rand() - 0.5) * (depth === 0 ? 0.028 : depth === 1 ? 0.058 : 0.095);
        let bendVelZ = (rand() - 0.5) * (depth === 0 ? 0.022 : 0.075);
        let sideAlt = rand() < 0.5 ? 1 : -1;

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

            // 真实落叶乔木姿态：
            // - 大横枝中段略显重力沉坠感、末梢优雅向天轻挑（形成极具雕塑感的承雪弧线）
            // - 细梢温和向光上扬，围合成丰盈圆润的穹顶树冠
            if (depth === 1) {
                vy += t1 < 0.55 ? -0.026 : 0.032;
            } else if (depth === 2) {
                vy += t1 < 0.45 ? -0.014 : 0.028;
            } else if (depth >= 3) {
                vy += 0.032;
            }

            // 防止枝条过低撞出 135° 安全区，温柔引导顺势舒展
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
            arcDist += stepLen;

            // 自然根基微张 + 流畅达芬奇渐细收束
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
                isTip: false
            });

            // 中段不规则侧枝萌发（既有宽展主侧枝，也有从粗干直接生出的苍劲短节枝）
            const ok = inNaturalCrown(nx, ny);
            if (depth === 0 && s === 8 && ok) {
                // 主干前段干净挺拔，后段向外展出一根有力的大横展枝（呈现完美水平承雪姿态）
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
                    0.35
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
                        depth === 1 && !isSpur ? 0.28 : 0.10
                    );
                }
            }

            cx = nx;
            cy = ny;
            cz = nz;
            curR = nextR;
            prevFlat = curFlat;
            prevWave = curWave;
        }

        // 末端自然多叉展开（主干舒展三主枝构建丰盈自然穹顶；细枝密集蕾丝分叉）
        const canFork = depth < 4 && inNaturalCrown(cx, cy) && curR > 0.50;
        if (depth === 0) {
            const baseAng = Math.atan2(vy, vx);
            const outSign = treeId === 0 ? 1 : -1;
            // 1) 主导中央略偏外高展大枝
            const leaderAng = baseAng - outSign * (0.16 + rand() * 0.10);
            // 2) 向内侧轻柔弓展的伴生交织大枝（令红枫与银杏树冠在 3D 空间自然相拥）
            const innerAng = baseAng + outSign * (0.64 + rand() * 0.14);
            // 3) 向外侧大跨度平展的优雅横枝（冬季承托丰厚弧形雪脊、深秋铺展饱满宽阔树冠！）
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
                1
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
                1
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
                1
            );
        } else if (canFork) {
            const baseAng = Math.atan2(vy, vx);
            const domSide = rand() < 0.5 ? 1 : -1;
            // 不对称宽角度舒展，外梢逐级缩短杜绝长天线感，形成细腻饱满的真实冬树穹顶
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
                0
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
                0
            );

            // 丰富的外层纤细游丝分杈（赋予真实冬树枝冠细腻蓬松的剪影密度）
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
                    0
                );
            }
        } else if (segments.length > 0 && inNaturalCrown(cx, cy)) {
            segments[segments.length - 1].isTip = true;
        }
    }

    // =========================================================================
    // 正立 3D 世界空间双树生长（+wy 竖直朝天）：
    // - 右树红枫（Tree 1，前景 z=+24）：根部稳扎地面 (+58, -36)，宽展优雅微倾 ~11°
    // - 左树银杏（Tree 2，后景 z=-24）：紧邻其左 (-56, -36)，挺拔高挑 ~10% 形成高低错落的自然双树构图
    // =========================================================================
    growUprightBranch3D(58, -36, 24, 0.18, 0.984, 0.09, 198, 20.5, 0, 0, 0);
    growUprightBranch3D(-56, -36, -24, -0.11, 0.994, -0.08, 218, 19.0, 0, 1, 0);

    const [skyX, skyY] = projectWorldDir(0, 1);

    // =========================================================================
    // 画家算法：按 3D 深度 z 由远及近绘制枝干、3D 圆柱树皮光影与 C1 连续真重力积雪脊
    // =========================================================================
    segments.sort((a, b) => (a.z0 + a.z1) - (b.z0 + b.z1));
    const twigSegs: ProjectedTwigSeg[] = [];

    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const [px0, py0, s0] = projectWorldPoint(seg.x0, seg.y0, seg.z0);
        const [px1, py1, s1] = projectWorldPoint(seg.x1, seg.y1, seg.z1);
        const pr0 = Math.max(0.40, seg.r0 * s0);
        const pr1 = Math.max(0.38, seg.r1 * s1);
        const zAvg = (seg.z0 + seg.z1) * 0.5;
        const zFactor = clamp((zAvg + 140) / 280, 0, 1);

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
                isTip: seg.isTip
            });
        }

        // 1. 枝干轮廓掩膜（R 通道）
        woodCtx.fillStyle = "#ffffff";
        traceTaperedCapsule(woodCtx, px0, py0, pr0, px1, py1, pr1);

        // 2. 枝干垂直于轴向且指向真实朝天侧（dot(n, sky) >= 0）的单位法向
        const dx = px1 - px0;
        const dy = py1 - py0;
        const len = Math.hypot(dx, dy) || 1;
        let nx = -dy / len;
        let ny = dx / len;
        if (nx * skyX + ny * skyY < 0) {
            nx = -nx;
            ny = -ny;
        }

        // 3. 真 3D 遮挡：前景枝干背天暗面优先遮挡后景积雪
        snowCtx.save();
        snowCtx.globalCompositeOperation = "destination-out";
        snowCtx.fillStyle = "#000000";
        traceTaperedCapsule(
            snowCtx,
            px0 - nx * pr0 * 0.20,
            py0 - ny * pr0 * 0.20,
            pr0 * 0.80,
            px1 - nx * pr1 * 0.20,
            py1 - ny * pr1 * 0.20,
            pr1 * 0.80
        );
        snowCtx.restore();

        // 4. 3D 圆柱体树皮光影 + 前后景景深（B 通道）
        const mx = (px0 + px1) * 0.5;
        const my = (py0 + py1) * 0.5;
        const mr = (pr0 + pr1) * 0.5;
        if (mr >= 1.8) {
            const darkTone = encodeToneByte(seg.treeId, 0.08 + zFactor * 0.24);
            const midTone = encodeToneByte(seg.treeId, 0.30 + zFactor * 0.34);
            const litTone = encodeToneByte(seg.treeId, 0.58 + zFactor * 0.38);
            const grad = hueCtx.createLinearGradient(
                mx - nx * mr,
                my - ny * mr,
                mx + nx * mr,
                my + ny * mr
            );
            grad.addColorStop(0, `rgb(${darkTone},${darkTone},${darkTone})`);
            grad.addColorStop(0.54, `rgb(${midTone},${midTone},${midTone})`);
            grad.addColorStop(1, `rgb(${litTone},${litTone},${litTone})`);
            hueCtx.fillStyle = grad;
        } else {
            const flatTone = encodeToneByte(seg.treeId, 0.26 + zFactor * 0.48);
            hueCtx.fillStyle = `rgb(${flatTone},${flatTone},${flatTone})`;
        }
        traceTaperedCapsule(hueCtx, px0, py0, pr0, px1, py1, pr1);

        // 5. C1 连续真重力积雪脊：
        // - 竖直主干（depth===0）不挂侧雪；
        // - 1~3 级分枝按两端连续水平度 flat0/flat1 与连续波浪 snowWave0/snowWave1 无缝衔接成自然雪脊，
        //   分杈起点（crotchBoost0）自然微隆汇入谷底，彻底告别孤立棉花圆球；
        // - 4 级平缓末梢顶面轻覆一层细腻冰霜，在日间与暗夜都勾勒出通透立体雪冠。
        const edgeGuard = Math.min((size - 44 - mx) / 64, (size - 44 - my) / 64);
        if (edgeGuard <= 0.08) continue;

        const w0 = smoothstep(0.24, 0.88, seg.flat0);
        const w1 = smoothstep(0.24, 0.88, seg.flat1);
        const wAvg = (w0 + w1) * 0.5;

        if (seg.depth >= 1 && seg.depth <= 3 && wAvg > 0.04) {
            const baseBonus = seg.depth === 1 ? 4.6 : seg.depth === 2 ? 2.5 : 1.15;
            // 从主干分出的首段（crotchBoost0 > 0）起点略向子枝内侧收进，避免雪帽反向溢出到直立主干外侧！
            const startScale = seg.crotchBoost0 > 0 ? 0.56 : 1.0;
            const sr0 = (pr0 * (0.48 + 0.52 * w0) + baseBonus * w0) * seg.snowWave0 * startScale * Math.min(1, edgeGuard);
            const sr1 = (pr1 * (0.48 + 0.52 * w1) + baseBonus * w1) * seg.snowWave1 * Math.min(1, edgeGuard);

            if (sr0 > 0.35 || sr1 > 0.35) {
                // 积雪严格稳坐于枝干朝天顶面（法向与纯朝天方向融合），背天底面留出清晰深色树皮
                const oxDir = nx * 0.68 + skyX * 0.32;
                const oyDir = ny * 0.68 + skyY * 0.32;
                const oNorm = Math.hypot(oxDir, oyDir) || 1;
                const ux = oxDir / oNorm;
                const uy = oyDir / oNorm;

                const off0 = pr0 * 0.56 + sr0 * 0.24 + 0.50;
                const off1 = pr1 * 0.56 + sr1 * 0.24 + 0.50;
                const inset = seg.crotchBoost0 > 0 ? Math.min(0.42, (pr0 * 0.72) / len) : 0;
                const sx0 = px0 + dx * inset + ux * off0;
                const sy0 = py0 + dy * inset + uy * off0;
                const sx1 = px1 + ux * off1;
                const sy1 = py1 + uy * off1;

                const snowAlpha = clamp((0.36 + 0.64 * smoothstep(0.04, 0.55, wAvg)) * (0.78 + 0.22 * zFactor) * Math.min(1, edgeGuard), 0, 1);
                snowCtx.fillStyle = `rgba(255, 255, 255, ${snowAlpha.toFixed(2)})`;
                traceTaperedCapsule(snowCtx, sx0, sy0, Math.max(0.35, sr0), sx1, sy1, Math.max(0.35, sr1));
            }
        } else if (seg.depth === 4 && wAvg > 0.32) {
            const frostW = smoothstep(0.32, 0.85, wAvg);
            const off0 = pr0 * 0.72 + 0.55;
            const off1 = pr1 * 0.72 + 0.55;
            snowCtx.fillStyle = `rgba(255, 255, 255, ${(0.72 * frostW * Math.min(1, edgeGuard)).toFixed(2)})`;
            traceTaperedCapsule(
                snowCtx,
                px0 + nx * off0,
                py0 + ny * off0,
                Math.max(0.45, pr0 * 1.15 * frostW),
                px1 + nx * off1,
                py1 + ny * off1,
                Math.max(0.40, pr1 * 1.05 * frostW)
            );
        }
    }

    // 提取纯净静态枝干与积雪图集（不再混入叶片像素，树皮 3D 圆柱光影保持 100% 锐利无串色）
    const woodImg = woodCtx.getImageData(0, 0, size, size).data;
    const hueImg = hueCtx.getImageData(0, 0, size, size).data;
    const snowImg = snowCtx.getImageData(0, 0, size, size).data;

    const total = size * size;
    const woodAtlas = new Uint8Array(total * 4);
    for (let i = 0; i < total; i++) {
        const off = i * 4;
        const wood = woodImg[off + 3];
        woodAtlas[off] = wood;
        woodAtlas[off + 1] = 0;
        woodAtlas[off + 2] = wood > 4 ? hueImg[off] : 128;
        woodAtlas[off + 3] = snowImg[off + 3];
    }

    // =========================================================================
    // 真 3D 贴枝独立叶片生成（叶柄原点 100% 落在真实细枝线段边缘 ≤1.5px 内，彻底根治孤立悬空叶！）：
    // - 落叶时间线严格与初雪错开：9/22(265) 渐疏 → 11月底主冠落尽 → 11/28~12/12(332..346) 仅余 ~11% 蜷缩枯叶 →
    //   12/12~12/18 净空裸枝 → 12/18(352) 后才开始积雪（零“枯叶叠雪”冲突！）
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
            // 叶柄起点严格贴合细枝轮廓（偏差 ≤ 枝半径 + 0.9px），彻底杜绝半空悬叶
            const stemOff = sideSign * (tr * 0.65 + rand() * 0.90);
            const lx = tx + pnx * stemOff;
            const ly = ty + pny * stemOff;
            if (lx < 14 || ly < 14 || lx > size - 22 || ly > size - 22) return;

            const lz = tw.zAvg + (rand() - 0.5) * (isBud ? 12 : 24);
            // 叶片沿细枝两侧自然斜展（叶柄贴枝、叶片本身向外伸展构建丰盈树冠）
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
                // ~11% 干枯残叶挂枝至 12/12(day 346)，与 12/18(day 352) 初雪留出 6 天纯净裸枝缓冲带
                dropDay = isOuter
                    ? (clingRoll < 0.08 ? 332 + rand() * 14 : 292 + rand() * 34)
                    : (clingRoll < 0.22 ? 332 + rand() * 14 : 304 + rand() * 28);
            }

            leaves.push({
                anchorU: lx / size,
                anchorV: ly / size,
                z: lz,
                sizeUv: leafSize * invSpanScale,
                angle: leafAng,
                treeId: tw.treeId,
                tone,
                coarseWood: sampleCoarseWoodAlpha(woodImg, size, lx, ly),
                isBud,
                sproutDay,
                dropDay,
                rand1: rand(),
                rand2: rand()
            });
        };

        // Pass 1：盛夏外层丰盈贴枝叶（每 ~13px 细枝生 1 片，交替左右舒展）
        const suCount = sampleCount(segLen / (tw.depth === 2 ? 15.5 : 13.0));
        for (let k = 0; k < suCount; k++) {
            const side = ((k + i) & 1) === 0 ? 1 : -1;
            addTwigLeaf(false, "summer", side, 0.08 + rand() * 0.86);
        }

        // Pass 2：夏秋主力贴枝叶 + 初冬蜷缩枯叶（每 ~11.5px 细枝生 1 片，梢端必带 1 片）
        const auCount = sampleCount(segLen / (tw.depth === 2 ? 14.5 : 11.5)) + (tw.isTip ? 1 : 0);
        for (let k = 0; k < auCount; k++) {
            const side = ((k + i + 1) & 1) === 0 ? 1 : -1;
            const tPos = tw.isTip && k === auCount - 1 ? 0.78 + rand() * 0.20 : 0.08 + rand() * 0.88;
            addTwigLeaf(false, "autumn", side, tPos);
        }

        // Pass 3：早春细梢嫩芽（3月3日~3月19日萌发，严格晚于2月24日积雪融尽）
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
        woodAtlas,
        leafSpriteAtlas: buildLeafSpriteAtlas(),
        leaves
    };
    return cachedTreeAssets;
}
