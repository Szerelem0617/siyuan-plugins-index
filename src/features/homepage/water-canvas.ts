/**
 * water-canvas.ts
 *
 * Index 主页「天光云影」3D 镜湖映天水面控制器（纯 WebGL1，零 CPU 模拟网格、零纹理上传、零外部依赖）：
 * 模块化架构位于 `./water/`：
 * - `water/noise-atlas.ts`：256×256 无缝 Perlin-Worley 噪声图集预烘焙
 * - `water/tree-atlas.ts`：1024×1024 静态枝雪图集 + 256×256 高清叶形模板 + 全量 3D 独立叶片记录
 * - `water/leaf-mesh.ts`：独立动态叶片 GPU 网格与离屏 FBO（共享风动方程，支持春芽生长、深秋逐片原位飘落与时光倒流归枝）
 * - `water/sky-model.ts`：24 小时昼夜、四季连续演化与无跳变连续日/月轨道
 * - `water/weather-model.ts`：6 态天气系统、平滑过渡状态机与远景云底闪电脉冲
 * - `water/drop-pool.ts`：3D 湖平面点击波包环形缓冲（与着色器同源反投影）
 * - `water/shaders.ts`：统一斜视 3D 波面反射、4 层多态体积云、统一树体大气光照与雨雪雾电着色器
 * - `water/sky-control.ts`：与 Hero 实时时钟/日期/天气内联控件共享的平滑过渡状态总线
 */

import { BranchMeshRenderer } from "./water/branch-mesh";
import { LakeDropPool } from "./water/drop-pool";
import { LakeIcePool } from "./water/floating-ice";
import { getUniformLocations, linkWebGLProgram } from "./water/gl-utils";
import { LeafMeshRenderer } from "./water/leaf-mesh";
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
import { SkyDomeRenderer } from "./water/sky-dome";
import { type SkyUniforms, evaluateSkyUniforms, getLocalDayHour, getLocalDayOfYear } from "./water/sky-model";
import { SurfaceLeafPool } from "./water/surface-leaves";
import { LEAF_SPRITE_H, LEAF_SPRITE_W, MIN_TREE_YEAR, evaluateTreeAge, evaluateTreeGrowth, getOrBuildTreeAssets } from "./water/tree-atlas";
import {
    type WeatherKind,
    type WeatherMode,
    WeatherTransitionController,
    applyWeatherToSky,
    evaluateAutoWeather
} from "./water/weather-model";

// 全局恒定 30fps（29ms 阈值避开 60Hz VSync 拍频抖动，彻底消除 30↔60fps 档位切帧与 Electron 毛玻璃高频重绘开销）
const TARGET_FRAME_MS = 29;
// 限制 WebGL 内部像素上限（约 1162×654），在高分屏下显著降低片元填充与毛玻璃重绘压力，云水画质零感知损失
const MAX_CANVAS_PIXELS = 760_000;
const BODY_OCC_REFRESH_MS = 62;
const PRECIP_PERIOD_SEC = 120;
const GRIMOIRE_CLICK_WINDOW_MS = 650;
const GRIMOIRE_DURATION_SEC = 3.8;
const CLICK_IGNORE_SELECTOR = `.index-home-corner-bar, .hero-sky-trigger, .hero-sky-popover, .protyle-wysiwyg .index-glass-panel, .protyle-wysiwyg .omni-pill, .protyle-wysiwyg .av`;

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

function shortestCircularDelta(from: number, to: number, period: number): number {
    let d = ((to - from) % period + period) % period;
    if (d > period * 0.5) d -= period;
    return d;
}

/**
 * 零延迟自适应指数追赶：t=0 即以最大初速度起动（彻底消除 ease-in-out 前 1.5~2s 停滞感）；
 * 连续多次调节目标时自动原地合并为单条平滑轨迹，不重置速度、不叠加计时器、不增加额外渲染开销。
 */
function stepChase(
    cur: number,
    target: number,
    dtSec: number,
    opts: { maxSpan: number; fastRate: number; slowRate: number; eps: number; wrapPeriod?: number }
): { value: number; moving: boolean } {
    const diff = opts.wrapPeriod
        ? shortestCircularDelta(cur, target, opts.wrapPeriod)
        : target - cur;
    if (Math.abs(diff) <= opts.eps) {
        return { value: target, moving: false };
    }
    const spanT = Math.min(1, Math.abs(diff) / opts.maxSpan);
    const rate = opts.fastRate - spanT * (opts.fastRate - opts.slowRate);
    const alpha = 1 - Math.exp(-dtSec * rate);
    const raw = cur + diff * alpha;
    const value = opts.wrapPeriod
        ? ((raw % opts.wrapPeriod) + opts.wrapPeriod) % opts.wrapPeriod
        : raw;
    return { value, moving: true };
}

