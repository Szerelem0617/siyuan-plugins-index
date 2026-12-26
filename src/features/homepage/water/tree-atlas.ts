/**
 * water/tree-atlas.ts
 *
 * 0KB 磁盘体积的过程化 1024×1024 真 3D 植物学临水双树图集（模块级一次性 Canvas2D 预烘焙，耗时 ~35ms）：
 *
 * 架构核心——「正立 3D 世界空间真实生长 → 135° 完美对角刚体投射至主页左上角」：
 * 1. 两棵伴生树完全在真实正立 3D 世界空间（+wy 竖直朝天、-wy 重力向下、wx 左右舒展、wz 前后景深）中生长：
 *    - 宽阔舒展的自然穹顶树冠（而非竖直扫帚枝），5 级精细分枝（10~14 微段顺滑曲线，~50:1 剧烈粗细级差），
 *      外层拥有大量纤细轻盈的蕾丝状末梢枝，贴近真实冬树摄影剪影。
 * 2. 100% 真重力 C1 连续积雪脊（彻底杜绝侧面挂雪、圆球棉花团与节段锯齿）：
 *    - 竖直/陡峭主干（flatness < 0.24）自然滑落积雪，露出沧桑深色 3D 圆柱树皮；
 *    - 各级横展与弧弯枝条严格在朝天上表面（+wy）形成连续平滑起伏的蓬松厚雪脊，子枝起点平滑汇入分杈谷底；
 *    - 极细平缓末梢顶缘轻覆薄霜，陡峭细梢保持水墨游丝质感。
 * 3. 135° 精确刚体投影（左上角 90° 画框天然等距映射整棵正立树冠 |wx| <= wy + 55，零裁切、零断枝）：
 *    - 红枫主干自左缘入画、银杏主干自上缘入画，双干紧邻相依、树冠在 3D 空间前后错落交织。
 *
 * 四通道零串色纯线性滤波编码（100% 兼容 WebGL1 Mipmap 双线性滤波）：
 * - R 通道：枝干与细梢轮廓不透明度
 * - G 通道：分季节叶片优先级（0=无叶；0.28~0.44=盛夏外层浓叶；0.54~0.74=夏秋主力叶；0.86~1.00=初春枝梢嫩芽）
 * - B 通道：双树种与真 3D 光影深度（0.04~0.44=红枫枝/叶，0.56~0.96=银杏枝/叶，树皮与叶片共域零串色）
 * - A 通道：寒冬重力积雪层
 */

export const TREE_ATLAS_SIZE = 1024;

// 精确 135° 刚体顺时针旋转：将正立对称树冠无截断映射进主页左上角 90° 区域（+wy 朝天轴 → (+0.7071, +0.7071)）
const REFLECTION_ROT_RAD = (135 * Math.PI) / 180;
const REFLECTION_COS = Math.cos(REFLECTION_ROT_RAD);
const REFLECTION_SIN = Math.sin(REFLECTION_ROT_RAD);

let cachedTreeAtlas: Uint8Array | null = null;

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
}

interface WorldLeafAnchor {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    scale: number;
    depth: number;
    treeId: 0 | 1;
    isTip: boolean;
}

