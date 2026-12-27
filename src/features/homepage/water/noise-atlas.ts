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

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
    const t = clamp01((x - e0) / (e1 - e0));
    return t * t * (3 - 2 * t);
}

function remap01(v: number, lo: number, hi: number): number {
    return clamp01((v - lo) / (hi - lo));
}

function sampleAtlasRGBA(atlas: Uint8Array, u: number, v: number, out: Float32Array): void {
    const size = NOISE_ATLAS_SIZE;
    const mask = size - 1;
    // 对齐 GL_LINEAR + GL_REPEAT 采样中心（u * size - 0.5）
    const fx = u * size - 0.5;
    const fy = v * size - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const ix0 = x0 & mask;
    const iy0 = y0 & mask;
    const ix1 = (ix0 + 1) & mask;
    const iy1 = (iy0 + 1) & mask;

    const o00 = (iy0 * size + ix0) * 4;
    const o10 = (iy0 * size + ix1) * 4;
    const o01 = (iy1 * size + ix0) * 4;
    const o11 = (iy1 * size + ix1) * 4;

    const w00 = (1 - tx) * (1 - ty) / 255;
    const w10 = tx * (1 - ty) / 255;
    const w01 = (1 - tx) * ty / 255;
    const w11 = tx * ty / 255;

    out[0] = atlas[o00] * w00 + atlas[o10] * w10 + atlas[o01] * w01 + atlas[o11] * w11;
    out[1] = atlas[o00 + 1] * w00 + atlas[o10 + 1] * w10 + atlas[o01 + 1] * w01 + atlas[o11 + 1] * w11;
    out[2] = atlas[o00 + 2] * w00 + atlas[o10 + 2] * w10 + atlas[o01 + 2] * w01 + atlas[o11 + 2] * w11;
    out[3] = atlas[o00 + 3] * w00 + atlas[o10 + 3] * w10 + atlas[o01 + 3] * w01 + atlas[o11 + 3] * w11;
}

const tmpMacro = new Float32Array(4);
const tmpBillow = new Float32Array(4);
const tmpErode = new Float32Array(4);

/**
 * 与着色器 sampleCumulusField + evalBodyCloudOcclusion 数学 100% 等价的 CPU 单次评估：
 * 每帧仅计算 1 次（< 0.005ms），直接为 GPU 省去全屏每像素 12~24 次 texture2D 采样。
 */
export function evalBodyCloudOcclusionCPU(
    bodyDir: readonly [number, number, number],
    coverage: number,
    windX: number,
    windY: number
): number {
    if (coverage <= 0.03) return 0;
    const atlas = getOrBuildCloudAtlas();
    const invBy = 1.0 / (Math.max(bodyDir[1], 0.04) + 0.14);
    const pBotX = bodyDir[0] * invBy * 0.98;
    const pBotZ = bodyDir[2] * invBy * 0.98;
    const pTopX = bodyDir[0] * invBy * 1.22;
    const pTopZ = bodyDir[2] * invBy * 1.22;

    let trans = 1.0;
    const OCC_STEPS = 4;
    for (let i = 0; i < OCC_STEPS; i++) {
        const fi = (i + 0.5) / OCC_STEPS;
        const skyX = pBotX + (pTopX - pBotX) * fi;
        const skyZ = pBotZ + (pTopZ - pBotZ) * fi;

        const macroU = skyX * 0.26 + windX + fi * 0.018;
        const macroV = skyZ * 0.26 + windY - fi * 0.008;
        sampleAtlasRGBA(atlas, macroU, macroV, tmpMacro);

        const macroBase = tmpMacro[3] * 0.52 + tmpMacro[0] * 0.25;
        const baseCut = 1.0 - coverage + fi * 0.16;
        if (macroBase + 0.23 <= baseCut - 0.06) continue;

        const warpX = (tmpMacro[3] - 0.5) * 0.32;
        const warpZ = (tmpMacro[0] - 0.5) * 0.32;
        const billowU = (skyX + warpX) * 0.62 + windX * 1.35 + fi * 0.030;
        const billowV = (skyZ + warpZ) * 0.62 + windY * 1.35 - fi * 0.016;
        sampleAtlasRGBA(atlas, billowU, billowV, tmpBillow);

        const island = macroBase + tmpBillow[1] * 0.23;
        const baseShape = remap01(island, baseCut - 0.06, baseCut + 0.24);
        if (baseShape <= 0.002) continue;

        const erodeU = (skyX + warpX * 0.68) * 1.72 + windX * 1.90 - fi * 0.036;
        const erodeV = (skyZ + warpZ * 0.68) * 1.72 + windY * 1.90 + fi * 0.026;
        sampleAtlasRGBA(atlas, erodeU, erodeV, tmpErode);
        const finePuff = tmpErode[2] * 0.56 + tmpErode[3] * 0.44;

        const heightEnv = smoothstep(0.0, 0.20, fi) * smoothstep(1.06, 0.58, fi);
        const edgeErode = (1.0 - finePuff) * (0.45 + (0.24 - 0.45) * fi) * (1.0 - baseShape * 0.58);
        const dens = remap01(baseShape - edgeErode, 0.04, 0.52) * heightEnv;
        if (dens > 0.004) {
            const stepA = 1.0 - Math.exp(-dens * 2.22);
            trans *= 1.0 - stepA;
            if (trans < 0.03) break;
        }
    }
    return clamp01(1.0 - trans);
}