export interface HomeWaterSurfaceOptions {
    initialWeather?: WeatherMode;
    onWeatherChange?: (mode: WeatherMode) => void;
}

const MAIN_UNIFORM_SPEC = {
    resolution: "u_resolution",
    dark: "u_dark",
    dropActive: "u_dropActive",
    drops: "u_drops[0]",
    grimoire: "u_grimoire",
    seed: "u_seed",
    horizon: "u_horizon",
    midSky: "u_midSky",
    sunTint: "u_sunTint",
    deepWater: "u_deepWater",
    skyParams: "u_skyParams",
    sunDir: "u_sunDir",
    moonDir: "u_moonDir",
    domLightDir: "u_domLightDir",
    cloudMood: "u_cloudMood",
    seasonWeights: "u_seasonWeights",
    treePhenology: "u_treePhenology",
    windDrift: "u_windDrift",
    windDir: "u_windDir",
    breezeTime: "u_breezeTime",
    seasonFx: "u_seasonFx",
    weather: "u_weather",
    weatherFx: "u_weatherFx",
    bodyOcc: "u_bodyOcc",
    leafActive: "u_leafActive",
    leafBounds: "u_leafBounds",
    treeAge: "u_treeAge",
    surfLeafActive: "u_surfLeafActive",
    surfFgBounds: "u_surfFgBounds",
    surfReflBounds: "u_surfReflBounds",
    surfRippleBounds: "u_surfRippleBounds",
    sLeafA: "u_sLeafA[0]",
    sLeafB: "u_sLeafB[0]",
    sLeafC: "u_sLeafC[0]",
    sLeafD: "u_sLeafD[0]",
    iceActive: "u_iceActive",
    icePos: "u_icePos[0]",
    iceState: "u_iceState[0]"
} as const;

type ShaderUniforms = Record<keyof typeof MAIN_UNIFORM_SPEC, WebGLUniformLocation | null>;

function isDarkTheme(): boolean {
    return document.documentElement.getAttribute("data-theme-mode") === "dark";
}

export class HomeWaterSurface {
    private readonly host: HTMLElement;
    private readonly canvas: HTMLCanvasElement;
    private readonly gl: WebGLRenderingContext | null;
    private readonly drops = new LakeDropPool();
    private readonly surfaceLeaves = new SurfaceLeafPool();
    private readonly icePool = new LakeIcePool();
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
    private branchMesh: BranchMeshRenderer | null = null;
    private leafSpriteTex: WebGLTexture | null = null;
    private leafMesh: LeafMeshRenderer | null = null;
    private skyDome: SkyDomeRenderer | null = null;
    private quadBuf: WebGLBuffer | null = null;
    private posLoc = 0;
    private leafSimTimeSec = 0;
    private contextLost = false;

    private dark = isDarkTheme();
    private todayYear = new Date().getFullYear();
    private skyDirty = true;
    private cachedSky: SkyUniforms | null = null;
    private cachedSkyHour = -1;
    private cachedSkyDay = -1;
    private cachedSkyDark = false;
    private cachedWbOvercast = -1;
    private cachedWbRain = -1;
    private cachedWbSnow = -1;
    private cachedWbMist = -1;
    private cachedWbStorm = -1;
    private cachedSunOcc = 0;
    private cachedMoonOcc = 0;
    private lastBodyOccMs = 0;