interface LeafInstance {
    x: number;
    y: number;
    z: number;
    angle: number;
    size: number;
    prioByte: number;
    hueByte: number;
    treeId: 0 | 1;
    isBud: boolean;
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

function drawMapleLeaf(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, size: number): void {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.beginPath();
    const lobes: readonly [number, number][] = [
        [-1.18, 0.44],
        [-0.58, 0.78],
        [0.0, 1.00],
        [0.58, 0.78],
        [1.18, 0.44]
    ];
    ctx.moveTo(0, 0);
    for (let i = 0; i < lobes.length; i++) {
        const [a, len] = lobes[i];
        const r = size * len;
        ctx.quadraticCurveTo(Math.cos(a - 0.22) * r * 0.56, Math.sin(a - 0.22) * r * 0.56, Math.cos(a) * r, Math.sin(a) * r);
        ctx.quadraticCurveTo(Math.cos(a + 0.22) * r * 0.52, Math.sin(a + 0.22) * r * 0.52, Math.cos(a + 0.30) * r * 0.24, Math.sin(a + 0.30) * r * 0.24);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
}

function drawGinkgoLeaf(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, size: number): void {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(size * 0.45, -size * 0.62, size * 0.92, -size * 0.54);
    ctx.quadraticCurveTo(size * 1.06, -size * 0.16, size * 0.84, 0);
    ctx.quadraticCurveTo(size * 1.06, size * 0.16, size * 0.92, size * 0.54);
    ctx.quadraticCurveTo(size * 0.45, size * 0.62, 0, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
}

function drawSpringBud(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, size: number): void {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(size * 0.52, -size * 0.54, size * 1.0, 0);
    ctx.quadraticCurveTo(size * 0.52, size * 0.54, 0, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
}

function paintLeafShape(
    ctx: CanvasRenderingContext2D,
    treeId: 0 | 1,
    x: number,
    y: number,
    ang: number,
    sz: number,
    isBud: boolean
): void {
    if (isBud) {
        drawSpringBud(ctx, x, y, ang, sz);
    } else if (treeId === 0) {
        drawMapleLeaf(ctx, x, y, ang, sz);
    } else {
        drawGinkgoLeaf(ctx, x, y, ang, sz);
    }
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

export function getOrBuildTreeAtlas(): Uint8Array {
    if (cachedTreeAtlas) return cachedTreeAtlas;
    const size = TREE_ATLAS_SIZE;
    const rand = createPrng(20270214);

    const [, woodCtx] = makeLayerCanvas(size);
    const [, leafPrioCtx] = makeLayerCanvas(size);
    const [, hueCtx] = makeLayerCanvas(size);
    const [, snowCtx] = makeLayerCanvas(size);

    const segments: WorldBranchSeg[] = [];
    const anchors: WorldLeafAnchor[] = [];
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
                crotchBoost0: s === 0 ? crotchFlare : 0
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

            if (depth >= 2 && (s >= 2 || depth >= 3) && inNaturalCrown(nx, ny)) {
                anchors.push({
                    x: nx,
                    y: ny,
                    z: nz,
                    vx,
                    vy,
                    scale: depth === 2 ? 1.04 : depth === 3 ? 0.85 : 0.65,
                    depth,
                    treeId,
                    isTip: false
                });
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
        } else if (inNaturalCrown(cx, cy)) {
            anchors.push({
                x: cx,
                y: cy,
                z: cz,
                vx,
                vy,
                scale: depth >= 4 ? 0.68 : 0.86,
                depth,
                treeId,
                isTip: true
            });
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

    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const [px0, py0, s0] = projectWorldPoint(seg.x0, seg.y0, seg.z0);
        const [px1, py1, s1] = projectWorldPoint(seg.x1, seg.y1, seg.z1);
        const pr0 = Math.max(0.40, seg.r0 * s0);
        const pr1 = Math.max(0.38, seg.r1 * s1);
        const zAvg = (seg.z0 + seg.z1) * 0.5;
        const zFactor = clamp((zAvg + 140) / 280, 0, 1);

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

    // =========================================================================
    // 真 3D 体积叶簇生成与画家算法排序（按真实朝天受光与 z 深度着立体明暗）
    // =========================================================================
    const summerLeaves: LeafInstance[] = [];
    const autumnLeaves: LeafInstance[] = [];
    const springBuds: LeafInstance[] = [];

    for (let i = 0; i < anchors.length; i++) {
        const a = anchors[i];
        const [ax, ay, aScale] = projectWorldPoint(a.x, a.y, a.z);
        const [dvx, dvy] = projectWorldDir(a.vx, a.vy);
        const baseAng = Math.atan2(dvy, dvx);
        const baseZTone = clamp((a.z + 135) / 270, 0, 1);

        // Pass 1：盛夏外层浓密团簇
        const suCount = a.depth >= 4 ? 2 + Math.floor(rand() * 3) : 3 + Math.floor(rand() * 4);
        for (let k = 0; k < suCount; k++) {
            const spreadR = (0.28 + 0.74 * rand()) * (38 * a.scale * aScale);
            const rAng = rand() * Math.PI * 2;
            const lx = ax + Math.cos(rAng) * spreadR;
            const ly = ay + Math.sin(rAng) * spreadR;
            const lz = a.z + (rand() - 0.5) * 44;
            if (lx < 18 || ly < 18) continue;
            const edgeGuard = Math.min((size - 58 - lx) / 72, (size - 58 - ly) / 72);
            if (edgeGuard <= 0.06) continue;

            const leafSize = (10.8 + rand() * 8.4) * a.scale * aScale * Math.min(1, edgeGuard);
            const skyFace = clamp(((lx - ax) * skyX + (ly - ay) * skyY) / Math.max(1, 38 * a.scale), -1, 1) * 0.22;
            const rimBoost = (spreadR / Math.max(1, 38 * a.scale * aScale)) * 0.22 - 0.08;
            const tone = clamp(0.18 + baseZTone * 0.42 + skyFace + rimBoost + (rand() - 0.5) * 0.18, 0, 1);

            summerLeaves.push({
                x: lx,
                y: ly,
                z: lz,
                angle: baseAng + (rand() - 0.5) * 2.6,
                size: leafSize,
                prioByte: Math.round((0.20 + rand() * 0.22) * 255),
                hueByte: encodeToneByte(a.treeId, tone),
                treeId: a.treeId,
                isBud: false
            });
        }

        // Pass 2：夏秋主力全尺寸红枫/银杏叶簇（外梢迎风叶 0.44..0.60 先落，内膛背风全尺寸叶 0.60..0.78 最后滞留变枯再落，彻底避免与春芽重叠或缩小）
        const auCount = a.depth >= 4 ? 2 + Math.floor(rand() * 3) : 3 + Math.floor(rand() * 3);
        for (let k = 0; k < auCount; k++) {
            const spreadR = Math.pow(rand(), 0.78) * (30 * a.scale * aScale);
            const rAng = rand() * Math.PI * 2;
            const lx = ax + Math.cos(rAng) * spreadR;
            const ly = ay + Math.sin(rAng) * spreadR;
            const lz = a.z + (rand() - 0.5) * 36;
            if (lx < 18 || ly < 18) continue;
            const edgeGuard = Math.min((size - 58 - lx) / 72, (size - 58 - ly) / 72);
            if (edgeGuard <= 0.06) continue;

            const leafSize = (10.6 + rand() * 7.8) * a.scale * aScale * Math.min(1, edgeGuard);
            const skyFace = clamp(((lx - ax) * skyX + (ly - ay) * skyY) / Math.max(1, 30 * a.scale), -1, 1) * 0.24;
            const rimBoost = (spreadR / Math.max(1, 30 * a.scale * aScale)) * 0.24 - 0.08;
            const tone = clamp(0.20 + baseZTone * 0.44 + skyFace + rimBoost + (rand() - 0.5) * 0.18, 0, 1);
            const prio = a.isTip || a.depth >= 4
                ? 0.44 + rand() * 0.16
                : 0.48 + rand() * 0.30;

            autumnLeaves.push({
                x: lx,
                y: ly,
                z: lz,
                angle: baseAng + (rand() - 0.5) * 2.4,
                size: leafSize,
                prioByte: Math.round(prio * 255),
                hueByte: encodeToneByte(a.treeId, tone),
                treeId: a.treeId,
                isBud: false
            });
        }

        // Pass 3：早春专属枝梢嫩芽（独立编码在 0.88..1.00，仅由春季 budShow 激活，秋冬落叶期永不显露）
        if (a.depth >= 3 && (a.isTip || rand() < 0.22)) {
            const budCount = a.isTip ? 2 + Math.floor(rand() * 2) : 1 + Math.floor(rand() * 2);
            for (let k = 0; k < budCount; k++) {
                const spreadR = (3.5 + rand() * 12.0) * a.scale * aScale;
                const rAng = baseAng + (rand() - 0.5) * 1.9;
                const lx = ax + Math.cos(rAng) * spreadR;
                const ly = ay + Math.sin(rAng) * spreadR;
                const lz = a.z + (rand() - 0.5) * 16;
                if (lx < 16 || ly < 16) continue;
                const edgeGuard = Math.min((size - 50 - lx) / 62, (size - 50 - ly) / 62);
                if (edgeGuard <= 0.08) continue;

                const budSize = (10.5 + rand() * 6.0) * a.scale * aScale * Math.min(1, edgeGuard);
                const tone = clamp(0.32 + baseZTone * 0.48 + (rand() - 0.5) * 0.22, 0, 1);

                springBuds.push({
                    x: lx,
                    y: ly,
                    z: lz,
                    angle: rAng,
                    size: budSize,
                    prioByte: 255,
                    hueByte: encodeToneByte(a.treeId, tone),
                    treeId: a.treeId,
                    isBud: true
                });
            }
        }
    }

    const drawLeafPass = (list: LeafInstance[]): void => {
        list.sort((a, b) => a.z - b.z);
        for (let i = 0; i < list.length; i++) {
            const lf = list[i];
            leafPrioCtx.fillStyle = `rgb(${lf.prioByte},${lf.prioByte},${lf.prioByte})`;
            paintLeafShape(leafPrioCtx, lf.treeId, lf.x, lf.y, lf.angle, lf.size, lf.isBud);
            hueCtx.fillStyle = `rgb(${lf.hueByte},${lf.hueByte},${lf.hueByte})`;
            paintLeafShape(hueCtx, lf.treeId, lf.x, lf.y, lf.angle, lf.size, lf.isBud);
        }
    };

    drawLeafPass(summerLeaves);
    drawLeafPass(autumnLeaves);
    drawLeafPass(springBuds);

    const woodImg = woodCtx.getImageData(0, 0, size, size).data;
    const prioImg = leafPrioCtx.getImageData(0, 0, size, size).data;
    const hueImg = hueCtx.getImageData(0, 0, size, size).data;
    const snowImg = snowCtx.getImageData(0, 0, size, size).data;

    const total = size * size;
    const out = new Uint8Array(total * 4);
    for (let i = 0; i < total; i++) {
        const off = i * 4;
        const wood = woodImg[off + 3];
        const prio = prioImg[off];
        out[off] = wood;
        out[off + 1] = prio;
        out[off + 2] = prio > 4 || wood > 4 ? hueImg[off] : 128;
        out[off + 3] = snowImg[off + 3];
    }

    cachedTreeAtlas = out;
    return out;
}
