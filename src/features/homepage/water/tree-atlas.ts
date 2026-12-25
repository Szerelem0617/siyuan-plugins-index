/**
 * water/tree-atlas.ts
 *
 * 0KB 磁盘体积的过程化 512×512 临水悬枝古树图集（模块级一次性 Canvas2D 预烘焙，耗时 ~10ms）：
 * 专为主页左上角留白湖面构图设计（如京都临水红枫 / 春樱 / 寒冬疏枝），采用确定性伪随机种子保证每次构图舒展雅致：
 * - R 通道：树干、曲折悬枝与三级书法感细梢的不透明度轮廓
 * - G 通道：精细五裂枫叶/花簇形态叶片密度（保留自然枝间留白透光）
 * - B 通道：逐叶簇色相与受光层次（秋：绯红枫叶↔鎏金银杏；春：樱粉↔嫩芽绿；夏：深翠↔透光青金）
 * - A 通道：叶片落叶/萌芽阈值（0.16..0.98，保证夏浓荫、春秋疏朗透气、冬自然落尽露出疏枝）
 */

export const TREE_ATLAS_SIZE = 512;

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

interface LeafAnchor {
    x: number;
    y: number;
    angle: number;
    scale: number;
    hueBias: number;
    depth: number;
}

/**
 * 在辅助画布上绘制单枚精致五裂掌状枫叶/花簇剪影（绝非呆板圆点）。
 */
