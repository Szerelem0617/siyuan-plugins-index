/**
 * water/wave-sim.ts
 *
 * 8 邻域各向同性二维波动方程引擎 + 圆角矩形 Robin 阻尼反射边界 + 逐点局部粘滞消融与精确零偏法线打包。
 */

import { smoothstep } from "./sky-model";

const SIM_BASE_W = 256;
const WAVE_DAMPING = 0.974;
// Robin 阻尼边界：约保留 48% 反射振幅，1~2 次清晰反弹后优雅收束
const WALL_REFLECT = 0.76;
const BOUNDARY_DAMPING = 0.85;
// 局部微弱波纹自然粘滞衰减阈值：低于该值的单个网格位置会就地平滑消融至 0，不影响屏幕其他位置的波纹
const LOCAL_VISCOUS_KNEE = 0.015;
const LOCAL_CELL_EPS = 0.00022;

export const SLEEP_PEAK_AMPLITUDE = 0.00038;

export interface ObstacleBox {
    left: number;
    top: number;
    width: number;
    height: number;
    radius: number;
}

function encodeWaveSlopeByte(val: number): number {
    const c = Math.max(-1, Math.min(1, val));
    const s = (1.65 * c) / (0.65 + Math.abs(c));
    return 128 + Math.round(s * 127);
}

export class WaveSimulation {
    public width = 0;
    public height = 0;
    public pixels = new Uint8Array(0);
    public textureDirty = true;

    private h1 = new Float32Array(0);
    private h2 = new Float32Array(0);
    private obstacleMask = new Uint8Array(0);

    /**
     * 按宿主页尺寸同步模拟网格（严格保持正方形单元，宽屏/窄分屏均确保水波呈正圆）。
     */
    public resize(hostW: number, hostH: number): boolean {
        let nextW = SIM_BASE_W;
        let nextH = Math.round((SIM_BASE_W * hostH) / hostW);
        if (nextH > 240) {
            nextH = 240;
            nextW = Math.max(96, Math.round((240 * hostW) / hostH));
        } else if (nextH < 96) {
            nextH = 96;
        }
        if (nextW === this.width && nextH === this.height) return false;

        this.width = nextW;
        this.height = nextH;
        const total = nextW * nextH;
        this.h1 = new Float32Array(total);
        this.h2 = new Float32Array(total);
        this.obstacleMask = new Uint8Array(total);
        this.pixels = new Uint8Array(total * 4);
        this.packNeutral();
        return true;
    }

    public clear(): void {
        this.h1.fill(0);
        this.h2.fill(0);
        this.packNeutral();
    }

    public packNeutral(): void {
        const px = this.pixels;
        for (let i = 0; i < px.length; i += 4) {
            px[i] = 128;
            px[i + 1] = 128;
            px[i + 2] = 128;
            px[i + 3] = 255;
        }
        this.textureDirty = true;
    }

    /**
     * 按真实圆角矩形轮廓栅格化主页实体卡片与搜索框，供波动方程做 Robin 阻尼反射。
     */
    public rasterizeObstacles(hostW: number, hostH: number, obstacles: readonly ObstacleBox[]): void {
        if (this.width <= 0 || this.height <= 0 || hostW <= 0 || hostH <= 0) return;
        const sw = this.width;
        const sh = this.height;
        const mask = this.obstacleMask;
        mask.fill(0);

        const scaleX = sw / hostW;
        const scaleY = sh / hostH;
        const invScaleX = hostW / sw;
        const invScaleY = hostH / sh;

        for (const box of obstacles) {
            const rad = Math.min(box.radius, box.width * 0.5, box.height * 0.5);
            const rad2 = rad * rad;
            const cx = box.left + box.width * 0.5;
            const cy = box.top + box.height * 0.5;
            const hx = Math.max(0, box.width * 0.5 - rad);
            const hy = Math.max(0, box.height * 0.5 - rad);

            const x0 = Math.max(0, Math.floor(box.left * scaleX));
            const x1 = Math.min(sw - 1, Math.ceil((box.left + box.width) * scaleX));
            const y0 = Math.max(0, Math.floor(box.top * scaleY));
            const y1 = Math.min(sh - 1, Math.ceil((box.top + box.height) * scaleY));

            for (let y = y0; y <= y1; y++) {
                const py = (y + 0.5) * invScaleY;
                const qy = Math.abs(py - cy) - hy;
                const row = y * sw;
                for (let x = x0; x <= x1; x++) {
                    const px = (x + 0.5) * invScaleX;
                    const qx = Math.abs(px - cx) - hx;
                    if (qx > rad || qy > rad) continue;
                    if (qx > 0 && qy > 0 && qx * qx + qy * qy > rad2) continue;
                    const idx = row + x;
                    mask[idx] = 1;
                    this.h1[idx] = 0;
                    this.h2[idx] = 0;
                }
            }
        }
    }

