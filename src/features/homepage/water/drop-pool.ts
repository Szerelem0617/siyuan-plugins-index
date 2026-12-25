/**
 * water/drop-pool.ts
 *
 * 3D 湖平面点击涟漪波包环形缓冲（方案 B2：零 CPU 网格 PDE、零纹理上传、零 DOM 布局扫描）：
 * 将鼠标屏幕坐标按与片元着色器完全一致的相机射线 I 反投影到水平湖面 y = 0，
 * 输出至 WebGL uniform vec4 u_drops[MAX_DROPS]（xy = 3D 湖面落点, z = 经过秒数, w = 编码强度）。
 */

export const MAX_DROPS = 8;
export const DROP_LIFETIME_SEC = 3.8;

interface DropSlot {
    wx: number;
    wz: number;
    bornMs: number;
    strength: number;
    active: boolean;
}

/**
 * 将归一化屏幕坐标 (nx, ny) ∈ [0,1]² 按与 shaders.ts 严格同源的斜视相机射线投影至 y = 0 湖平面。
 */
export function screenToLakePos(nx: number, ny: number, aspect: number): [number, number] {
    const camY = -0.24 + (-0.82 - -0.24) * Math.pow(Math.max(ny, 0.0001), 0.95);
    const invNegY = 1.0 / -camY;
    return [(nx - 0.5) * aspect * 0.68 * invNegY, invNegY];
}

export class LakeDropPool {
    private readonly slots: DropSlot[];
    public readonly uniformData = new Float32Array(MAX_DROPS * 4);

    constructor() {
        this.slots = Array.from({ length: MAX_DROPS }, () => ({
            wx: 0,
            wz: 0,
            bornMs: 0,
            strength: 0,
            active: false
        }));
        this.clear();
    }

    public spawn(nx: number, ny: number, aspect: number, nowMs: number): void {
        const [wx, wz] = screenToLakePos(nx, ny, aspect);
        // 优先复用空闲槽；若 8 个均活跃则回收最老（振幅已最弱）的槽位
        let target = this.slots[0];
        for (let i = 0; i < MAX_DROPS; i++) {
            const s = this.slots[i];
            if (!s.active) {
                target = s;
                break;
            }
            if (s.bornMs < target.bornMs) {
                target = s;
            }
        }
        target.wx = wx;
        target.wz = wz;
        target.bornMs = nowMs;
        target.strength = 0.88 + Math.random() * 0.24;
        target.active = true;
    }

    public clear(): void {
        for (let i = 0; i < MAX_DROPS; i++) {
            this.slots[i].active = false;
            const off = i * 4;
            this.uniformData[off] = 0;
            this.uniformData[off + 1] = 0;
            this.uniformData[off + 2] = -1;
            this.uniformData[off + 3] = 0;
        }
    }

    /**
     * 更新所有活跃波包年龄并打包为 Float32Array；返回当前是否仍有活跃波纹（false 时主循环自动降频至平静低功耗态）。
     */
    public sync(nowMs: number): boolean {
        let anyActive = false;
        const buf = this.uniformData;
        for (let i = 0; i < MAX_DROPS; i++) {
            const s = this.slots[i];
            const off = i * 4;
            if (!s.active) {
                buf[off + 2] = -1;
                continue;
            }
            const age = (nowMs - s.bornMs) / 1000;
            if (age < 0 || age >= DROP_LIFETIME_SEC) {
                s.active = false;
                buf[off + 2] = -1;
                buf[off + 3] = 0;
                continue;
            }
            buf[off] = s.wx;
            buf[off + 1] = s.wz;
            buf[off + 2] = age;
            buf[off + 3] = s.strength;
            anyActive = true;
        }
        return anyActive;
    }
}
