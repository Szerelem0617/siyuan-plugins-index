/**
 * water/noise-atlas.ts
 *
 * 模块级一次性预烘焙 256×256 无缝 RGBA Perlin-Worley 噪声图集（0KB 磁盘体积，~6ms 内存构建）：
 * - R: Horizon 式 Perlin-Worley 宏观蓬松积云团块
 * - G: 中频平滑反向 Worley FBM（6 / 12 / 24 蓬松鼓包）
 * - B: 高频反向 Worley 细绒侵蚀（12 / 24 羽毛边缘雕刻）
 * - A: 平滑无缝 Perlin FBM（3 / 6 / 12 气流扭曲、高空卷云与猫爪阵风场）
 */

export const NOISE_ATLAS_SIZE = 256;

let cachedCloudAtlas: Uint8Array | null = null;

function hash2Int(x: number, y: number, seed: number): number {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function fade5(t: number): number {
    return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * 预计算周期无缝 2D Value-Perlin 噪声（行不变分量外提，显著降低初始化耗时）。
 */
function buildTileablePerlinGrid(size: number, period: number, seed: number): Float32Array {
    const out = new Float32Array(size * size);
    const scale = period / size;
    const xiArr = new Int32Array(size);
    const x1Arr = new Int32Array(size);
    const xfArr = new Float32Array(size);
    for (let x = 0; x < size; x++) {
        const fx = x * scale;
        const xi = Math.floor(fx);
        const x0 = xi % period;
        xiArr[x] = x0;
        x1Arr[x] = x0 + 1 === period ? 0 : x0 + 1;
        xfArr[x] = fade5(fx - xi);
    }

    for (let y = 0; y < size; y++) {
        const fy = y * scale;
        const yi = Math.floor(fy);
        const y0 = yi % period;
        const y1 = y0 + 1 === period ? 0 : y0 + 1;
        const yf = fade5(fy - yi);
        const rowOff = y * size;
        for (let x = 0; x < size; x++) {
            const x0 = xiArr[x];
            const x1 = x1Arr[x];
            const xf = xfArr[x];
            const n00 = hash2Int(x0, y0, seed);
            const n10 = hash2Int(x1, y0, seed);
            const n01 = hash2Int(x0, y1, seed);
            const n11 = hash2Int(x1, y1, seed);
            const nx0 = n00 + (n10 - n00) * xf;
            const nx1 = n01 + (n11 - n01) * xf;
            out[rowOff + x] = nx0 + (nx1 - nx0) * yf;
        }
    }
    return out;
}

/**
 * 周期无缝 2D 平滑反向 Worley 噪声（三次圆顶衰减，保留蓬松云丘且彻底消除蜂窝棱线）。
 */
function buildTileableInvWorleyGrid(size: number, cells: number, seed: number): Float32Array {
    const ptsX = new Float32Array(cells * cells);
    const ptsY = new Float32Array(cells * cells);
    for (let cy = 0; cy < cells; cy++) {
        for (let cx = 0; cx < cells; cx++) {
            const idx = cy * cells + cx;
            ptsX[idx] = 0.14 + hash2Int(cx, cy, seed) * 0.72;
            ptsY[idx] = 0.14 + hash2Int(cx, cy, seed + 101) * 0.72;
        }
    }

    const out = new Float32Array(size * size);
    const invSize = cells / size;
    for (let y = 0; y < size; y++) {
        const fy = y * invSize;
        const gy = Math.floor(fy);
        const rowOff = y * size;
        for (let x = 0; x < size; x++) {
            const fx = x * invSize;
            const gx = Math.floor(fx);
            let minD2 = 9.0;
            for (let oy = -1; oy <= 1; oy++) {
                const ny = gy + oy;
                const wy = ny < 0 ? ny + cells : ny >= cells ? ny - cells : ny;
                const wyRow = wy * cells;
                for (let ox = -1; ox <= 1; ox++) {
                    const nx = gx + ox;
                    const wx = nx < 0 ? nx + cells : nx >= cells ? nx - cells : nx;
                    const pIdx = wyRow + wx;
                    const dx = (nx + ptsX[pIdx]) - fx;
                    const dy = (ny + ptsY[pIdx]) - fy;
                    const d2 = dx * dx + dy * dy;
                    if (d2 < minD2) minD2 = d2;
                }
            }
            const d = Math.min(1.0, Math.sqrt(minD2));
            out[rowOff + x] = 1.0 - d * d * (3.0 - 2.0 * d);
        }
    }
    return out;
}

export function getOrBuildCloudAtlas(): Uint8Array {
    if (cachedCloudAtlas) return cachedCloudAtlas;
    const size = NOISE_ATLAS_SIZE;
    const total = size * size;

    const w4 = buildTileableInvWorleyGrid(size, 4, 11);
    const w6 = buildTileableInvWorleyGrid(size, 6, 23);
    const w8 = buildTileableInvWorleyGrid(size, 8, 37);
    const w12 = buildTileableInvWorleyGrid(size, 12, 53);
    const w24 = buildTileableInvWorleyGrid(size, 24, 71);

    const p3 = buildTileablePerlinGrid(size, 3, 257);
    const p4 = buildTileablePerlinGrid(size, 4, 131);
    const p6 = buildTileablePerlinGrid(size, 6, 307);
    const p8 = buildTileablePerlinGrid(size, 8, 173);
    const p12 = buildTileablePerlinGrid(size, 12, 353);
    const p16 = buildTileablePerlinGrid(size, 16, 211);

    const data = new Uint8Array(total * 4);
    for (let i = 0; i < total; i++) {
        const off = i * 4;
        const pMacro = p4[i] * 0.56 + p8[i] * 0.29 + p16[i] * 0.15;
        const pSmooth = p3[i] * 0.58 + p6[i] * 0.28 + p12[i] * 0.14;

        const worleyMacro = w4[i] * 0.62 + w8[i] * 0.26 + w12[i] * 0.12;
        const worleyMed = w6[i] * 0.62 + w12[i] * 0.26 + w24[i] * 0.12;
        const worleyFine = w12[i] * 0.64 + w24[i] * 0.36;

        const lo = -(1.0 - worleyMacro) * 0.72;
        const pw = Math.max(0, Math.min(1, (pMacro - lo) / (1.0 - lo)));

        data[off] = Math.round(pw * 255);
        data[off + 1] = Math.round(Math.max(0, Math.min(1, worleyMed)) * 255);
        data[off + 2] = Math.round(Math.max(0, Math.min(1, worleyFine)) * 255);
        data[off + 3] = Math.round(Math.max(0, Math.min(1, pSmooth)) * 255);
    }

    cachedCloudAtlas = data;
    return data;
}