    private unsubSkyControl: (() => void) | null = null;
    private unsubWeatherHandler: (() => void) | null = null;
    private animHour: number;
    private animDay: number;
    private animAgeYear: number;
    private lastTargetHour: number | null;
    private lastTargetDay: number | null;
    private lastTargetYear: number | null;
    private skyChasing = false;
    private lastSkyStepMs = 0;
    private resolvedWind = 1.0;
    private windAmpMul = 1.0;
    private windSpeedMul = 1.0;
    private windTargetAmp = 1.0;
    private windTargetSpeed = 1.0;
    private prevWindTargetAmp = 1.0;
    private gustSurge = 0;
    private gustPeak = 0.45;
    private gustHoldLeft = 0;
    private gustBurstDelayLeft = -1;
    private gustCooldownSec = 18 + Math.random() * 12;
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
    private surfLeavesActive = false;
    private iceActive = false;
    private clickStreak = 0;
    private lastClickMs = 0;
    private grimoireX = 0;
    private grimoireY = 0;
    private grimoireStartMs = -1;
    private grimoireSeed = 0;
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
        this.lastTargetYear = initState.previewDate?.getFullYear() ?? null;
        this.animHour = initState.previewHour ?? getLocalDayHour();
        this.animDay = initState.previewDayOfYear ?? getLocalDayOfYear();
        const initYear = Math.max(MIN_TREE_YEAR, this.lastTargetYear ?? this.todayYear);
        this.animAgeYear = initYear + this.animDay / 365;
        const initResolved = this.resolveWeather(this.animDay, this.animHour, initYear);
        this.weather = new WeatherTransitionController(initResolved);
        syncSkyWeatherFromSurface(this.weatherMode, initResolved);
        this.resolvedWind = evaluateAutoWind(this.animDay, this.animHour, initYear, initResolved);
        this.windAmpMul = this.resolvedWind;
        this.windSpeedMul = windAmpToSpeed(this.resolvedWind);
        this.windTargetAmp = this.resolvedWind;
        this.windTargetSpeed = this.windSpeedMul;
        this.prevWindTargetAmp = this.resolvedWind;
        this.windDirAngle = evaluateAutoWindDir(this.animDay, this.animHour, initYear);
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
        this.canvas.className = "index-home-water-canvas";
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
            const nextYear = st.previewDate?.getFullYear() ?? null;
            const changed =
                st.previewHour !== this.lastTargetHour ||
                st.previewDayOfYear !== this.lastTargetDay ||
                nextYear !== this.lastTargetYear;
            if (!changed) return;

            this.lastTargetHour = st.previewHour;
            this.lastTargetDay = st.previewDayOfYear;
            this.lastTargetYear = nextYear;

            if (this.reducedMotion) {
                this.animHour = st.previewHour ?? getLocalDayHour();
                this.animDay = st.previewDayOfYear ?? getLocalDayOfYear();
                const snapYear = Math.max(MIN_TREE_YEAR, nextYear ?? this.todayYear);
                this.animAgeYear = snapYear + this.animDay / 365;
                this.skyChasing = false;
                this.skyDirty = true;
                if (this.isVisibleActive()) this.renderOnce();
                return;
            }

