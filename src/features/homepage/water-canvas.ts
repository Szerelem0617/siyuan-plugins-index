/**
 * water-canvas.ts
 *
 * IndexOS 主页「天光云影」实时镜湖映天水面控制器（纯 WebGL1，零外部依赖）：
 * 模块化拆分至 `./water/`：
 * - `water/noise-atlas.ts`：256×256 无缝 Perlin-Worley 噪声图集预烘焙
 * - `water/tree-atlas.ts`：512×512 过程化左上角临水四季悬枝树影图集预烘焙
 * - `water/sky-model.ts`：24 小时昼夜、四季连续演化与无跳变连续日/月轨道
 * - `water/wave-sim.ts`：8 邻域二维波动 PDE 与圆角卡片 Robin 阻尼反射边界
 * - `water/shaders.ts`：物理统一波面反射、6 层多态体积云与四季树影着色器
 * - `water/sky-bar.ts`：左下角 24 小时昼夜 + 四季预览悬浮胶囊
 */

import { NOISE_ATLAS_SIZE, getOrBuildCloudAtlas } from "./water/noise-atlas";
import { FRAG_SRC, VERT_SRC } from "./water/shaders";
import { SKY_BAR_CLASS, SkyPreviewBar } from "./water/sky-bar";
import { evaluateSkyUniforms, getLocalDayHour, getLocalDayOfYear } from "./water/sky-model";
import { TREE_ATLAS_SIZE, getOrBuildTreeAtlas } from "./water/tree-atlas";
import { type ObstacleBox, SLEEP_PEAK_AMPLITUDE, WaveSimulation } from "./water/wave-sim";

const FIXED_DT = 1 / 60;
// 29ms 阈值避开 60Hz VSync 32.8ms 抖动拍频，稳定流畅 ~30fps
const CALM_FRAME_MS = 29;
const SCROLL_REBUILD_DEBOUNCE_MS = 120;

// 仅主页专属毛玻璃实体卡片（.indexos-glass-panel）与搜索胶囊（.omni-pill）纳入水波反弹边界；
// 思源原生块不参与反弹，避免无明确边界时出现突兀的“空气墙”。
const SOLID_OBSTACLE_SELECTOR = ".protyle-wysiwyg .indexos-glass-panel, .protyle-wysiwyg .omni-pill";

interface ShaderUniforms {
    resolution: WebGLUniformLocation | null;
    texel: WebGLUniformLocation | null;
    dark: WebGLUniformLocation | null;
    waveActive: WebGLUniformLocation | null;
    seed: WebGLUniformLocation | null;
    horizon: WebGLUniformLocation | null;
    midSky: WebGLUniformLocation | null;
    zenith: WebGLUniformLocation | null;
    sunTint: WebGLUniformLocation | null;
    cloudLit: WebGLUniformLocation | null;
    cloudShadow: WebGLUniformLocation | null;
    deepWater: WebGLUniformLocation | null;
    skyParams: WebGLUniformLocation | null;
    sunDir: WebGLUniformLocation | null;
    moonDir: WebGLUniformLocation | null;
    domLightDir: WebGLUniformLocation | null;
    cloudMood: WebGLUniformLocation | null;
    seasonWeights: WebGLUniformLocation | null;
    windDrift: WebGLUniformLocation | null;
    breezeTime: WebGLUniformLocation | null;
    seasonFx: WebGLUniformLocation | null;
}

function isDarkTheme(): boolean {
    return document.documentElement.getAttribute("data-theme-mode") === "dark";
}

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.error("[Homepage Water] Shader compile failed:", gl.getShaderInfoLog(sh));
        gl.deleteShader(sh);
        return null;
    }
    return sh;
}

