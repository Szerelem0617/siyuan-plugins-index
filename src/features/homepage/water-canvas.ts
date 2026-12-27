/**
 * water-canvas.ts
 *
 * IndexOS 主页「天光云影」3D 镜湖映天水面控制器（纯 WebGL1，零 CPU 模拟网格、零纹理上传、零外部依赖）：
 * 模块化架构位于 `./water/`：
 * - `water/noise-atlas.ts`：256×256 无缝 Perlin-Worley 噪声图集预烘焙
 * - `water/tree-atlas.ts`：1024×1024 过程化左上角临水四季双树倒影图集预烘焙
 * - `water/sky-model.ts`：24 小时昼夜、四季连续演化与无跳变连续日/月轨道
 * - `water/weather-model.ts`：5 态天气系统、平滑过渡状态机与远景云底闪电脉冲
 * - `water/drop-pool.ts`：3D 湖平面点击波包环形缓冲（与着色器同源反投影）
 * - `water/shaders.ts`：统一斜视 3D 波面反射、6 层多态体积云、四季双树与雨雪雾电着色器
 * - `water/sky-control.ts`：与 Hero 实时时钟/日期/天气内联控件共享的平滑过渡状态总线（10s 舒缓过渡）
 */

import { LakeDropPool } from "./water/drop-pool";
import { NOISE_ATLAS_SIZE, evalBodyCloudOcclusionCPU, getOrBuildCloudAtlas } from "./water/noise-atlas";
import { FRAG_SRC, VERT_SRC } from "./water/shaders";
import {
    WIND_MAX,
    WIND_MIN,
    getSkyControlState,
    registerSkyWeatherHandler,
    setSkySurfaceActive,
    subscribeSkyControl,
    syncSkyWeatherFromSurface
} from "./water/sky-control";
import { evaluateSkyUniforms, getLocalDayHour, getLocalDayOfYear } from "./water/sky-model";
import { TREE_ATLAS_SIZE, getOrBuildTreeAtlas } from "./water/tree-atlas";
import {
    type WeatherKind,
    type WeatherMode,
    WeatherTransitionController,
    applyWeatherToSky,
    evaluateAutoWeather
} from "./water/weather-model";

// 29ms 阈值避开 60Hz VSync 32.8ms 抖动拍频，平静态稳定流畅 ~30fps；波纹/降水/天气或时辰过渡态以 60fps 全速渲染
const CALM_FRAME_MS = 29;
// 限制 WebGL 内部像素上限（约 1280×720），在高分屏/外接 4K 屏下显著削减片元填充率，柔和云水无肉眼画质损失
const MAX_CANVAS_PIXELS = 921_600;
const PRECIP_PERIOD_SEC = 120;
const SKY_GLIDE_DURATION_MS = 10000;
const CLICK_IGNORE_SELECTOR = `.indexos-home-corner-bar, .hero-sky-trigger, .hero-sky-popover, .protyle-wysiwyg .indexos-glass-panel, .protyle-wysiwyg .omni-pill, .protyle-wysiwyg .av`;

function windAmpToSpeed(amp: number): number {
    const t = Math.max(0, Math.min(1, (amp - WIND_MIN) / (WIND_MAX - WIND_MIN)));
    return 0.52 + t * 1.26;
}

/** 连续自然风力（大部分时间在微风 ~0.85..1.15 轻柔起伏，大雾趋向 0.42 轻澜，骤雨趋向 1.76 大风） */
function evaluateAutoWind(dayOfYear: number, dayHour: number, year: number, weather: WeatherKind): number {
    if (weather === "storm") return 1.76;
    if (weather === "fog") return 0.42;
    const phase = (dayOfYear * 0.73 + dayHour * 0.42 + (year % 7) * 1.9);
    const wave = Math.sin(phase) * 0.55 + Math.sin(phase * 2.13 + 1.4) * 0.30 + Math.cos(phase * 0.47 - 0.8) * 0.15;
    // 中心 1.0（微风），偶有静谧轻澜（~0.42）或阵风增强（~1.62）
    const base = 1.0 + wave * 0.42 + (wave > 0.62 ? (wave - 0.62) * 0.85 : 0) - (wave < -0.58 ? (-0.58 - wave) * 0.55 : 0);
    return Math.max(WIND_MIN, Math.min(WIND_MAX, base));
}