    public isObstacleAtGrid(gx: number, gy: number): boolean {
        if (this.width <= 0 || this.height <= 0) return false;
        const x = Math.max(0, Math.min(this.width - 1, Math.round(gx)));
        const y = Math.max(0, Math.min(this.height - 1, Math.round(gy)));
        return this.obstacleMask[y * this.width + x] === 1;
    }

    public dropImpulse(cx: number, cy: number, strength: number, radius: number): void {
        const sw = this.width;
        const sh = this.height;
        const mask = this.obstacleMask;
        const rOuter = Math.ceil(radius * 1.45);
        const x0 = Math.max(0, Math.floor(cx - rOuter));
        const x1 = Math.min(sw - 1, Math.ceil(cx + rOuter));
        const y0 = Math.max(0, Math.floor(cy - rOuter));
        const y1 = Math.min(sh - 1, Math.ceil(cy + rOuter));

        for (let y = y0; y <= y1; y++) {
            const dy = y - cy;
            const row = y * sw;
            for (let x = x0; x <= x1; x++) {
                const idx = row + x;
                if (mask[idx] === 1) continue;
                const dx = x - cx;
                const d = Math.hypot(dx, dy) / radius;
                if (d >= 1.45) continue;
                const profile = d < 1.0
                    ? 0.5 * (1.0 + Math.cos(Math.PI * d))
                    : -0.24 * Math.sin((Math.PI * (d - 1.0)) / 0.45);
                const next = this.h1[idx] + strength * profile;
                this.h1[idx] = Math.max(-1.25, Math.min(1.25, next));
            }
        }
    }

    /**
     * 推进一步 8 邻域二维波动方程 + Robin 阻尼反射边界，返回当前全屏最大振幅。
     */
    public step(): number {
        const sw = this.width;
        const sh = this.height;
        const h1 = this.h1;
        const h2 = this.h2;
        const mask = this.obstacleMask;
        let maxAmp = 0;

        // 1. 内部区域快路径（占 98% 网格）
        for (let y = 1; y < sh - 1; y++) {
            const row = y * sw;
            const rowUp = row - sw;
            const rowDn = row + sw;
            for (let x = 1; x < sw - 1; x++) {
                const i = row + x;
                if (mask[i] === 1) {
                    h2[i] = 0;
                    continue;
                }
                const iL = i - 1;
                const iR = i + 1;
                const iU = rowUp + x;
                const iD = rowDn + x;
                const iUL = iU - 1;
                const iUR = iU + 1;
                const iDL = iD - 1;
                const iDR = iD + 1;

                let val: number;
                if ((mask[iL] | mask[iR] | mask[iU] | mask[iD] | mask[iUL] | mask[iUR] | mask[iDL] | mask[iDR]) === 0) {
                    const avg = 0.20 * (h1[iL] + h1[iR] + h1[iU] + h1[iD]) + 0.05 * (h1[iUL] + h1[iUR] + h1[iDL] + h1[iDR]);
                    val = (avg * 2.0 - h2[i]) * WAVE_DAMPING;
                } else {
                    const wallVal = h1[i] * WALL_REFLECT;
                    const avg =
                        0.20 * (
                            (mask[iL] ? wallVal : h1[iL]) +
                            (mask[iR] ? wallVal : h1[iR]) +
                            (mask[iU] ? wallVal : h1[iU]) +
                            (mask[iD] ? wallVal : h1[iD])
                        ) +
                        0.05 * (
                            (mask[iUL] ? wallVal : h1[iUL]) +
                            (mask[iUR] ? wallVal : h1[iUR]) +
                            (mask[iDL] ? wallVal : h1[iDL]) +
                            (mask[iDR] ? wallVal : h1[iDR])
                        );
                    val = (avg * 2.0 - h2[i]) * BOUNDARY_DAMPING;
                }
                let a = val < 0 ? -val : val;
                if (a < LOCAL_VISCOUS_KNEE) {
                    const prevA = h1[i] < 0 ? -h1[i] : h1[i];
                    if (a < LOCAL_CELL_EPS && prevA < LOCAL_CELL_EPS) {
                        val = 0;
                        a = 0;
                    } else {
                        val *= 0.935 + 0.065 * (a / LOCAL_VISCOUS_KNEE);
                        a = val < 0 ? -val : val;
                    }
                }
                h2[i] = val;
                if (a > maxAmp) maxAmp = a;
            }
        }

        // 2. 四周边框（Robin 阻尼反射）
        for (let y = 0; y < sh; y++) {
            const row = y * sw;
            const rowUp = (y > 0 ? y - 1 : 0) * sw;
            const rowDn = (y < sh - 1 ? y + 1 : sh - 1) * sw;
            const stepX = (y === 0 || y === sh - 1) ? 1 : sw - 1;
            for (let x = 0; x < sw; x += stepX) {
                const i = row + x;
                if (mask[i] === 1) {
                    h2[i] = 0;
                    continue;
                }
                const wallVal = h1[i] * WALL_REFLECT;
                const xL = x > 0 ? x - 1 : 0;
                const xR = x < sw - 1 ? x + 1 : sw - 1;
                const wL = x === 0 || mask[row + xL] === 1;
                const wR = x === sw - 1 || mask[row + xR] === 1;
                const wU = y === 0 || mask[rowUp + x] === 1;
                const wD = y === sh - 1 || mask[rowDn + x] === 1;
                const avg =
                    0.20 * (
                        (wL ? wallVal : h1[row + xL]) +
                        (wR ? wallVal : h1[row + xR]) +
                        (wU ? wallVal : h1[rowUp + x]) +
                        (wD ? wallVal : h1[rowDn + x])
                    ) +
                    0.05 * (
                        (x === 0 || y === 0 || mask[rowUp + xL] === 1 ? wallVal : h1[rowUp + xL]) +
                        (x === sw - 1 || y === 0 || mask[rowUp + xR] === 1 ? wallVal : h1[rowUp + xR]) +
                        (x === 0 || y === sh - 1 || mask[rowDn + xL] === 1 ? wallVal : h1[rowDn + xL]) +
                        (x === sw - 1 || y === sh - 1 || mask[rowDn + xR] === 1 ? wallVal : h1[rowDn + xR])
                    );
                let val = (avg * 2.0 - h2[i]) * BOUNDARY_DAMPING;
                let a = val < 0 ? -val : val;
                if (a < LOCAL_VISCOUS_KNEE) {
                    const prevA = h1[i] < 0 ? -h1[i] : h1[i];
                    if (a < LOCAL_CELL_EPS && prevA < LOCAL_CELL_EPS) {
                        val = 0;
                        a = 0;
                    } else {
                        val *= 0.935 + 0.065 * (a / LOCAL_VISCOUS_KNEE);
                        a = val < 0 ? -val : val;
                    }
                }
                h2[i] = val;
                if (a > maxAmp) maxAmp = a;
            }
        }

        this.h1 = h2;
        this.h2 = h1;
        return maxAmp;
    }