export class HomeWaterSurface {
    private readonly host: HTMLElement;
    private readonly canvas: HTMLCanvasElement;
    private readonly gl: WebGLRenderingContext | null;
    private readonly sim = new WaveSimulation();
    private readonly seed: [number, number, number, number];
    private readonly ambientOriginMs = performance.now();
    private readonly ambientPhaseSec = Math.random() * 120;
    private readonly reducedMotionQuery: MediaQueryList;

    private program: WebGLProgram | null = null;
    private uniforms: ShaderUniforms | null = null;
    private waveTex: WebGLTexture | null = null;
    private noiseTex: WebGLTexture | null = null;
    private treeTex: WebGLTexture | null = null;
    private quadBuf: WebGLBuffer | null = null;
    private waveTexAllocatedW = 0;
    private waveTexAllocatedH = 0;
    private contextLost = false;

    private skyBar: SkyPreviewBar | null = null;
    private obstaclesDirty = true;
    private width = 0;
    private height = 0;
    private dpr = 1;
    private rafId: number | null = null;
    private waveActive = false;
    private lastFrameMs = 0;
    private lastPaintMs = 0;
    private simAccum = 0;

    private pendingRebounds: ReturnType<typeof setTimeout>[] = [];
    private scrollDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    private activeGlassCard: HTMLElement | null = null;
    private glassMoveRaf: number | null = null;
    private pendingGlassEvt: { card: HTMLElement; clientX: number; clientY: number } | null = null;
    private scrollEl: HTMLElement | null = null;

    private reducedMotion = false;
    private destroyed = false;
    private enabled = true;
    private resizeObserver: ResizeObserver | null = null;
    private themeObserver: MutationObserver | null = null;