/** 连续自然风向角（rad，0 = 屏幕左→右，π = 屏幕右→左）：全湖云流、阵风、雨斜、波漂与树梢弯向统一受其驱动 */
function evaluateAutoWindDir(dayOfYear: number, dayHour: number, year: number): number {
    const p = dayOfYear * 0.37 + dayHour * 0.14 + (year % 11) * 1.7;
    const sway = Math.sin(p) * 0.68 + Math.cos(p * 0.43 + 1.3) * 0.32;
    // 约 65% 为偏西/西北/西南风（左→右），35% 切换为偏东/东北/东南风（右→左），保持横向掠湖张力
    const flip = Math.sin(dayOfYear * 0.19 + (year % 5) * 1.4) < -0.35 ? Math.PI : 0;
    return flip + sway * 0.48;
}

interface ValueGlide {
    startVal: number;
    delta: number;
    startMs: number;
    durationMs: number;
    wrapPeriod?: number;
}

function shortestCircularDelta(from: number, to: number, period: number): number {
    let d = ((to - from) % period + period) % period;
    if (d > period * 0.5) d -= period;
    return d;
}

function evalGlide(glide: ValueGlide, nowMs: number): { value: number; done: boolean } {
    const t = Math.min(1, Math.max(0, (nowMs - glide.startMs) / glide.durationMs));
    const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    const raw = glide.startVal + glide.delta * eased;
    const value = glide.wrapPeriod
        ? ((raw % glide.wrapPeriod) + glide.wrapPeriod) % glide.wrapPeriod
        : raw;
    return { value, done: t >= 1 };
}

export interface HomeWaterSurfaceOptions {
    initialWeather?: WeatherMode;
    onWeatherChange?: (mode: WeatherMode) => void;
}

interface ShaderUniforms {
    resolution: WebGLUniformLocation | null;
    dark: WebGLUniformLocation | null;
    dropActive: WebGLUniformLocation | null;
    drops: WebGLUniformLocation | null;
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
    treePhenology: WebGLUniformLocation | null;
    windDrift: WebGLUniformLocation | null;
    windDir: WebGLUniformLocation | null;
    breezeTime: WebGLUniformLocation | null;
    seasonFx: WebGLUniformLocation | null;
    weather: WebGLUniformLocation | null;
    weatherFx: WebGLUniformLocation | null;
    bodyOcc: WebGLUniformLocation | null;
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
    private readonly drops = new LakeDropPool();
    private readonly weather: WeatherTransitionController;
    private readonly onWeatherChange?: (mode: WeatherMode) => void;
    private weatherMode: WeatherMode;
    private readonly seed: [number, number, number, number];
    private readonly ambientOriginMs = performance.now();
    private readonly ambientPhaseSec = Math.random() * 120;
    private readonly reducedMotionQuery: MediaQueryList;

    private program: WebGLProgram | null = null;
    private uniforms: ShaderUniforms | null = null;
    private noiseTex: WebGLTexture | null = null;
    private treeTex: WebGLTexture | null = null;
    private quadBuf: WebGLBuffer | null = null;
    private contextLost = false;

    private unsubSkyControl: (() => void) | null = null;
    private unsubWeatherHandler: (() => void) | null = null;
    private animHour: number;
    private animDay: number;
    private lastTargetHour: number | null;
    private lastTargetDay: number | null;
    private hourGlide: ValueGlide | null = null;
    private dayGlide: ValueGlide | null = null;
    private resolvedWind = 1.0;
    private windAmpMul = 1.0;
    private windSpeedMul = 1.0;
    private windTargetAmp = 1.0;
    private windTargetSpeed = 1.0;
    private windDirAngle = 0.16;
    private windTargetDirAngle = 0.16;
    private windTimeSec = Math.random() * 120;
    private cloudDriftX = 0;
    private cloudDriftY = 0;
    private cirrusDriftX = 0;
    private cirrusDriftY = 0;
    private gustPosX = Math.random() * 4;
    private gustPosY = Math.random() * 4;
    private lastWindStepMs = 0;
    private width = 0;
    private height = 0;
    private dpr = 1;
    private rafId: number | null = null;
    private dropsActive = false;
    private lastPaintMs = 0;