function drawMapleLeafBlade(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, size: number): void {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.beginPath();
    // 5 瓣细长掌状枫叶轮廓（中央主裂片最长、两侧对称舒展）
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
        const aL = a - 0.22;
        const aR = a + 0.22;
        ctx.quadraticCurveTo(Math.cos(aL) * r * 0.56, Math.sin(aL) * r * 0.56, Math.cos(a) * r, Math.sin(a) * r);
        ctx.quadraticCurveTo(Math.cos(aR) * r * 0.52, Math.sin(aR) * r * 0.52, Math.cos(a + 0.30) * r * 0.24, Math.sin(a + 0.30) * r * 0.24);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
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

export function getOrBuildTreeAtlas(): Uint8Array {
    if (cachedTreeAtlas) return cachedTreeAtlas;

    const size = TREE_ATLAS_SIZE;
    const rand = createPrng(20261225);

    // 4 个独立离屏层（互不串色、无预乘暗边，烘焙完立即释放给 GC）：
    // woodCtx: 树枝轮廓 (R)
    // leafCtx: 叶片密度 (G)
    // hueCtx: 叶片纯色相/受光层次 (B，不透明绘制杜绝半透边缘向 0 发黑)
    // threshCtx: 叶片四季丰满度/落叶阈值 (A)
    const [, woodCtx] = makeLayerCanvas(size);
    const [, leafCtx] = makeLayerCanvas(size);
    const [, hueCtx] = makeLayerCanvas(size);
    const [, threshCtx] = makeLayerCanvas(size);

    woodCtx.lineCap = "round";
    woodCtx.lineJoin = "round";

    const anchors: LeafAnchor[] = [];

    function drawBranch(
        x: number,
        y: number,
        angle: number,
        length: number,
        width: number,
        depth: number,
        hueSeed: number
    ): void {
        const steps = depth === 0 ? 7 : depth === 1 ? 5 : 4;
        const segLen = length / steps;
        let cx = x;
        let cy = y;
        let curAng = angle;

        for (let s = 0; s < steps; s++) {
            const t1 = (s + 1) / steps;
            // 自然微曲 + 外梢轻微重力垂弧
            curAng += (rand() - 0.48) * (depth <= 1 ? 0.15 : 0.26) + (depth >= 2 ? 0.042 : 0.014);
            const nx = cx + Math.cos(curAng) * segLen;
            const ny = cy + Math.sin(curAng) * segLen;
            const segW = Math.max(0.9, width * (1 - 0.34 * t1));

            woodCtx.strokeStyle = "#ffffff";
            woodCtx.lineWidth = segW;
            woodCtx.beginPath();
            woodCtx.moveTo(cx, cy);
            woodCtx.lineTo(nx, ny);
            woodCtx.stroke();

            // 在中段节点处分生侧枝（保持临水悬枝的自然非对称美感）
            if (depth < 3 && s >= 1 && s < steps - 1 && rand() < (depth === 0 ? 0.88 : depth === 1 ? 0.74 : 0.54)) {
                const side = (s + depth) % 2 === 0 ? 1 : -1;
                const branchAng = curAng + side * (0.34 + rand() * 0.34);
                const subHue = Math.max(0, Math.min(1, hueSeed + (rand() - 0.5) * 0.30));
                drawBranch(
                    nx,
                    ny,
                    branchAng,
                    length * (0.56 + rand() * 0.20),
                    segW * 0.65,
                    depth + 1,
                    subHue
                );
            }

            if (depth >= 2 && (s >= 1 || depth >= 3) && nx > 10 && ny > 8 && nx < size - 28 && ny < size - 28) {
                anchors.push({
                    x: nx,
                    y: ny,
                    angle: curAng,
                    scale: depth === 2 ? 1.0 : 0.82,
                    hueBias: Math.max(0, Math.min(1, hueSeed + (rand() - 0.5) * 0.22)),
                    depth: 0.35 + 0.65 * t1
                });
            }

            cx = nx;
            cy = ny;
        }

        if (depth < 3 && cx < size - 52 && cy < size - 52) {
            const spread = 0.26 + rand() * 0.22;
            drawBranch(cx, cy, curAng - spread, length * (0.58 + rand() * 0.14), width * 0.58, depth + 1, Math.max(0, Math.min(1, hueSeed - 0.10)));
            drawBranch(cx, cy, curAng + spread * 0.92, length * (0.52 + rand() * 0.16), width * 0.54, depth + 1, Math.max(0, Math.min(1, hueSeed + 0.12)));
        } else if (cx > 10 && cy > 8 && cx < size - 24 && cy < size - 24) {
            anchors.push({
                x: cx,
                y: cy,
                angle: curAng,
                scale: 0.92,
                hueBias: hueSeed,
                depth: 0.92
            });
        }
    }

    // 精心构图的 3 组左上角临水悬枝（充分利用 512×512 细节，并在右/下缘留白舒展收梢）：
    drawBranch(-14, 16, 0.28, 206, 14.5, 0, 0.56);
    drawBranch(38, -16, 0.20, 188, 10.5, 0, 0.80);
    drawBranch(-16, 92, 0.66, 174, 11.2, 0, 0.24);

    // 绘制精致五裂枫叶/花叶簇
    for (let i = 0; i < anchors.length; i++) {
        const a = anchors[i];
        const leafCount = 7 + Math.floor(rand() * 5);
        for (let k = 0; k < leafCount; k++) {
            const rDist = Math.pow(rand(), 0.72) * (27 * a.scale);
            const rAng = rand() * Math.PI * 2;
            const lx = a.x + Math.cos(rAng) * rDist;
            const ly = a.y + Math.sin(rAng) * rDist;
            const edgeGuard = Math.min((size - 16 - lx) / 38, (size - 16 - ly) / 38);
            if (edgeGuard <= 0.05) continue;

            const leafSize = (7.2 + rand() * 6.2) * a.scale * Math.min(1, edgeGuard);
            const bladeAng = a.angle + (rand() - 0.5) * 2.4;

            const alpha = (0.62 + 0.34 * rand()) * Math.min(1, edgeGuard);
            leafCtx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
            drawMapleLeafBlade(leafCtx, lx, ly, bladeAng, leafSize);

            const hueByte = Math.round(Math.max(0, Math.min(1, a.hueBias + (rand() - 0.5) * 0.24 + (k / leafCount) * 0.14)) * 255);
            hueCtx.fillStyle = `rgb(${hueByte}, ${hueByte}, ${hueByte})`;
            drawMapleLeafBlade(hueCtx, lx, ly, bladeAng, leafSize);

            const threshVal = Math.max(0.16, Math.min(0.98, 0.20 + 0.76 * (rDist / Math.max(1, 27 * a.scale)) * 0.55 + rand() * 0.45));
            const tb = Math.round(threshVal * 255);
            threshCtx.fillStyle = `rgb(${tb}, ${tb}, ${tb})`;
            drawMapleLeafBlade(threshCtx, lx, ly, bladeAng, leafSize);
        }
    }

    const woodImg = woodCtx.getImageData(0, 0, size, size).data;
    const leafImg = leafCtx.getImageData(0, 0, size, size).data;
    const hueImg = hueCtx.getImageData(0, 0, size, size).data;
    const threshImg = threshCtx.getImageData(0, 0, size, size).data;

    const total = size * size;
    const out = new Uint8Array(total * 4);
    for (let i = 0; i < total; i++) {
        const off = i * 4;
        const leafA = leafImg[off + 3];
        out[off] = woodImg[off + 3];
        out[off + 1] = leafA;
        out[off + 2] = leafA > 4 ? hueImg[off] : 128;
        out[off + 3] = leafA > 4 ? threshImg[off] : 255;
    }

    cachedTreeAtlas = out;
    return out;
}