    constructor(host: HTMLElement) {
        this.host = host;
        this.seed = [Math.random(), Math.random(), Math.random(), Math.random()];
        this.reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
        this.reducedMotion = this.reducedMotionQuery.matches;

        this.canvas = document.createElement("canvas");
        this.canvas.className = "indexos-home-water-canvas";
        this.canvas.setAttribute("aria-hidden", "true");
        this.host.appendChild(this.canvas);

        this.gl = this.canvas.getContext("webgl", {
            alpha: false,
            antialias: false,
            depth: false,
            stencil: false,
            powerPreference: "low-power",
            preserveDrawingBuffer: false
        });

        if (!this.gl || !this.initWebGL(this.gl)) {
            if (!this.gl) console.error("[Homepage Water] WebGL context unavailable.");
            this.canvas.style.display = "none";
            return;
        }

        this.canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
        this.canvas.addEventListener("webglcontextrestored", this.handleContextRestored, false);
        this.reducedMotionQuery.addEventListener("change", this.handleReducedMotionChange);

        this.skyBar = new SkyPreviewBar(this.host, () => this.renderOnce());
        this.updateSize();
        this.renderOnce();
        this.ensureLoop();

        this.host.addEventListener("pointerdown", this.handlePointerDown, { capture: true, passive: true });
        this.host.addEventListener("pointermove", this.handlePointerMove, { capture: true, passive: true });
        this.host.addEventListener("pointerleave", this.handlePointerLeave, { passive: true });
        this.scrollEl = this.host.querySelector<HTMLElement>(":scope > .protyle-content");
        this.scrollEl?.addEventListener("scroll", this.handleContentScroll, { passive: true });
        document.addEventListener("visibilitychange", this.handleVisibilityChange);

        this.resizeObserver = new ResizeObserver(() => {
            if (!this.isVisibleActive()) return;
            this.updateSize();
            this.renderOnce();
        });
        this.resizeObserver.observe(this.host);

        this.themeObserver = new MutationObserver(() => {
            if (this.isVisibleActive()) this.renderOnce();
        });
        this.themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-theme-mode"]
        });
    }

    private initWebGL(gl: WebGLRenderingContext): boolean {
        const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
        if (!vs) return false;
        const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
        if (!fs) {
            gl.deleteShader(vs);
            return false;
        }

        const prog = gl.createProgram();
        if (!prog) {
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            return false;
        }
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
            console.error("[Homepage Water] Program link failed:", gl.getProgramInfoLog(prog));
            gl.deleteProgram(prog);
            return false;
        }
        this.program = prog;
        gl.useProgram(prog);

        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        const loc = gl.getAttribLocation(prog, "a_pos");
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
        this.quadBuf = buf;

        // 纹理单元 0：实时二维波动方程法线与高度场
        const waveTex = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, waveTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        this.waveTex = waveTex;
        this.waveTexAllocatedW = 0;
        this.waveTexAllocatedH = 0;

        // 纹理单元 1：256×256 无缝 Perlin-Worley 噪声图集
        const noiseTex = gl.createTexture();
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, noiseTex);
        gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            NOISE_ATLAS_SIZE,
            NOISE_ATLAS_SIZE,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            getOrBuildCloudAtlas()
        );
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        this.noiseTex = noiseTex;

        // 纹理单元 2：512×512（2 的幂次）过程化临水四季悬枝树影图集（支持 Mipmap 抗锯齿，0KB 磁盘体积）
        const treeTex = gl.createTexture();
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, treeTex);
        gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            TREE_ATLAS_SIZE,
            TREE_ATLAS_SIZE,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            getOrBuildTreeAtlas()
        );
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        this.treeTex = treeTex;

        this.uniforms = {
            resolution: gl.getUniformLocation(prog, "u_resolution"),
            texel: gl.getUniformLocation(prog, "u_texel"),
            dark: gl.getUniformLocation(prog, "u_dark"),
            waveActive: gl.getUniformLocation(prog, "u_waveActive"),
            seed: gl.getUniformLocation(prog, "u_seed"),
            horizon: gl.getUniformLocation(prog, "u_horizon"),
            midSky: gl.getUniformLocation(prog, "u_midSky"),
            zenith: gl.getUniformLocation(prog, "u_zenith"),
            sunTint: gl.getUniformLocation(prog, "u_sunTint"),
            cloudLit: gl.getUniformLocation(prog, "u_cloudLit"),
            cloudShadow: gl.getUniformLocation(prog, "u_cloudShadow"),
            deepWater: gl.getUniformLocation(prog, "u_deepWater"),
            skyParams: gl.getUniformLocation(prog, "u_skyParams"),
            sunDir: gl.getUniformLocation(prog, "u_sunDir"),
            moonDir: gl.getUniformLocation(prog, "u_moonDir"),
            domLightDir: gl.getUniformLocation(prog, "u_domLightDir"),
            cloudMood: gl.getUniformLocation(prog, "u_cloudMood"),
            seasonWeights: gl.getUniformLocation(prog, "u_seasonWeights"),
            windDrift: gl.getUniformLocation(prog, "u_windDrift"),
            breezeTime: gl.getUniformLocation(prog, "u_breezeTime"),
            seasonFx: gl.getUniformLocation(prog, "u_seasonFx")
        };
        gl.uniform1i(gl.getUniformLocation(prog, "u_waveTex"), 0);
        gl.uniform1i(gl.getUniformLocation(prog, "u_noiseTex"), 1);
        gl.uniform1i(gl.getUniformLocation(prog, "u_treeTex"), 2);
        return true;
    }

    public setEnabled(next: boolean): void {
        if (this.enabled === next) return;
        this.enabled = next;
        const visible = next && Boolean(this.program) && !this.contextLost;
        this.canvas.style.display = visible ? "" : "none";
        this.skyBar?.setVisible(visible);
        if (!next) {
            this.clearPendingRebounds();
            this.stopLoop();
            if (this.glassMoveRaf !== null) {
                cancelAnimationFrame(this.glassMoveRaf);
                this.glassMoveRaf = null;
            }
            this.pendingGlassEvt = null;
            this.waveActive = false;
            this.sim.clear();
            this.clearGlassCard();
        } else if (this.isVisibleActive()) {
            this.updateSize();
            this.renderOnce();
            this.ensureLoop();
        }
    }

    public syncRunState(): void {
        if (!this.isVisibleActive()) {
            this.stopLoop();
            return;
        }
        this.updateSize();
        this.renderOnce();
        this.ensureLoop();
    }

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.clearPendingRebounds();
        this.stopLoop();
        if (this.scrollDebounceTimer !== null) {
            clearTimeout(this.scrollDebounceTimer);
            this.scrollDebounceTimer = null;
        }
        if (this.glassMoveRaf !== null) {
            cancelAnimationFrame(this.glassMoveRaf);
            this.glassMoveRaf = null;
        }
        this.pendingGlassEvt = null;
        this.clearGlassCard();
        this.canvas.removeEventListener("webglcontextlost", this.handleContextLost, false);
        this.canvas.removeEventListener("webglcontextrestored", this.handleContextRestored, false);
        this.reducedMotionQuery.removeEventListener("change", this.handleReducedMotionChange);
        this.host.removeEventListener("pointerdown", this.handlePointerDown, { capture: true });
        this.host.removeEventListener("pointermove", this.handlePointerMove, { capture: true });
        this.host.removeEventListener("pointerleave", this.handlePointerLeave);
        this.scrollEl?.removeEventListener("scroll", this.handleContentScroll);
        this.scrollEl = null;
        document.removeEventListener("visibilitychange", this.handleVisibilityChange);
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        this.themeObserver?.disconnect();
        this.themeObserver = null;
        this.skyBar?.destroy();
        this.skyBar = null;

        if (this.gl && !this.contextLost) {
            if (this.waveTex) this.gl.deleteTexture(this.waveTex);
            if (this.noiseTex) this.gl.deleteTexture(this.noiseTex);
            if (this.treeTex) this.gl.deleteTexture(this.treeTex);
            if (this.quadBuf) this.gl.deleteBuffer(this.quadBuf);
            if (this.program) this.gl.deleteProgram(this.program);
        }
        this.waveTex = null;
        this.noiseTex = null;
        this.treeTex = null;
        this.quadBuf = null;
        this.program = null;
        this.uniforms = null;
        this.canvas.width = 0;
        this.canvas.height = 0;
        this.canvas.remove();
    }

    private handleReducedMotionChange = (ev: MediaQueryListEvent): void => {
        this.reducedMotion = ev.matches;
        if (this.reducedMotion) {
            this.clearPendingRebounds();
            this.stopLoop();
            this.waveActive = false;
            this.sim.clear();
            this.clearGlassCard();
            if (this.isVisibleActive()) this.renderOnce();
        } else {
            this.syncRunState();
        }
    };

    private handleContextLost = (ev: Event): void => {
        ev.preventDefault();
        this.contextLost = true;
        this.clearPendingRebounds();
        this.stopLoop();
        this.program = null;
        this.uniforms = null;
        this.waveTex = null;
        this.noiseTex = null;
        this.treeTex = null;
        this.quadBuf = null;
        this.waveTexAllocatedW = 0;
        this.waveTexAllocatedH = 0;
    };

    private handleContextRestored = (): void => {
        this.contextLost = false;
        if (this.destroyed || !this.gl) return;
        if (!this.initWebGL(this.gl)) return;
        this.sim.textureDirty = true;
        this.syncRunState();
    };

    private handleVisibilityChange = (): void => {
        if (document.hidden) {
            this.stopLoop();
        } else {
            this.syncRunState();
        }
    };

    private handleContentScroll = (): void => {
        if (this.scrollDebounceTimer !== null) clearTimeout(this.scrollDebounceTimer);
        this.scrollDebounceTimer = setTimeout(() => {
            this.scrollDebounceTimer = null;
            this.obstaclesDirty = true;
        }, SCROLL_REBUILD_DEBOUNCE_MS);
    };

    private clearPendingRebounds(): void {
        for (const t of this.pendingRebounds) clearTimeout(t);
        this.pendingRebounds = [];
    }

    private stopLoop(): void {
        if (this.rafId !== null) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
    }

    private isVisibleActive(): boolean {
        return (
            !this.destroyed &&
            !this.contextLost &&
            this.enabled &&
            Boolean(this.program) &&
            !document.hidden &&
            !this.host.classList.contains("fn__none") &&
            this.host.isConnected
        );
    }

    private ensureLoop(): void {
        if (!this.isVisibleActive() || this.reducedMotion || this.rafId !== null) return;
        this.lastFrameMs = performance.now();
        this.lastPaintMs = 0;
        this.simAccum = 0;
        this.rafId = requestAnimationFrame(this.tick);
    }

    private updateSize(): void {
        const rect = this.host.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        // 锁定 1.0 DPR 渲染柔和光学云水（大幅削减 Retina GPU 填充率，视觉依旧丝滑）
        const dpr = Math.min(window.devicePixelRatio, 1.0);
        if (w === this.width && h === this.height && dpr === this.dpr && this.sim.width > 0) return;

        this.width = w;
        this.height = h;
        this.dpr = dpr;
        this.canvas.width = Math.max(1, Math.round(w * dpr));
        this.canvas.height = Math.max(1, Math.round(h * dpr));
        this.sim.resize(w, h);
        this.obstaclesDirty = true;
    }

    private refreshObstacleMask(): void {
        this.obstaclesDirty = false;
        const hostRect = this.host.getBoundingClientRect();
        if (hostRect.width <= 0 || hostRect.height <= 0) return;

        const targets = this.host.querySelectorAll<HTMLElement>(SOLID_OBSTACLE_SELECTOR);
        const boxes: ObstacleBox[] = [];
        for (const el of targets) {
            const r = el.getBoundingClientRect();
            if (r.width < 32 || r.height < 24) continue;
            if (r.bottom <= hostRect.top || r.top >= hostRect.bottom || r.right <= hostRect.left || r.left >= hostRect.right) continue;
            const rawRadius = parseFloat(window.getComputedStyle(el).borderTopLeftRadius);
            boxes.push({
                left: r.left - hostRect.left,
                top: r.top - hostRect.top,
                width: r.width,
                height: r.height,
                radius: Number.isFinite(rawRadius) ? rawRadius : 0
            });
        }
        this.sim.rasterizeObstacles(hostRect.width, hostRect.height, boxes);
    }

    private clearGlassCard(): void {
        if (this.activeGlassCard) {
            this.activeGlassCard.removeAttribute("data-glass-hover");
            this.activeGlassCard = null;
        }
    }

    private handlePointerMove = (ev: PointerEvent): void => {
        if (this.destroyed || !this.enabled || this.reducedMotion) return;
        const target = ev.target as HTMLElement | null;
        const card = target ? target.closest<HTMLElement>(".indexos-glass-panel, .omni-pill") : null;
        if (!card || !this.host.contains(card)) {
            this.clearGlassCard();
            return;
        }
        this.pendingGlassEvt = { card, clientX: ev.clientX, clientY: ev.clientY };
        if (this.glassMoveRaf === null) {
            this.glassMoveRaf = requestAnimationFrame(() => {
                this.glassMoveRaf = null;
                const evt = this.pendingGlassEvt;
                this.pendingGlassEvt = null;
                if (!evt || this.destroyed || !this.enabled) return;
                const rect = evt.card.getBoundingClientRect();
                if (this.activeGlassCard && this.activeGlassCard !== evt.card) {
                    this.activeGlassCard.removeAttribute("data-glass-hover");
                }
                this.activeGlassCard = evt.card;
                evt.card.setAttribute("data-glass-hover", "true");
                evt.card.style.setProperty("--glass-x", `${Math.round(evt.clientX - rect.left)}px`);
                evt.card.style.setProperty("--glass-y", `${Math.round(evt.clientY - rect.top)}px`);
            });
        }
    };

    private handlePointerLeave = (): void => {
        this.clearGlassCard();
    };

    private handlePointerDown = (ev: PointerEvent): void => {
        if (!this.isVisibleActive() || ev.button !== 0 || this.reducedMotion) return;
        const target = ev.target as HTMLElement | null;
        if (target?.closest(`.${SKY_BAR_CLASS}, .indexos-home-corner-bar, ${SOLID_OBSTACLE_SELECTOR}, .protyle-wysiwyg .av`)) return;

        const rect = this.host.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = (ev.clientX - rect.left) / rect.width;
        const ny = (ev.clientY - rect.top) / rect.height;
        if (nx < 0 || ny < 0 || nx > 1 || ny > 1) return;

        if (this.obstaclesDirty) this.refreshObstacleMask();

        const gx = nx * (this.sim.width - 1);
        const gy = ny * (this.sim.height - 1);
        if (this.sim.isObstacleAtGrid(gx, gy)) return;

        const mainStr = -(0.52 + Math.random() * 0.16);
        const mainRad = 4.4 + Math.random() * 0.7;

        this.sim.dropImpulse(gx, gy, mainStr, mainRad);
        this.waveActive = true;
        this.ensureLoop();

        const timer = setTimeout(() => {
            this.pendingRebounds = this.pendingRebounds.filter(t => t !== timer);
            if (!this.isVisibleActive() || this.reducedMotion) return;
            this.sim.dropImpulse(gx, gy, mainStr * 0.32, mainRad * 0.62);
            this.waveActive = true;
            this.ensureLoop();
        }, 88);
        this.pendingRebounds.push(timer);
    };

    private renderOnce(): void {
        const gl = this.gl;
        const u = this.uniforms;
        if (!gl || !u || this.contextLost || !this.program || !this.waveTex || !this.noiseTex || this.sim.width <= 0 || this.sim.height <= 0) return;

        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.useProgram(this.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.waveTex);
        if (this.sim.textureDirty) {
            if (this.waveTexAllocatedW !== this.sim.width || this.waveTexAllocatedH !== this.sim.height) {
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.sim.width, this.sim.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.sim.pixels);
                this.waveTexAllocatedW = this.sim.width;
                this.waveTexAllocatedH = this.sim.height;
            } else {
                gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.sim.width, this.sim.height, gl.RGBA, gl.UNSIGNED_BYTE, this.sim.pixels);
            }
            this.sim.textureDirty = false;
        }
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);
        if (this.treeTex) {
            gl.activeTexture(gl.TEXTURE2);
            gl.bindTexture(gl.TEXTURE_2D, this.treeTex);
        }

        const dayHour = this.skyBar?.previewHour ?? getLocalDayHour();
        const dayOfYear = this.skyBar?.previewDayOfYear ?? getLocalDayOfYear();
        const dark = isDarkTheme();
        const sky = evaluateSkyUniforms(dayHour, dayOfYear, dark, Date.now());
        const t = this.ambientPhaseSec + (performance.now() - this.ambientOriginMs) / 1000;

        // 精确整周期包裹漂移与相位（零跳变且永无浮点精度漂移）
        const cloudDriftX = ((t * 0.011 + this.seed[0] * 2.3) % 20 + 20) % 20;
        const cloudDriftY = ((-t * 0.002 + this.seed[1] * 2.3) % 20 + 20) % 20;
        const cirrusDriftX = ((t * 0.018) % 20 + 20) % 20;
        const cirrusDriftY = ((t * 0.002) % 20 + 20) % 20;
        const gustX = ((t * 0.024) % 4 + 4) % 4;
        const gustY = ((t * 0.008) % 4 + 4) % 4;
        const breezePhase = (t * 1.95) % (Math.PI * 2);
        const loopTime = t % 3600;

        gl.uniform2f(u.resolution, this.canvas.width, this.canvas.height);
        gl.uniform2f(u.texel, 1 / this.sim.width, 1 / this.sim.height);
        gl.uniform1f(u.dark, dark ? 1.0 : 0.0);
        gl.uniform1f(u.waveActive, this.waveActive ? 1.0 : 0.0);
        gl.uniform4f(u.seed, this.seed[0], this.seed[1], this.seed[2], this.seed[3]);

        gl.uniform3f(u.horizon, sky.horizon[0], sky.horizon[1], sky.horizon[2]);
        gl.uniform3f(u.midSky, sky.midSky[0], sky.midSky[1], sky.midSky[2]);
        gl.uniform3f(u.zenith, sky.zenith[0], sky.zenith[1], sky.zenith[2]);
        gl.uniform3f(u.sunTint, sky.sunTint[0], sky.sunTint[1], sky.sunTint[2]);
        gl.uniform3f(u.cloudLit, sky.cloudLit[0], sky.cloudLit[1], sky.cloudLit[2]);
        gl.uniform3f(u.cloudShadow, sky.cloudShadow[0], sky.cloudShadow[1], sky.cloudShadow[2]);
        gl.uniform3f(u.deepWater, sky.deepWater[0], sky.deepWater[1], sky.deepWater[2]);
        gl.uniform4f(u.skyParams, sky.sunGlow, sky.cloudCover, sky.dayVis, sky.nightVis);
        gl.uniform3f(u.sunDir, sky.sunDir[0], sky.sunDir[1], sky.sunDir[2]);
        gl.uniform3f(u.moonDir, sky.moonDir[0], sky.moonDir[1], sky.moonDir[2]);
        gl.uniform3f(u.domLightDir, sky.domLightDir[0], sky.domLightDir[1], sky.domLightDir[2]);
        gl.uniform4f(u.cloudMood, sky.cloudMood[0], sky.cloudMood[1], sky.cloudMood[2], sky.moonIllum);
        gl.uniform4f(u.seasonWeights, sky.seasonWeights[0], sky.seasonWeights[1], sky.seasonWeights[2], sky.seasonWeights[3]);
        gl.uniform4f(u.windDrift, cloudDriftX, cloudDriftY, cirrusDriftX, cirrusDriftY);
        gl.uniform4f(u.breezeTime, gustX, gustY, breezePhase, loopTime);
        gl.uniform4f(u.seasonFx, sky.cirrusGain, sky.starGain, sky.breezeGain, sky.winterFrost);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        if (this.skyBar?.isLiveMode()) {
            this.skyBar.syncReadout(false);
        }
    }

    private tick = (now: number): void => {
        this.rafId = null;
        if (!this.isVisibleActive() || this.reducedMotion) return;

        if (this.waveActive) {
            if (this.obstaclesDirty) this.refreshObstacleMask();
            const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameMs) / 1000));
            this.lastFrameMs = now;
            this.simAccum += dt;

            let maxAmp = 1;
            let steps = 0;
            while (this.simAccum >= FIXED_DT - 0.001 && steps < 2) {
                maxAmp = this.sim.step();
                this.simAccum = Math.max(0, this.simAccum - FIXED_DT);
                steps++;
            }

            if (steps > 0) {
                if (maxAmp < SLEEP_PEAK_AMPLITUDE && this.pendingRebounds.length === 0) {
                    this.waveActive = false;
                    this.sim.clear();
                } else {
                    this.sim.packNormals();
                }
                this.renderOnce();
                this.lastPaintMs = now;
            }
        } else {
            this.lastFrameMs = now;
            if (now - this.lastPaintMs >= CALM_FRAME_MS) {
                this.renderOnce();
                this.lastPaintMs = now;
            }
        }

        this.rafId = requestAnimationFrame(this.tick);
    };
}