    private reducedMotion = false;
    private windowFocused = typeof document === "undefined" ? true : document.hasFocus();
    private destroyed = false;
    private enabled = true;
    private resizeObserver: ResizeObserver | null = null;
    private themeObserver: MutationObserver | null = null;

    constructor(host: HTMLElement, options?: HomeWaterSurfaceOptions) {
        this.host = host;
        this.weatherMode = options?.initialWeather ?? "auto";
        const initState = getSkyControlState();
        this.lastTargetHour = initState.previewHour;
        this.lastTargetDay = initState.previewDayOfYear;
        this.animHour = initState.previewHour ?? getLocalDayHour();
        this.animDay = initState.previewDayOfYear ?? getLocalDayOfYear();
        const initResolved = this.resolveWeather(this.animDay, this.animHour);
        this.weather = new WeatherTransitionController(initResolved);
        syncSkyWeatherFromSurface(this.weatherMode, initResolved);
        this.resolvedWind = evaluateAutoWind(this.animDay, this.animHour, new Date().getFullYear(), initResolved);
        this.windAmpMul = this.resolvedWind;
        this.windSpeedMul = windAmpToSpeed(this.resolvedWind);
        this.windTargetAmp = this.resolvedWind;
        this.windTargetSpeed = this.windSpeedMul;
        this.windDirAngle = evaluateAutoWindDir(this.animDay, this.animHour, new Date().getFullYear());
        this.windTargetDirAngle = this.windDirAngle;
        this.onWeatherChange = options?.onWeatherChange;
        this.seed = [Math.random(), Math.random(), Math.random(), Math.random()];
        this.cloudDriftX = ((this.seed[0] * 2.3) % 20 + 20) % 20;
        this.cloudDriftY = ((this.seed[1] * 2.3) % 20 + 20) % 20;
        this.cirrusDriftX = ((this.seed[2] * 4.1) % 20 + 20) % 20;
        this.cirrusDriftY = ((this.seed[3] * 4.1) % 20 + 20) % 20;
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

        this.unsubSkyControl = subscribeSkyControl((st) => {
            const now = performance.now();
            if (st.previewHour !== this.lastTargetHour) {
                const targetH = st.previewHour ?? getLocalDayHour();
                this.lastTargetHour = st.previewHour;
                if (this.reducedMotion) {
                    this.animHour = targetH;
                    this.hourGlide = null;
                } else {
                    // 严格沿滑块线性位移过渡（如 00:00 拉到 24:00 完整掠过整日昼夜，与滑块方向与幅度 1:1 统一）
                    const delta = targetH - this.animHour;
                    this.hourGlide = Math.abs(delta) > 0.002
                        ? { startVal: this.animHour, delta, startMs: now, durationMs: SKY_GLIDE_DURATION_MS }
                        : null;
                    if (!this.hourGlide) this.animHour = targetH;
                }
                if (this.isVisibleActive()) {
                    this.renderOnce(now);
                    this.ensureLoop();
                }
            }
            if (st.previewDayOfYear !== this.lastTargetDay) {
                const targetD = st.previewDayOfYear ?? getLocalDayOfYear();
                this.lastTargetDay = st.previewDayOfYear;
                if (this.reducedMotion) {
                    this.animDay = targetD;
                    this.dayGlide = null;
                } else {
                    const delta = shortestCircularDelta(this.animDay, targetD, 365);
                    this.dayGlide = Math.abs(delta) > 0.05
                        ? { startVal: this.animDay, delta, startMs: now, durationMs: SKY_GLIDE_DURATION_MS, wrapPeriod: 365 }
                        : null;
                    if (!this.dayGlide) this.animDay = targetD;
                }
                if (this.isVisibleActive()) {
                    this.renderOnce(now);
                    this.ensureLoop();
                }
            }
        });
        this.unsubWeatherHandler = registerSkyWeatherHandler((mode) => {
            this.setWeather(mode);
            this.onWeatherChange?.(mode);
        });
        setSkySurfaceActive(true);
        this.updateSize();
        this.renderOnce();
        this.ensureLoop();

        this.host.addEventListener("pointerdown", this.handlePointerDown, { capture: true, passive: true });
        document.addEventListener("visibilitychange", this.handleVisibilityChange);
        window.addEventListener("blur", this.handleWindowBlur);
        window.addEventListener("focus", this.handleWindowFocus);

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

        // 纹理单元 0：256×256 无缝 Perlin-Worley 噪声图集
        const noiseTex = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0);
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