    /**
     * 将当前高度场梯度与高度打包至 RGBA8 纹理缓冲（以精确 128 为零点并逐点柔膝淡出，彻底杜绝全局瞬跳）。
     */
    public packNormals(): void {
        const sw = this.width;
        const sh = this.height;
        const h = this.h1;
        const mask = this.obstacleMask;
        const px = this.pixels;
        const normalGain = 2.20;

        for (let y = 0; y < sh; y++) {
            const row = y * sw;
            const rowU = (y > 0 ? y - 1 : 0) * sw;
            const rowD = (y < sh - 1 ? y + 1 : sh - 1) * sw;
            for (let x = 0; x < sw; x++) {
                const i = row + x;
                const off = i * 4;
                if (mask[i] === 1) {
                    px[off] = 128;
                    px[off + 1] = 128;
                    px[off + 2] = 128;
                    continue;
                }
                const hc = h[i];
                const xl = x > 0 ? x - 1 : 0;
                const xr = x < sw - 1 ? x + 1 : sw - 1;
                const hL = mask[row + xl] ? hc : h[row + xl];
                const hR = mask[row + xr] ? hc : h[row + xr];
                const hU = mask[rowU + x] ? hc : h[rowU + x];
                const hD = mask[rowD + x] ? hc : h[rowD + x];
                if (hc === 0 && hL === 0 && hR === 0 && hU === 0 && hD === 0) {
                    px[off] = 128;
                    px[off + 1] = 128;
                    px[off + 2] = 128;
                    continue;
                }
                const nx = (hL - hR) * normalGain;
                const ny = (hU - hD) * normalGain;
                const localMag = Math.max(Math.abs(hc), Math.abs(nx), Math.abs(ny));
                const fade = smoothstep(0.0012, 0.011, localMag);
                if (fade <= 0) {
                    px[off] = 128;
                    px[off + 1] = 128;
                    px[off + 2] = 128;
                    continue;
                }
                const hv = Math.max(-1, Math.min(1, hc)) * fade;
                px[off] = encodeWaveSlopeByte(nx * fade);
                px[off + 1] = encodeWaveSlopeByte(ny * fade);
                px[off + 2] = 128 + Math.round(hv * 127);
            }
        }
        this.textureDirty = true;
    }
}
