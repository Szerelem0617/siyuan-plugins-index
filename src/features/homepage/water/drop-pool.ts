/**
 * water/drop-pool.ts
 *
 * 3D 湖平面点击涟漪波包环形缓冲（方案 B2：零 CPU 网格 PDE、零纹理上传、零 DOM 布局扫描）：
 * 直接记录归一化屏幕落点 (nx, ny)，由片元着色器按柱面斜视湖面（严格水平无边角歪斜、远小扁近大宽）实时展开色散波群。
 */

export const MAX_DROPS = 8;
export const DROP_LIFETIME_SEC = 3.6;

interface DropSlot {
    nx: number;
    ny: number;
    bornMs: number;
    strength: number;
    active: boolean;
}

export class LakeDropPool {
    private readonly slots: DropSlot[];
    public readonly uniformData = new Float32Array(MAX_DROPS * 4);

    constructor() {
        this.slots = Array.from({ length: MAX_DROPS }, () => ({
            nx: 0,
            ny: 0,
            bornMs: 0,
            strength: 0,
            active: false
        }));
        this.clear();
    }

    public spawn(nx: number, ny: number, nowMs: number, strengthScale = 1.0): void {
        const nextStrength = (0.88 + Math.random() * 0.24) * strengthScale;
        // 优先复用空闲槽；若 8 个均活跃，轻涟漪（落叶/花瓣触水）不抢占新鲜的强点击波，只回收最老槽位
        let target: DropSlot | null = null;
        for (let i = 0; i < MAX_DROPS; i++) {
            const s = this.slots[i];
            if (!s.active) {
                target = s;
                break;
            }
            if (strengthScale < 0.5 && s.strength > 0.65 && (nowMs - s.bornMs) < 1600) {
                continue;
            }
            if (!target || s.bornMs < target.bornMs) {
                target = s;
            }
        }
        if (!target) return;
        target.nx = nx;
        target.ny = ny;
        target.bornMs = nowMs;
        target.strength = nextStrength;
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
            buf[off] = s.nx;
            buf[off + 1] = s.ny;
            buf[off + 2] = age;
            buf[off + 3] = s.strength;
            anyActive = true;
        }
        return anyActive;
    }
}