        // 纹理单元 1：1024×1024 真 3D 植物学过程化临水四季悬枝树影图集（支持 Mipmap 抗锯齿，0KB 磁盘体积）
        const treeTex = gl.createTexture();
        gl.activeTexture(gl.TEXTURE1);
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
            dark: gl.getUniformLocation(prog, "u_dark"),
            dropActive: gl.getUniformLocation(prog, "u_dropActive"),
            drops: gl.getUniformLocation(prog, "u_drops[0]"),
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
            treePhenology: gl.getUniformLocation(prog, "u_treePhenology"),
            windDrift: gl.getUniformLocation(prog, "u_windDrift"),
            windDir: gl.getUniformLocation(prog, "u_windDir"),
            breezeTime: gl.getUniformLocation(prog, "u_breezeTime"),
            seasonFx: gl.getUniformLocation(prog, "u_seasonFx"),
            weather: gl.getUniformLocation(prog, "u_weather"),
            weatherFx: gl.getUniformLocation(prog, "u_weatherFx"),
            bodyOcc: gl.getUniformLocation(prog, "u_bodyOcc")
        };
        gl.uniform1i(gl.getUniformLocation(prog, "u_noiseTex"), 0);
        gl.uniform1i(gl.getUniformLocation(prog, "u_treeTex"), 1);
        return true;
    }

    public setEnabled(next: boolean): void {
        if (this.enabled === next) return;
        this.enabled = next;
        const visible = next && Boolean(this.program) && !this.contextLost;
        this.canvas.style.display = visible ? "" : "none";
        setSkySurfaceActive(visible);
        if (!next) {
            this.stopLoop();
            this.dropsActive = false;
            this.drops.clear();
        } else if (this.isVisibleActive()) {
            this.updateSize();
            this.renderOnce();
            this.ensureLoop();
        }
    }

    private resolveWeather(dayOfYear: number, dayHour: number): WeatherKind {
        if (this.weatherMode === "auto") {
            return evaluateAutoWeather(dayOfYear, dayHour, new Date().getFullYear());
        }
        return this.weatherMode;
    }

    public setWeather(mode: WeatherMode, immediate = false): void {
        const dayHour = this.lastTargetHour ?? getLocalDayHour();
        const dayOfYear = this.lastTargetDay ?? getLocalDayOfYear();
        const resolved = mode === "auto"
            ? evaluateAutoWeather(dayOfYear, dayHour, new Date().getFullYear())
            : mode;
        if (this.weatherMode === mode && this.weather.target === resolved && !immediate) return;
        this.weatherMode = mode;
        this.weather.setTarget(resolved, immediate || this.reducedMotion, false);
        syncSkyWeatherFromSurface(mode, resolved);
        if (this.isVisibleActive()) {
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
        this.stopLoop();
        this.canvas.removeEventListener("webglcontextlost", this.handleContextLost, false);
        this.canvas.removeEventListener("webglcontextrestored", this.handleContextRestored, false);
        this.reducedMotionQuery.removeEventListener("change", this.handleReducedMotionChange);
        this.host.removeEventListener("pointerdown", this.handlePointerDown, { capture: true });
        document.removeEventListener("visibilitychange", this.handleVisibilityChange);
        window.removeEventListener("blur", this.handleWindowBlur);
        window.removeEventListener("focus", this.handleWindowFocus);
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        this.themeObserver?.disconnect();
        this.themeObserver = null;
        this.unsubSkyControl?.();
        this.unsubSkyControl = null;
        this.unsubWeatherHandler?.();
        this.unsubWeatherHandler = null;

        if (this.gl && !this.contextLost) {
            if (this.noiseTex) this.gl.deleteTexture(this.noiseTex);
            if (this.treeTex) this.gl.deleteTexture(this.treeTex);
            if (this.quadBuf) this.gl.deleteBuffer(this.quadBuf);
            if (this.program) this.gl.deleteProgram(this.program);
        }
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
            this.stopLoop();
            this.dropsActive = false;
            this.drops.clear();
            if (this.isVisibleActive()) this.renderOnce();
        } else {
            this.syncRunState();
        }
    };

    private handleContextLost = (ev: Event): void => {
        ev.preventDefault();
        this.contextLost = true;
        this.stopLoop();
        this.program = null;
        this.uniforms = null;
        this.noiseTex = null;
        this.treeTex = null;
        this.quadBuf = null;
    };

    private handleContextRestored = (): void => {
        this.contextLost = false;
        if (this.destroyed || !this.gl) return;
        if (!this.initWebGL(this.gl)) return;
        this.syncRunState();
    };

    private handleVisibilityChange = (): void => {
        if (document.hidden) {
            this.stopLoop();
        } else {
            this.syncRunState();
        }
    };

    private handleWindowBlur = (): void => {
        this.windowFocused = false;
        this.stopLoop();
    };

    private handleWindowFocus = (): void => {
        this.windowFocused = true;
        this.syncRunState();
    };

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
            this.windowFocused &&
            !this.host.classList.contains("fn__none") &&
            this.host.isConnected
        );
    }

    private ensureLoop(): void {
        if (!this.isVisibleActive() || this.reducedMotion || this.rafId !== null) return;
        this.lastPaintMs = 0;
        this.rafId = requestAnimationFrame(this.tick);
    }

    private updateSize(): void {
        const rect = this.host.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        const baseDpr = Math.min(window.devicePixelRatio || 1, 1.0);
        const area = w * h;
        const areaScale = area > MAX_CANVAS_PIXELS ? Math.sqrt(MAX_CANVAS_PIXELS / area) : 1.0;
        const dpr = Math.min(baseDpr, areaScale);
        if (w === this.width && h === this.height && Math.abs(dpr - this.dpr) < 0.005) return;

        this.width = w;
        this.height = h;
        this.dpr = dpr;
        this.canvas.width = Math.max(1, Math.round(w * dpr));
        this.canvas.height = Math.max(1, Math.round(h * dpr));
    }

    private handlePointerDown = (ev: PointerEvent): void => {
        if (!this.isVisibleActive() || ev.button !== 0 || this.reducedMotion) return;
        const target = ev.target as HTMLElement | null;
        if (target?.closest(CLICK_IGNORE_SELECTOR)) return;

        const rect = this.host.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = (ev.clientX - rect.left) / rect.width;
        const ny = (ev.clientY - rect.top) / rect.height;
        if (nx < 0 || ny < 0 || nx > 1 || ny > 1) return;

        this.drops.spawn(nx, ny, performance.now());
        this.dropsActive = true;
        this.ensureLoop();
    };

    private renderOnce(nowMs = performance.now()): void {
        const gl = this.gl;
        const u = this.uniforms;
        if (!gl || !u || this.contextLost || !this.program || !this.noiseTex || !this.treeTex || this.canvas.width <= 0 || this.canvas.height <= 0) return;

        this.dropsActive = this.drops.sync(nowMs);

        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.useProgram(this.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.treeTex);

        if (this.hourGlide) {
            const r = evalGlide(this.hourGlide, nowMs);
            this.animHour = r.value;
            if (r.done) this.hourGlide = null;
        } else if (this.lastTargetHour === null) {
            this.animHour = getLocalDayHour();
        }
        if (this.dayGlide) {
            const r = evalGlide(this.dayGlide, nowMs);
            this.animDay = r.value;
            if (r.done) this.dayGlide = null;
        } else if (this.lastTargetDay === null) {
            this.animDay = getLocalDayOfYear();
        }

        const dayHour = ((this.animHour % 24) + 24) % 24;
        const dayOfYear = this.animDay;
        const dark = isDarkTheme();
        if (this.weatherMode === "auto") {
            const targetH = this.lastTargetHour ?? getLocalDayHour();
            const targetD = this.lastTargetDay ?? getLocalDayOfYear();
            const resolved = evaluateAutoWeather(targetD, targetH, new Date().getFullYear());
            if (resolved !== this.weather.target) {
                const slowNatural = this.lastTargetHour === null && this.lastTargetDay === null;
                this.weather.setTarget(resolved, this.reducedMotion, slowNatural);
                syncSkyWeatherFromSurface("auto", resolved);
            }
        }
        {
            const targetH = this.lastTargetHour ?? getLocalDayHour();
            const targetD = this.lastTargetDay ?? getLocalDayOfYear();
            const year = new Date().getFullYear();
            const nextWind = evaluateAutoWind(targetD, targetH, year, this.weather.target);
            if (Math.abs(nextWind - this.resolvedWind) > 0.015) {
                this.resolvedWind = nextWind;
                this.windTargetAmp = nextWind;
                this.windTargetSpeed = windAmpToSpeed(nextWind);
            }
            this.windTargetDirAngle = evaluateAutoWindDir(targetD, targetH, year);
        }
        if (this.reducedMotion) {
            this.weather.setTarget(this.weather.target, true);
            this.windAmpMul = this.windTargetAmp;
            this.windSpeedMul = this.windTargetSpeed;
            this.windDirAngle = this.windTargetDirAngle;
        } else {
            this.weather.step(nowMs);
            const dtWind = this.lastWindStepMs > 0 ? Math.min(0.12, Math.max(0, (nowMs - this.lastWindStepMs) / 1000)) : 0.016;
            const wAlpha = 1 - Math.exp(-dtWind * 0.72);
            this.windAmpMul += (this.windTargetAmp - this.windAmpMul) * wAlpha;
            this.windSpeedMul += (this.windTargetSpeed - this.windSpeedMul) * wAlpha;
            const dirDiff = Math.atan2(
                Math.sin(this.windTargetDirAngle - this.windDirAngle),
                Math.cos(this.windTargetDirAngle - this.windDirAngle)
            );
            this.windDirAngle += dirDiff * (1 - Math.exp(-dtWind * 0.65));
            const windStep = dtWind * this.windSpeedMul;
            const wxStep = Math.cos(this.windDirAngle);
            const wyStep = Math.sin(this.windDirAngle);
            this.windTimeSec += windStep;
            // 云流、阵风团沿统一实时风向平滑积分，整周期包裹零跳变
            this.cloudDriftX = ((this.cloudDriftX - windStep * 0.011 * wxStep) % 20 + 20) % 20;
            this.cloudDriftY = ((this.cloudDriftY + windStep * 0.005 * wyStep) % 20 + 20) % 20;
            this.cirrusDriftX = ((this.cirrusDriftX - windStep * 0.018 * wxStep) % 20 + 20) % 20;
            this.cirrusDriftY = ((this.cirrusDriftY + windStep * 0.006 * wyStep) % 20 + 20) % 20;
            this.gustPosX = ((this.gustPosX + windStep * 0.024 * wxStep) % 4 + 4) % 4;
            this.gustPosY = ((this.gustPosY + windStep * 0.048 * wyStep) % 4 + 4) % 4;
            this.lastWindStepMs = nowMs;
        }
        const sky = applyWeatherToSky(
            evaluateSkyUniforms(dayHour, dayOfYear, dark, Date.now()),
            this.weather.blend,
            dark
        );
        const t = this.ambientPhaseSec + (nowMs - this.ambientOriginMs) / 1000;
        const wt = this.windTimeSec;
        const windDirX = Math.cos(this.windDirAngle);
        const windDirY = Math.sin(this.windDirAngle);

        // 精确整周期包裹漂移与相位（风力/风向平滑积分，切换零跳变）
        const cloudDriftX = this.cloudDriftX;
        const cloudDriftY = this.cloudDriftY;
        const cirrusDriftX = this.cirrusDriftX;
        const cirrusDriftY = this.cirrusDriftY;
        const gustX = this.gustPosX;
        const gustY = this.gustPosY;
        const breezePhase = (wt * 1.95) % (Math.PI * 2);
        const swayPeriod = (Math.PI * 2) / 0.05;
        const swayTime = ((wt % swayPeriod) + swayPeriod) % swayPeriod;
        // 120s 精确整周期包裹降水时间（着色器雨滴波包/雨丝/视差雪层均为其精确整数周期）
        const precipTime = ((t % PRECIP_PERIOD_SEC) + PRECIP_PERIOD_SEC) % PRECIP_PERIOD_SEC;

        gl.uniform2f(u.resolution, this.canvas.width, this.canvas.height);
        gl.uniform1f(u.dark, dark ? 1.0 : 0.0);
        gl.uniform1f(u.dropActive, this.dropsActive ? 1.0 : 0.0);
        if (this.dropsActive) {
            gl.uniform4fv(u.drops, this.drops.uniformData);
        }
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
        gl.uniform4f(u.treePhenology, sky.treePhenology[0], sky.treePhenology[1], sky.treePhenology[2], sky.treePhenology[3]);
        gl.uniform4f(u.windDrift, cloudDriftX, cloudDriftY, cirrusDriftX, cirrusDriftY);
        gl.uniform2f(u.windDir, windDirX, windDirY);
        gl.uniform4f(u.breezeTime, gustX, gustY, breezePhase, swayTime);
        gl.uniform4f(u.seasonFx, sky.cirrusGain, sky.starGain, sky.breezeGain * this.windAmpMul, sky.winterFrost);
        const wb = this.weather.blend;
        gl.uniform4f(u.weather, wb.overcast, wb.rain, wb.snow, wb.mist);
        gl.uniform4f(u.weatherFx, wb.storm, this.weather.lightning, this.weather.lightningX, precipTime);

        const fogStrMain = Math.max(0, Math.min(1, wb.mist - Math.max(wb.rain, wb.snow) * 0.65));
        const weatherClear = 1.0 - Math.max(0, Math.min(0.92, wb.overcast * 0.72 + Math.max(wb.rain, wb.snow) * 0.85 + fogStrMain * 0.82));
        const realSunOcc = sky.dayVis * weatherClear > 0.005
            ? evalBodyCloudOcclusionCPU(sky.sunDir, sky.cloudCover, cloudDriftX, cloudDriftY)
            : 0;
        const realMoonOcc = sky.nightVis * weatherClear > 0.005
            ? evalBodyCloudOcclusionCPU(sky.moonDir, sky.cloudCover, cloudDriftX, cloudDriftY)
            : 0;
        gl.uniform2f(u.bodyOcc, realSunOcc, realMoonOcc);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    private tick = (now: number): void => {
        this.rafId = null;
        if (!this.isVisibleActive() || this.reducedMotion) return;

        const windDirDelta = Math.abs(Math.atan2(
            Math.sin(this.windTargetDirAngle - this.windDirAngle),
            Math.cos(this.windTargetDirAngle - this.windDirAngle)
        ));
        const skyGliding =
            this.hourGlide !== null ||
            this.dayGlide !== null ||
            Math.abs(this.windTargetAmp - this.windAmpMul) > 0.01 ||
            windDirDelta > 0.01 ||
            this.windAmpMul > 1.05;
        if (
            this.dropsActive ||
            skyGliding ||
            this.weather.needsHighFps() ||
            now - this.lastPaintMs >= CALM_FRAME_MS
        ) {
            this.renderOnce(now);
            this.lastPaintMs = now;
        }

        this.rafId = requestAnimationFrame(this.tick);
    };
}