            // 多次连续调节直接合并到最新目标，由下一帧 rAF 统一推进（零同步重绘浪费、零速度重置）
            this.skyChasing = true;
            this.lastPaintMs = 0;
            this.ensureLoop();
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
            this.dark = isDarkTheme();
            this.skyDirty = true;
            if (this.isVisibleActive()) {
                this.lastPaintMs = 0;
                this.renderOnce();
            }
        });
        this.themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-theme-mode"]
        });
    }

    private initWebGL(gl: WebGLRenderingContext): boolean {
        const prog = linkWebGLProgram(gl, VERT_SRC, FRAG_SRC, "Main");
        if (!prog) return false;
        this.program = prog;
        gl.useProgram(prog);

        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        const loc = gl.getAttribLocation(prog, "a_pos");
        this.posLoc = loc;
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

        // 纹理单元 1：按需脏刷新的 GPU 枝干与雪脊骨架 FBO（平时 0ms 开销，跨年份丝滑抽枝变粗）
        const treeAssets = getOrBuildTreeAssets();
        this.branchMesh = new BranchMeshRenderer(gl, treeAssets);
        if (!this.branchMesh.ensureRendered(evaluateTreeGrowth(this.animAgeYear), evaluateTreeAge(this.animAgeYear))) {
            return false;
        }

        // 共享 512×256 高清叶片/枯叶/春樱模板图集（供树冠动态叶片网格使用）
        const leafSpriteTex = gl.createTexture();
        if (!leafSpriteTex) return false;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, leafSpriteTex);
        gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            LEAF_SPRITE_W,
            LEAF_SPRITE_H,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            treeAssets.leafSpriteAtlas
        );
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        this.leafSpriteTex = leafSpriteTex;

        // 纹理单元 2：独立动态树冠叶片离屏 FBO（双投影浮叶/春樱走零 FBO 解析 SDF Uniform）
        this.leafMesh = new LeafMeshRenderer(gl, treeAssets, leafSpriteTex, this.animDay);

        // 纹理单元 3：512×256 离线天穹体积云 FBO（15fps 平稳态刷新，将体积云算力直降 85%+）
        this.skyDome = new SkyDomeRenderer(gl);
        if (!this.skyDome.getTexture()) return false;
        this.skyDirty = true;

        gl.useProgram(prog);
        this.uniforms = getUniformLocations(gl, prog, MAIN_UNIFORM_SPEC);
        gl.uniform1i(gl.getUniformLocation(prog, "u_noiseTex"), 0);
        gl.uniform1i(gl.getUniformLocation(prog, "u_treeTex"), 1);
        gl.uniform1i(gl.getUniformLocation(prog, "u_leafTex"), 2);
        gl.uniform1i(gl.getUniformLocation(prog, "u_skyDomeTex"), 3);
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
            this.surfLeavesActive = false;
            this.surfaceLeaves.clear();
            this.iceActive = false;
            this.icePool.clear();
        } else if (this.isVisibleActive()) {
            this.updateSize();
            this.renderOnce();
            this.ensureLoop();
        }
    }

    private resolveWeather(dayOfYear: number, dayHour: number, year = this.lastTargetYear ?? this.todayYear): WeatherKind {
        if (this.weatherMode === "auto") {
            return evaluateAutoWeather(dayOfYear, dayHour, year);
        }
        return this.weatherMode;
    }

    public setWeather(mode: WeatherMode, immediate = false): void {
        const dayHour = this.lastTargetHour ?? getLocalDayHour();
        const dayOfYear = this.lastTargetDay ?? getLocalDayOfYear();
        const year = this.lastTargetYear ?? this.todayYear;
        const resolved = mode === "auto"
            ? evaluateAutoWeather(dayOfYear, dayHour, year)
            : mode;
        if (this.weatherMode === mode && this.weather.target === resolved && !immediate) return;
        this.weatherMode = mode;
        this.weather.setTarget(resolved, immediate || this.reducedMotion, false);
        this.skyDirty = true;
        syncSkyWeatherFromSurface(mode, resolved);
        if (this.isVisibleActive()) {
            this.lastPaintMs = 0;
            if (immediate || this.reducedMotion) this.renderOnce();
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

        this.branchMesh?.destroy(this.contextLost);
        this.branchMesh = null;
        this.leafMesh?.destroy(this.contextLost);
        this.leafMesh = null;
        this.skyDome?.destroy(this.contextLost);
        this.skyDome = null;
        this.surfaceLeaves.clear();
        this.icePool.clear();

        if (this.gl && !this.contextLost) {
            if (this.noiseTex) this.gl.deleteTexture(this.noiseTex);
            if (this.leafSpriteTex) this.gl.deleteTexture(this.leafSpriteTex);
            if (this.quadBuf) this.gl.deleteBuffer(this.quadBuf);
            if (this.program) this.gl.deleteProgram(this.program);
        }
        this.noiseTex = null;
        this.leafSpriteTex = null;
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
            this.surfLeavesActive = false;
            this.surfaceLeaves.clear();
            this.iceActive = false;
            this.icePool.clear();
            if (this.isVisibleActive()) this.renderOnce();
        } else {
            this.syncRunState();
        }
    };

    private handleContextLost = (ev: Event): void => {
        ev.preventDefault();
        this.contextLost = true;
        this.stopLoop();
        this.branchMesh?.destroy(true);
        this.branchMesh = null;
        this.leafMesh?.destroy(true);
        this.leafMesh = null;
        this.skyDome?.destroy(true);
        this.skyDome = null;
        this.cachedSky = null;
        this.skyDirty = true;
        this.surfaceLeaves.clear();
        this.icePool.clear();
        this.program = null;
        this.uniforms = null;
        this.noiseTex = null;
        this.leafSpriteTex = null;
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
            this.todayYear = new Date().getFullYear();
            this.dark = isDarkTheme();
            this.skyDirty = true;
            this.syncRunState();
        }
    };

    private handleWindowBlur = (): void => {
        this.windowFocused = false;
        this.stopLoop();
    };

    private handleWindowFocus = (): void => {
        this.windowFocused = true;
        this.todayYear = new Date().getFullYear();
        this.syncRunState();
    };

    private stopLoop(): void {
        if (this.rafId !== null) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
        this.lastSkyStepMs = 0;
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

        const now = performance.now();
        if (now - this.lastClickMs <= GRIMOIRE_CLICK_WINDOW_MS) {
            this.clickStreak++;
        } else {
            this.clickStreak = 1;
        }
        this.lastClickMs = now;
        if (this.clickStreak >= 5) {
            this.clickStreak = 0;
            this.grimoireX = nx;
            this.grimoireY = ny;
            this.grimoireStartMs = now;
            this.grimoireSeed = Math.random() * Math.PI * 2;
            if (this.iceActive) {
                this.icePool.applyWaveImpulse(nx, ny);
                this.icePool.applyWaveImpulse(nx, ny);
            }
        } else {
            this.drops.spawn(nx, ny, now);
            if (this.iceActive) {
                this.icePool.applyWaveImpulse(nx, ny);
            }
            this.dropsActive = true;
        }
        this.lastPaintMs = 0;
        this.ensureLoop();
    };

    private renderOnce(nowMs = performance.now()): void {
        const gl = this.gl;
        const u = this.uniforms;
        if (!gl || !u || this.contextLost || !this.program || !this.noiseTex || !this.branchMesh || !this.skyDome || !this.quadBuf || this.canvas.width <= 0 || this.canvas.height <= 0) return;

        this.dropsActive = this.drops.sync(nowMs);

        const targetH = this.lastTargetHour ?? getLocalDayHour();
        const targetD = this.lastTargetDay ?? getLocalDayOfYear();
        const targetYear = Math.max(MIN_TREE_YEAR, this.lastTargetYear ?? this.todayYear);
        const targetAgeYear = targetYear + targetD / 365;
        const dtSky = this.lastSkyStepMs > 0 ? Math.min(0.08, Math.max(0.004, (nowMs - this.lastSkyStepMs) / 1000)) : 0.016;
        this.lastSkyStepMs = nowMs;

        const prevAnimDay = this.animDay;
        if (this.reducedMotion) {
            this.animHour = targetH;
            this.animDay = targetD;
            this.animAgeYear = targetAgeYear;
            this.skyChasing = false;
        } else {
            const hStep = stepChase(this.animHour, targetH, dtSky, {
                maxSpan: 16,
                fastRate: 0.72,
                slowRate: 0.44,
                eps: 0.004
            });
            const dStep = stepChase(this.animDay, targetD, dtSky, {
                maxSpan: 140,
                fastRate: 0.68,
                slowRate: 0.42,
                eps: 0.04,
                wrapPeriod: 365
            });
            const yStep = stepChase(this.animAgeYear, targetAgeYear, dtSky, {
                maxSpan: 22,
                fastRate: 0.72,
                slowRate: 0.46,
                eps: 0.004
            });
            this.animHour = hStep.value;
            this.animDay = dStep.value;
            this.animAgeYear = yStep.value;
            this.skyChasing = hStep.moving || dStep.moving || yStep.moving;
            this.leafSimTimeSec += dtSky;
        }

        const treeGrowth = evaluateTreeGrowth(this.animAgeYear);
        const treeAge = evaluateTreeAge(this.animAgeYear);

        const dayHour = ((this.animHour % 24) + 24) % 24;
        const dayOfYear = this.animDay;
        const dayDelta = shortestCircularDelta(prevAnimDay, dayOfYear, 365);
        const dark = this.dark;
        if (this.weatherMode === "auto") {
            const resolved = evaluateAutoWeather(targetD, targetH, targetYear);
            if (resolved !== this.weather.target) {
                const slowNatural = this.lastTargetHour === null && this.lastTargetDay === null && this.lastTargetYear === null;
                this.weather.setTarget(resolved, this.reducedMotion, slowNatural);
                syncSkyWeatherFromSurface("auto", resolved);
            }
        }
        {
            const nextWind = evaluateAutoWind(targetD, targetH, targetYear, this.weather.target);
            if (Math.abs(nextWind - this.resolvedWind) > 0.015) {
                this.resolvedWind = nextWind;
                this.windTargetAmp = nextWind;
                this.windTargetSpeed = windAmpToSpeed(nextWind);
            }
            this.windTargetDirAngle = evaluateAutoWindDir(targetD, targetH, targetYear);
        }
        if (this.reducedMotion) {
            this.weather.setTarget(this.weather.target, true);
            this.windAmpMul = this.windTargetAmp;
            this.windSpeedMul = this.windTargetSpeed;
            this.windDirAngle = this.windTargetDirAngle;
            this.gustSurge = 0;
            this.gustHoldLeft = 0;
            this.gustBurstDelayLeft = -1;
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

            // 秋冬季大风阵风关联事件：提高起吹环境风阈（>= 0.96）、降低触发频率（34~56s 冷却，微风更稀），
            // 仅在大风/骤雨时高频、大批量落叶；微风下偶发轻吹 3~5 片保持静谧克制。
            const canGustShed = !this.skyChasing && Boolean(this.leafMesh?.canTriggerGustShed(dayOfYear));
            if (canGustShed && this.windTargetAmp - this.prevWindTargetAmp >= 0.30 && this.windTargetAmp >= 1.15) {
                this.gustCooldownSec = Math.min(this.gustCooldownSec, 0.45);
            }
            this.prevWindTargetAmp = this.windTargetAmp;

            if (this.gustHoldLeft > 0) {
                this.gustHoldLeft = Math.max(0, this.gustHoldLeft - dtWind);
                this.gustSurge += (this.gustPeak - this.gustSurge) * (1 - Math.exp(-dtWind * 3.8));
            } else if (this.gustSurge > 0.005) {
                this.gustSurge *= Math.exp(-dtWind * 1.15);
            } else {
                this.gustSurge = 0;
            }

            if (canGustShed && this.windAmpMul >= 0.96 && this.gustHoldLeft <= 0 && this.gustBurstDelayLeft < 0) {
                const windExcess = Math.max(0, (this.windAmpMul - 0.96) / 1.04);
                const gustRate = 0.45 + Math.pow(windExcess, 1.35) * 1.45;
                this.gustCooldownSec -= dtWind * gustRate;
                if (this.gustCooldownSec <= 0) {
                    this.gustPeak = 0.34 + windExcess * 0.44 + Math.random() * 0.16;
                    this.gustHoldLeft = 0.90 + Math.random() * 0.40;
                    this.gustBurstDelayLeft = 0.18;
                    this.gustCooldownSec = 34 + Math.random() * 22;
                }
            }

            const windStep = dtWind * (this.windSpeedMul + this.gustSurge * 0.55);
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
        const wb = this.weather.blend;
        const skyNeedsEval =
            !this.cachedSky ||
            this.skyDirty ||
            dark !== this.cachedSkyDark ||
            Math.abs(dayHour - this.cachedSkyHour) > 0.0005 ||
            Math.abs(dayOfYear - this.cachedSkyDay) > 0.001 ||
            Math.abs(wb.overcast - this.cachedWbOvercast) > 0.0005 ||
            Math.abs(wb.rain - this.cachedWbRain) > 0.0005 ||
            Math.abs(wb.snow - this.cachedWbSnow) > 0.0005 ||
            Math.abs(wb.mist - this.cachedWbMist) > 0.0005 ||
            Math.abs(wb.storm - this.cachedWbStorm) > 0.0005;
        if (skyNeedsEval) {
            this.cachedSky = applyWeatherToSky(
                evaluateSkyUniforms(dayHour, dayOfYear, dark, Date.now()),
                wb,
                dark
            );
            this.cachedSkyHour = dayHour;
            this.cachedSkyDay = dayOfYear;
            this.cachedSkyDark = dark;
            this.cachedWbOvercast = wb.overcast;
            this.cachedWbRain = wb.rain;
            this.cachedWbSnow = wb.snow;
            this.cachedWbMist = wb.mist;
            this.cachedWbStorm = wb.storm;
        }
        const sky = this.cachedSky!;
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

        // 实时统一风力（基础季节风 × 天气风 × 阵风脉冲，枝干/湖波/落叶三端共享）
        const aspect = this.canvas.width / Math.max(1, this.canvas.height);
        const windStrength = Math.max(0.30, Math.min(3.0, sky.breezeGain * this.windAmpMul + this.gustSurge));
        if (!this.reducedMotion && this.gustBurstDelayLeft >= 0) {
            this.gustBurstDelayLeft -= dtSky;
            if (this.gustBurstDelayLeft < 0 && !this.skyChasing) {
                const handoffs = this.leafMesh?.triggerWindGustBurst(
                    dayOfYear,
                    this.leafSimTimeSec,
                    windStrength,
                    sky.treePhenology[2],
                    3,
                    treeGrowth
                ) ?? [];
                if (handoffs.length > 0) {
                    this.surfaceLeaves.spawnFromTreeHandoffs(handoffs, windStrength, windDirX, aspect);
                }
            }
        }

        // 步进零 FBO 双投影 3D 落叶与画外春樱池（触水零延迟微涟漪 + 3D 刚体波面倾摆与点击波推开）
        const surfSync = this.surfaceLeaves.sync({
            dt: dtSky,
            nowMs,
            dayOfYear,
            witherAmt: sky.treePhenology[2],
            windStrength,
            windDirX,
            windDirY,
            breezePhase,
            seed: this.seed,
            aspect,
            skyChasing: this.skyChasing,
            reducedMotion: this.reducedMotion,
            dropsData: this.drops.uniformData,
            dropsActive: this.dropsActive
        });
        this.surfLeavesActive = surfSync.active;

        // 步进物理浮冰池（寒冬自然自上风侧漂入 / 测试生成，支持点击波推动与冰封止波）
        this.iceActive = this.icePool.sync({
            nowMs,
            dayOfYear,
            windAmp: windStrength,
            windDirX,
            windDirY,
            winterWeight: sky.seasonWeights[3],
            snowAmt: wb.snow,
            dayVis: sky.dayVis,
            skyChasing: this.skyChasing,
            reducedMotion: this.reducedMotion
        });

        // Pass 1A：按需脏刷新枝干与积雪骨架 FBO（平时 0ms，跨年份 60fps 丝滑生长、变粗与树皮纵裂演化）
        const treeTex = this.branchMesh.ensureRendered(treeGrowth, treeAge);
        if (!treeTex) return;

        // Pass 1B：离屏树冠叶片 FBO（仅渲染已长成枝梢上的挂枝/高空树叶，无叶期自动跳过）
        const snowCover = Math.max(sky.treePhenology[3], wb.snow * 0.92);
        const leafActive = this.leafMesh
            ? this.leafMesh.render({
                  width: this.canvas.width,
                  height: this.canvas.height,
                  dayOfYear,
                  dayDelta,
                  simTime: this.leafSimTimeSec,
                  reducedMotion: this.reducedMotion,
                  snowCover,
                  windStrength,
                  swayTime,
                  windDirX,
                  windDirY,
                  seed: this.seed,
                  seasonWeights: sky.seasonWeights,
                  witherAmt: sky.treePhenology[2],
                  treeGrowth
              })
            : false;

        // Pass 1C：512×256 天穹体积云离屏 FBO（平稳态 ~15fps 刷新，过渡/闪电/换肤即时更新；同步缓存云遮日/月）
        const skyForceRefresh =
            this.skyDirty ||
            this.skyChasing ||
            this.weather.needsHighFps() ||
            this.weather.lightning > 0.005 ||
            this.reducedMotion;
        if (skyForceRefresh || this.lastBodyOccMs === 0 || nowMs - this.lastBodyOccMs >= BODY_OCC_REFRESH_MS) {
            const fogStrMain = Math.max(0, Math.min(1, wb.mist - Math.max(wb.rain, wb.snow) * 0.65));
            const weatherClear = 1.0 - Math.max(0, Math.min(0.92, wb.overcast * 0.72 + Math.max(wb.rain, wb.snow) * 0.85 + fogStrMain * 0.82));
            this.cachedSunOcc = sky.dayVis * weatherClear > 0.005
                ? evalBodyCloudOcclusionCPU(sky.sunDir, sky.cloudCover, cloudDriftX, cloudDriftY)
                : 0;
            this.cachedMoonOcc = sky.nightVis * weatherClear > 0.005
                ? evalBodyCloudOcclusionCPU(sky.moonDir, sky.cloudCover, cloudDriftX, cloudDriftY)
                : 0;
            this.lastBodyOccMs = nowMs;
        }
        const skyDomeTex = this.skyDome.ensureRendered({
            nowMs,
            forceRefresh: skyForceRefresh,
            quadBuf: this.quadBuf,
            noiseTex: this.noiseTex,
            dark,
            seed: this.seed,
            horizon: sky.horizon,
            midSky: sky.midSky,
            zenith: sky.zenith,
            sunTint: sky.sunTint,
            cloudLit: sky.cloudLit,
            cloudShadow: sky.cloudShadow,
            skyParams: [sky.sunGlow, sky.cloudCover, sky.dayVis, sky.nightVis],
            sunDir: sky.sunDir,
            moonDir: sky.moonDir,
            domLightDir: sky.domLightDir,
            cloudMood: [sky.cloudMood[0], sky.cloudMood[1], sky.cloudMood[2], sky.moonIllum],
            windDrift: [cloudDriftX, cloudDriftY, cirrusDriftX, cirrusDriftY],
            seasonFx: [sky.cirrusGain, sky.starGain, windStrength, sky.winterFrost],
            weather: [wb.overcast, wb.rain, wb.snow, wb.mist],
            weatherFx: [wb.storm, this.weather.lightning, this.weather.lightningX, precipTime],
            bodyOcc: [this.cachedSunOcc, this.cachedMoonOcc]
        });
        if (!skyDomeTex) return;
        this.skyDirty = false;

        // Pass 2：主镜湖水面着色器（绑定主全屏四边形与 4 张纹理 + 零 FBO 解析 SDF 双投影落叶与浮冰 Uniform）
        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.useProgram(this.program);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
        gl.enableVertexAttribArray(this.posLoc);
        gl.vertexAttribPointer(this.posLoc, 2, gl.FLOAT, false, 0, 0);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, treeTex);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.leafMesh?.getTexture() ?? treeTex);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, skyDomeTex);

        const leafBounds = this.leafMesh ? this.leafMesh.getScreenBounds(aspect) : [0, 0, 0, 0];
        gl.uniform1f(u.leafActive, leafActive ? 1.0 : 0.0);
        gl.uniform4f(u.leafBounds, leafBounds[0], leafBounds[1], leafBounds[2], leafBounds[3]);
        gl.uniform1f(u.treeAge, treeAge);
        gl.uniform1f(u.surfLeafActive, this.surfLeavesActive ? 1.0 : 0.0);
        if (this.surfLeavesActive) {
            const fgB = this.surfaceLeaves.fgBounds;
            const rfB = this.surfaceLeaves.reflBounds;
            const rpB = this.surfaceLeaves.rippleBounds;
            gl.uniform4f(u.surfFgBounds, fgB[0], fgB[1], fgB[2], fgB[3]);
            gl.uniform4f(u.surfReflBounds, rfB[0], rfB[1], rfB[2], rfB[3]);
            gl.uniform4f(u.surfRippleBounds, rpB[0], rpB[1], rpB[2], rpB[3]);
            gl.uniform4fv(u.sLeafA, this.surfaceLeaves.dataA);
            gl.uniform4fv(u.sLeafB, this.surfaceLeaves.dataB);
            gl.uniform4fv(u.sLeafC, this.surfaceLeaves.dataC);
            gl.uniform4fv(u.sLeafD, this.surfaceLeaves.dataD);
        }
        gl.uniform1f(u.iceActive, this.iceActive ? 1.0 : 0.0);
        if (this.iceActive) {
            gl.uniform4fv(u.icePos, this.icePool.posData);
            gl.uniform4fv(u.iceState, this.icePool.stateData);
        }

        gl.uniform2f(u.resolution, this.canvas.width, this.canvas.height);
        gl.uniform1f(u.dark, dark ? 1.0 : 0.0);
        gl.uniform1f(u.dropActive, this.dropsActive ? 1.0 : 0.0);
        if (this.dropsActive) {
            gl.uniform4fv(u.drops, this.drops.uniformData);
        }
        let grimoireAge = -1.0;
        if (this.grimoireStartMs >= 0) {
            const elapsed = (nowMs - this.grimoireStartMs) / 1000;
            if (elapsed <= GRIMOIRE_DURATION_SEC) {
                grimoireAge = elapsed;
            } else {
                this.grimoireStartMs = -1;
            }
        }
        gl.uniform4f(u.grimoire, this.grimoireX, this.grimoireY, grimoireAge, this.grimoireSeed);
        gl.uniform4f(u.seed, this.seed[0], this.seed[1], this.seed[2], this.seed[3]);

        gl.uniform3f(u.horizon, sky.horizon[0], sky.horizon[1], sky.horizon[2]);
        gl.uniform3f(u.midSky, sky.midSky[0], sky.midSky[1], sky.midSky[2]);
        gl.uniform3f(u.sunTint, sky.sunTint[0], sky.sunTint[1], sky.sunTint[2]);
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
        gl.uniform4f(u.seasonFx, sky.cirrusGain, sky.starGain, windStrength, sky.winterFrost);
        gl.uniform4f(u.weather, wb.overcast, wb.rain, wb.snow, wb.mist);
        gl.uniform4f(u.weatherFx, wb.storm, this.weather.lightning, this.weather.lightningX, precipTime);
        gl.uniform2f(u.bodyOcc, this.cachedSunOcc, this.cachedMoonOcc);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    private tick = (now: number): void => {
        this.rafId = null;
        if (!this.isVisibleActive() || this.reducedMotion) return;

        if (this.lastPaintMs === 0 || now - this.lastPaintMs >= TARGET_FRAME_MS) {
            this.renderOnce(now);
            this.lastPaintMs = now;
        }

        this.rafId = requestAnimationFrame(this.tick);
    };
}
