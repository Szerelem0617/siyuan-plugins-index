/**
 * water-canvas.ts
 *
 * IndexOS 主页 3A 级交互液态水面引擎（WebGL1 实时光学折射 + 8 邻域各向同性波动方程 PDE）：
 * - 平静态：丝滑纯净的 IndexOS 蓝金纵深大气渐变（无多余条纹/圆圈），自动休眠 rAF（0% CPU/GPU）；
 * - 交互态：捕获阶段监听全页左键点击，注入墨西哥帽形真实落水冲击 + 回弹微滴；
 * - 物理渲染：8 邻域各向同性波动方程求解真实波纹扩散、双波干涉与 Neumann 镜面反弹（页面四边 + 全不透明组件），
 *   通过 signed-sqrt 压缩法线上传 GPU，在片元着色器中完成斯涅尔定律 RGB 微色散折射、
 *   Blinn-Phong 湿润高光波峰与深海皇家蓝波谷阴影；
 * - 同时提供轻量指针追踪，驱动上方 Liquid Glass 玻璃组件的动态镜面折射高光。
 */

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
    v_uv = a_pos * 0.5 + 0.5;
    v_uv.y = 1.0 - v_uv.y;
    gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;

varying vec2 v_uv;
uniform sampler2D u_waveTex;
uniform vec2 u_resolution;
uniform vec2 u_texel;
uniform float u_dark;
uniform vec4 u_seed;

vec2 decodeSignedSqrt(vec2 enc) {
    vec2 s = enc * 2.0 - 1.0;
    return sign(s) * s * s;
}

float softBlob(vec2 uv, vec2 center, vec2 radius) {
    vec2 d = (uv - center) / radius;
    float r2 = dot(d, d);
    return exp(-r2 * 1.9);
}

// 丝滑纯净的 IndexOS 氛围纵深渐变 + 极微弱有机焦散肌理（供波纹实时折射弯曲，平静态克制清澈）
vec3 sampleIndexGradient(vec2 uv) {
    vec2 p = clamp(uv, 0.0, 1.0);
    float y = p.y;

    // 极轻的连续有机水底光影起伏（仅 1.5% 对比度，平静时不喧宾夺主，水波经过时产生真实折射变形）
    float micro =
        sin(p.x * 11.5 + p.y * 6.2 + u_seed.x * 6.28) * 0.5 +
        cos(p.x * 7.3 - p.y * 9.8 + u_seed.y * 6.28) * 0.5;

    if (u_dark > 0.5) {
        vec3 cTop = vec3(0.028, 0.048, 0.094);
        vec3 cMid = vec3(0.048, 0.090, 0.168);
        vec3 cBot = vec3(0.078, 0.148, 0.268);
        vec3 col = mix(cTop, cMid, smoothstep(0.0, 0.54, y));
        col = mix(col, cBot, smoothstep(0.46, 1.0, y));

        float skyPocket = softBlob(p, vec2(0.18 + u_seed.x * 0.18, 0.22 + u_seed.y * 0.14), vec2(0.55, 0.44));
        float royalPocket = softBlob(p, vec2(0.76 - u_seed.x * 0.14, 0.78), vec2(0.58, 0.46));
        float goldMist = softBlob(p, vec2(0.74 - u_seed.z * 0.22, 0.34 + u_seed.w * 0.18), vec2(0.42, 0.34));

        col += vec3(0.06, 0.16, 0.26) * skyPocket * 0.42;
        col += vec3(0.06, 0.11, 0.22) * royalPocket * 0.38;
        col += vec3(0.16, 0.11, 0.04) * goldMist * 0.22;
        col += vec3(0.012, 0.022, 0.036) * micro * 0.32;
        return col;
    }

    // 浅色模式：顶部纯净晨雾白（无缝衔接题头图羽化）→ 中段极浅冰蓝 → 底部沉静冰湖蓝
    vec3 cTop = vec3(0.982, 0.992, 1.000);
    vec3 cUpper = vec3(0.935, 0.968, 0.994);
    vec3 cMid = vec3(0.862, 0.928, 0.982);
    vec3 cBot = vec3(0.706, 0.828, 0.934);

    vec3 col = mix(cTop, cUpper, smoothstep(0.0, 0.30, y));
    col = mix(col, cMid, smoothstep(0.26, 0.66, y));
    col = mix(col, cBot, smoothstep(0.62, 1.0, y));

    // 柔和非对称蓝金空气光团（克制高级，打破死板水平色带）
    float iceCloud = softBlob(p, vec2(0.78 - u_seed.x * 0.24, 0.24 + u_seed.y * 0.14), vec2(0.54, 0.42));
    float lakeDepth = softBlob(p, vec2(0.28 + u_seed.z * 0.44, 0.94), vec2(0.62, 0.40));
    float dawnGold = softBlob(p, vec2(0.20 + u_seed.w * 0.56, 0.40 + u_seed.y * 0.16), vec2(0.42, 0.32));

    col = mix(col, vec3(0.755, 0.865, 0.960), iceCloud * 0.26);
    col = mix(col, vec3(0.585, 0.735, 0.875), lakeDepth * 0.28);
    col = mix(col, vec3(0.955, 0.920, 0.845), dawnGold * 0.14);

    // 极微弱水底明暗肌理（被水波折射时显现真实液态扭曲）
    col += vec3(0.008, 0.011, 0.015) * micro * (0.25 + 0.75 * smoothstep(0.12, 0.85, y));
    return col;
}

void main() {
    // 5 点平滑采样法线与高度，彻底消除低分辨率网格锯齿，输出 4K 丝滑曲面
    vec4 sC = texture2D(u_waveTex, v_uv);
    vec4 sL = texture2D(u_waveTex, v_uv - vec2(u_texel.x, 0.0));
    vec4 sR = texture2D(u_waveTex, v_uv + vec2(u_texel.x, 0.0));
    vec4 sU = texture2D(u_waveTex, v_uv - vec2(0.0, u_texel.y));
    vec4 sD = texture2D(u_waveTex, v_uv + vec2(0.0, u_texel.y));

    vec2 nC = decodeSignedSqrt(sC.rg);
    vec2 nAvg = (
        nC * 0.44 +
        decodeSignedSqrt(sL.rg) * 0.14 +
        decodeSignedSqrt(sR.rg) * 0.14 +
        decodeSignedSqrt(sU.rg) * 0.14 +
        decodeSignedSqrt(sD.rg) * 0.14
    );
    float hC = (sC.b * 2.0 - 1.0);
    float waveEnergy = clamp(length(nAvg) * 3.2 + abs(hC) * 1.4, 0.0, 1.0);

    // 构造真实 3D 液面法线
    vec3 N = normalize(vec3(nAvg.x * 1.40, nAvg.y * 1.40, 1.0));

    // 1. 斯涅尔光学折射 + 微弱 RGB 棱镜色散（波峰处真实弯折背景渐变与光影）
    vec2 refractBase = nAvg * vec2(0.040, 0.040 * (u_resolution.x / max(1.0, u_resolution.y)));
    vec3 col;
    col.r = sampleIndexGradient(v_uv + refractBase * 1.10).r;
    col.g = sampleIndexGradient(v_uv + refractBase * 1.00).g;
    col.b = sampleIndexGradient(v_uv + refractBase * 0.90).b;

    if (waveEnergy > 0.002) {
        vec3 V = vec3(0.0, 0.0, 1.0);
        // 主光源（左上方天光）与次光源（右下方微暖反光）
        vec3 L1 = normalize(vec3(-0.46, -0.58, 0.67));
        vec3 H1 = normalize(L1 + V);
        vec3 L2 = normalize(vec3(0.54, 0.42, 0.72));
        vec3 H2 = normalize(L2 + V);

        float ndl1 = dot(N, L1);
        float baseNdl1 = L1.z;
        float slopeDelta = ndl1 - baseNdl1;

        float spec1 = pow(max(dot(N, H1), 0.0), 60.0);
        float spec2 = pow(max(dot(N, H2), 0.0), 22.0);
        float fresnel = pow(1.0 - max(N.z, 0.0), 2.3);

        if (u_dark > 0.5) {
            // 深色液面：克制的霓虹冰蓝湿润高光 + 深海暗影 + 极轻金芒
            float trough = max(0.0, -slopeDelta);
            float crest = max(0.0, slopeDelta);
            col *= (1.0 - trough * 0.56);
            col += vec3(0.20, 0.56, 0.88) * crest * 0.32;
            col += vec3(0.84, 0.94, 1.00) * spec1 * 0.62 * waveEnergy;
            col += vec3(0.88, 0.72, 0.42) * spec2 * 0.14 * waveEnergy;
            col += vec3(0.28, 0.68, 0.98) * fresnel * 0.32;
        } else {
            // 浅色液面：清澈皇家蓝水影 + 锐利湿润高光 + 棱镜微金反光
            float trough = max(0.0, -slopeDelta);
            float crest = max(0.0, slopeDelta);

            vec3 deepWaterTint = vec3(0.23, 0.45, 0.69);
            col = mix(col, deepWaterTint, clamp(trough * 0.46, 0.0, 0.23));
            col += vec3(0.95, 0.98, 1.00) * crest * 0.27;

            // 锐利湿润高光
            col += vec3(1.00, 1.00, 1.00) * spec1 * 0.56 * waveEnergy;
            // 次级微金折射反光
            col += vec3(0.94, 0.80, 0.52) * spec2 * 0.12 * waveEnergy;
            // 菲涅尔边缘液态光泽
            col += vec3(0.82, 0.92, 1.00) * fresnel * 0.30;
            // 水下焦散微提亮
            col += vec3(0.92, 0.97, 1.00) * max(0.0, hC) * 0.07;
        }
    }

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

const SIM_BASE_W = 216;
const WAVE_DAMPING = 0.968;
// 撞击页面边界或实体组件时的吸收系数（Robin 阻尼边界：约保留 50% 反射振幅，1~2 次清晰反弹后自然收束，避免反复来回弹）
const WALL_REFLECT = 0.78;
const BOUNDARY_DAMPING = 0.86;
const FIXED_DT = 1 / 60;
const SLEEP_ENERGY_THRESHOLD = 0.00035;

function isDarkTheme(): boolean {
    const html = document.documentElement;
    return html.getAttribute("data-theme-mode") === "dark" || document.body.classList.contains("theme-dark");
}

function prefersReducedMotion(): boolean {
    return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function encodeSignedSqrtByte(val: number): number {
    const clamped = Math.max(-1, Math.min(1, val));
    const compressed = Math.sign(clamped) * Math.sqrt(Math.abs(clamped));
    return Math.round((compressed * 0.5 + 0.5) * 255);
}

function isComputedBgOpaque(el: HTMLElement): boolean {
    const bg = window.getComputedStyle(el).backgroundColor;
    if (!bg || bg === "transparent") return false;
    const match = bg.match(/^rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+(?:\s*,\s*([\d.]+))?\s*\)$/);
    if (!match) return false;
    const alpha = match[1] === undefined ? 1 : Number(match[1]);
    return Number.isFinite(alpha) && alpha >= 0.92;
}

const SOLID_OBSTACLE_SELECTOR = [
    ".protyle-wysiwyg .indexos-glass-panel",
    ".protyle-wysiwyg .omni-pill",
    ".protyle-wysiwyg .av",
    ".protyle-wysiwyg .iframe",
    ".protyle-wysiwyg .code-block",
    ".protyle-wysiwyg .table",
    ".protyle-wysiwyg .bq",
    ".protyle-wysiwyg .callout",
    '.protyle-wysiwyg [data-type="NodeBlockQueryEmbed"]',
    '.protyle-wysiwyg [data-type="NodeHTMLBlock"]'
].join(", ");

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
    private program: WebGLProgram | null = null;
    private waveTex: WebGLTexture | null = null;
    private quadBuf: WebGLBuffer | null = null;
    private uResolution: WebGLUniformLocation | null = null;
    private uTexel: WebGLUniformLocation | null = null;
    private uDark: WebGLUniformLocation | null = null;
    private uSeed: WebGLUniformLocation | null = null;

    private readonly seed: [number, number, number, number];
    private simW = 0;
    private simH = 0;
    private h1 = new Float32Array(0);
    private h2 = new Float32Array(0);
    private obstacleMask = new Uint8Array(0);
    private obstaclesDirty = true;
    private texPixels = new Uint8Array(0);

    private width = 0;
    private height = 0;
    private dpr = 1;
    private rafId: number | null = null;
    private lastFrameMs = 0;
    private simAccum = 0;
    private pendingRebounds: ReturnType<typeof setTimeout>[] = [];
    private activeGlassCard: HTMLElement | null = null;
    private glassMoveRaf: number | null = null;
    private pendingGlassPos: { card: HTMLElement; x: number; y: number } | null = null;
    private scrollEl: HTMLElement | null = null;

    private destroyed = false;
    private enabled = true;
    private resizeObserver: ResizeObserver | null = null;
    private themeObserver: MutationObserver | null = null;

    constructor(host: HTMLElement) {
        this.host = host;
        this.seed = [Math.random(), Math.random(), Math.random(), Math.random()];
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

        if (this.gl && this.initWebGL(this.gl)) {
            this.updateSize();
            this.renderOnce();
        } else {
            this.canvas.style.display = "none";
        }

        this.host.addEventListener("pointerdown", this.handlePointerDown, { capture: true, passive: true });
        this.host.addEventListener("pointermove", this.handlePointerMove, { capture: true, passive: true });
        this.host.addEventListener("pointerleave", this.handlePointerLeave, { passive: true });
        this.scrollEl = this.host.querySelector<HTMLElement>(":scope > .protyle-content");
        this.scrollEl?.addEventListener("scroll", this.handleContentScroll, { passive: true });
        document.addEventListener("visibilitychange", this.handleVisibilityChange);

        if (typeof ResizeObserver !== "undefined") {
            this.resizeObserver = new ResizeObserver(() => {
                this.updateSize();
                if (this.enabled && !this.rafId) {
                    this.renderOnce();
                }
            });
            this.resizeObserver.observe(this.host);
        }

        this.themeObserver = new MutationObserver(() => {
            if (this.enabled && !this.rafId) {
                this.renderOnce();
            }
        });
        this.themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-theme-mode"]
        });
    }

    private initWebGL(gl: WebGLRenderingContext): boolean {
        const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
        const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
        if (!vs || !fs) return false;

        const prog = gl.createProgram();
        if (!prog) return false;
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

        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        this.waveTex = tex;

        this.uResolution = gl.getUniformLocation(prog, "u_resolution");
        this.uTexel = gl.getUniformLocation(prog, "u_texel");
        this.uDark = gl.getUniformLocation(prog, "u_dark");
        this.uSeed = gl.getUniformLocation(prog, "u_seed");
        const uTex = gl.getUniformLocation(prog, "u_waveTex");
        gl.uniform1i(uTex, 0);
        return true;
    }

    public setEnabled(next: boolean): void {
        if (this.enabled === next) return;
        this.enabled = next;
        this.canvas.style.display = next && this.program ? "" : "none";
        if (!next) {
            this.clearPendingRebounds();
            this.stopLoop();
            this.h1.fill(0);
            this.h2.fill(0);
            this.clearGlassCard();
        } else {
            this.updateSize();
            this.renderOnce();
        }
    }

    public syncRunState(): void {
        if (this.destroyed || !this.enabled || !this.program) {
            this.stopLoop();
            return;
        }
        if (document.hidden || this.host.classList.contains("fn__none") || !this.host.isConnected) {
            this.stopLoop();
            return;
        }
        this.renderOnce();
    }

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.clearPendingRebounds();
        this.stopLoop();
        if (this.glassMoveRaf !== null) {
            cancelAnimationFrame(this.glassMoveRaf);
            this.glassMoveRaf = null;
        }
        this.clearGlassCard();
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

        if (this.gl) {
            if (this.waveTex) this.gl.deleteTexture(this.waveTex);
            if (this.quadBuf) this.gl.deleteBuffer(this.quadBuf);
            if (this.program) this.gl.deleteProgram(this.program);
        }
        this.canvas.remove();
    }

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

    private updateSize(): void {
        const rect = this.host.getBoundingClientRect();
        const w = Math.max(1, Math.round(rect.width));
        const h = Math.max(1, Math.round(rect.height));
        const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
        if (w === this.width && h === this.height && dpr === this.dpr && this.simW > 0) return;

        this.width = w;
        this.height = h;
        this.dpr = dpr;
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);

        const nextSimW = SIM_BASE_W;
        const nextSimH = Math.max(96, Math.min(188, Math.round((SIM_BASE_W * h) / Math.max(1, w))));
        if (nextSimW !== this.simW || nextSimH !== this.simH) {
            this.simW = nextSimW;
            this.simH = nextSimH;
            const total = nextSimW * nextSimH;
            this.h1 = new Float32Array(total);
            this.h2 = new Float32Array(total);
            this.obstacleMask = new Uint8Array(total);
            this.texPixels = new Uint8Array(total * 4);
            this.packNeutralTexture();
        }
        this.obstaclesDirty = true;
    }

    private handleContentScroll = (): void => {
        this.obstaclesDirty = true;
    };

    /**
     * 扫描主页内实体组件（所有玻璃面板 Widget、搜索框、原生数据库 AV、表格、代码块、引述/标注、
     * iframe/嵌入块及其他不透明块），按真实圆角矩形轮廓栅格化到 obstacleMask，
     * 供波动方程在边界处做真实 Neumann 镜面反弹。
     */
    private refreshObstacleMask(): void {
        if (this.simW <= 0 || this.simH <= 0) return;
        this.obstaclesDirty = false;
        const mask = this.obstacleMask;
        mask.fill(0);

        const hostRect = this.host.getBoundingClientRect();
        if (hostRect.width <= 0 || hostRect.height <= 0) return;

        const targets = new Set<HTMLElement>();
        this.host.querySelectorAll<HTMLElement>(SOLID_OBSTACLE_SELECTOR).forEach(el => targets.add(el));
        this.host.querySelectorAll<HTMLElement>('.protyle-wysiwyg [data-type="NodeCustomBlock"] > .custom-block__content > *').forEach((el) => {
            if (el.classList.contains("hero-stage") || targets.has(el)) return;
            if (isComputedBgOpaque(el)) targets.add(el);
        });
        this.host.querySelectorAll<HTMLElement>(".protyle-wysiwyg > [data-node-id], .protyle-wysiwyg .sb > [data-node-id]").forEach((el) => {
            if (el.getAttribute("data-type") === "NodeCustomBlock" || el.getAttribute("data-type") === "NodeSuperBlock") return;
            if (isComputedBgOpaque(el)) targets.add(el);
        });

        const sw = this.simW;
        const sh = this.simH;
        const scaleX = sw / hostRect.width;
        const scaleY = sh / hostRect.height;
        const invScaleX = hostRect.width / sw;
        const invScaleY = hostRect.height / sh;

        for (const el of targets) {
            const r = el.getBoundingClientRect();
            if (r.width < 32 || r.height < 24) continue;
            if (r.bottom <= hostRect.top || r.top >= hostRect.bottom || r.right <= hostRect.left || r.left >= hostRect.right) continue;

            const rawRadius = parseFloat(window.getComputedStyle(el).borderTopLeftRadius);
            const rad = Number.isFinite(rawRadius) ? Math.min(rawRadius, r.width * 0.5, r.height * 0.5) : 0;
            const cx = r.left - hostRect.left + r.width * 0.5;
            const cy = r.top - hostRect.top + r.height * 0.5;
            const hx = Math.max(0, r.width * 0.5 - rad);
            const hy = Math.max(0, r.height * 0.5 - rad);

            const x0 = Math.max(0, Math.floor((r.left - hostRect.left) * scaleX));
            const x1 = Math.min(sw - 1, Math.ceil((r.right - hostRect.left) * scaleX));
            const y0 = Math.max(0, Math.floor((r.top - hostRect.top) * scaleY));
            const y1 = Math.min(sh - 1, Math.ceil((r.bottom - hostRect.top) * scaleY));

            for (let y = y0; y <= y1; y++) {
                const py = (y + 0.5) * invScaleY;
                const qy = Math.abs(py - cy) - hy;
                const row = y * sw;
                for (let x = x0; x <= x1; x++) {
                    const px = (x + 0.5) * invScaleX;
                    const qx = Math.abs(px - cx) - hx;
                    if (rad > 0.5) {
                        const dist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad;
                        if (dist > 0) continue;
                    } else if (qx > 0 || qy > 0) {
                        continue;
                    }
                    const idx = row + x;
                    mask[idx] = 1;
                    this.h1[idx] = 0;
                    this.h2[idx] = 0;
                }
            }
        }
    }

    private packNeutralTexture(): void {
        const px = this.texPixels;
        for (let i = 0; i < px.length; i += 4) {
            px[i] = 128;
            px[i + 1] = 128;
            px[i + 2] = 128;
            px[i + 3] = 255;
        }
    }

    private handleVisibilityChange = (): void => {
        if (document.hidden) {
            this.stopLoop();
        } else {
            this.syncRunState();
        }
    };

    private clearGlassCard(): void {
        if (this.activeGlassCard) {
            this.activeGlassCard.removeAttribute("data-glass-hover");
            this.activeGlassCard = null;
        }
    }

    /**
     * Liquid Glass 交互式光学镜面追踪：鼠标滑过玻璃面板或搜索胶囊时，高光沿玻璃表面与倒角平滑跟随。
     */
    private handlePointerMove = (ev: PointerEvent): void => {
        if (this.destroyed || !this.enabled || prefersReducedMotion()) return;
        const target = ev.target as HTMLElement | null;
        const card = target?.closest<HTMLElement>(".indexos-glass-panel, .omni-pill") || null;
        if (!card || !this.host.contains(card)) {
            this.clearGlassCard();
            return;
        }
        const rect = card.getBoundingClientRect();
        this.pendingGlassPos = {
            card,
            x: ev.clientX - rect.left,
            y: ev.clientY - rect.top
        };
        if (this.glassMoveRaf === null) {
            this.glassMoveRaf = requestAnimationFrame(() => {
                this.glassMoveRaf = null;
                const pos = this.pendingGlassPos;
                this.pendingGlassPos = null;
                if (!pos || this.destroyed || !this.enabled) return;
                if (this.activeGlassCard && this.activeGlassCard !== pos.card) {
                    this.activeGlassCard.removeAttribute("data-glass-hover");
                }
                this.activeGlassCard = pos.card;
                pos.card.setAttribute("data-glass-hover", "true");
                pos.card.style.setProperty("--glass-x", `${Math.round(pos.x)}px`);
                pos.card.style.setProperty("--glass-y", `${Math.round(pos.y)}px`);
            });
        }
    };

    private handlePointerLeave = (): void => {
        this.clearGlassCard();
    };

    private handlePointerDown = (ev: PointerEvent): void => {
        if (this.destroyed || !this.enabled || !this.program || ev.button !== 0 || prefersReducedMotion()) return;
        const rect = this.host.getBoundingClientRect();
        const nx = (ev.clientX - rect.left) / Math.max(1, rect.width);
        const ny = (ev.clientY - rect.top) / Math.max(1, rect.height);
        if (nx < 0 || ny < 0 || nx > 1 || ny > 1) return;

        // 每次点击前按需刷新障碍掩码，保证滚屏/切换后全不透明组件反弹边界精准对齐
        this.refreshObstacleMask();

        const gx = nx * (this.simW - 1);
        const gy = ny * (this.simH - 1);
        const ci = Math.round(gy) * this.simW + Math.round(gx);
        if (this.obstacleMask[ci] === 1) return;

        // 纯净正圆水滴，仅保留自然的力度微浮动（当前柔和下限 ~ 略低于原重磅上限）
        const mainStr = -(0.44 + Math.random() * 0.18);
        const mainRad = 3.9 + Math.random() * 0.7;

        this.dropImpulse(gx, gy, mainStr, mainRad);

        // 88ms 后同心物理回弹微滴
        const timer = setTimeout(() => {
            this.pendingRebounds = this.pendingRebounds.filter(t => t !== timer);
            if (this.destroyed || !this.enabled) return;
            this.dropImpulse(gx, gy, mainStr * 0.30, mainRad * 0.62);
            this.wakeLoop();
        }, 88);
        this.pendingRebounds.push(timer);

        this.wakeLoop();
    };

    /**
     * 纯净正圆墨西哥帽水滴冲击（自动避开不透明组件内部，保持绝对圆形波前）。
     */
    private dropImpulse(cx: number, cy: number, strength: number, radius: number): void {
        const sw = this.simW;
        const sh = this.simH;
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
                let profile: number;
                if (d < 1.0) {
                    profile = 0.5 * (1.0 + Math.cos(Math.PI * d));
                } else {
                    const t = (d - 1.0) / 0.45;
                    profile = -0.22 * Math.sin(Math.PI * t);
                }
                const next = this.h1[idx] + strength * profile;
                this.h1[idx] = Math.max(-1.2, Math.min(1.2, next));
            }
        }
    }

    private wakeLoop(): void {
        if (this.destroyed || !this.enabled || !this.program) return;
        if (this.rafId !== null) return;
        this.lastFrameMs = performance.now();
        this.simAccum = 0;
        this.rafId = requestAnimationFrame(this.tick);
    }

    /**
     * 8 邻域各向同性二维波动方程 + Neumann 镜面反弹边界：
     * 遇到页面四周边框或全不透明组件（mask === 1）时，镜像邻格高度（∂h/∂n = 0），波纹真实反弹回水面。
     */
    private stepWavePDE(): number {
        const sw = this.simW;
        const sh = this.simH;
        const h1 = this.h1;
        const h2 = this.h2;
        const mask = this.obstacleMask;
        let energy = 0;

        for (let y = 0; y < sh; y++) {
            const row = y * sw;
            const yUp = y > 0 ? y - 1 : 0;
            const yDn = y < sh - 1 ? y + 1 : sh - 1;
            const rowUp = yUp * sw;
            const rowDn = yDn * sw;

            for (let x = 0; x < sw; x++) {
                const i = row + x;
                if (mask[i] === 1) {
                    h2[i] = 0;
                    continue;
                }

                const hc = h1[i];
                const onEdge = x === 0 || x === sw - 1 || y === 0 || y === sh - 1;
                const xL = x > 0 ? x - 1 : 0;
                const xR = x < sw - 1 ? x + 1 : sw - 1;

                const iL = row + xL;
                const iR = row + xR;
                const iU = rowUp + x;
                const iD = rowDn + x;
                const iUL = rowUp + xL;
                const iUR = rowUp + xR;
                const iDL = rowDn + xL;
                const iDR = rowDn + xR;

                const wL = x === 0 || mask[iL] === 1;
                const wR = x === sw - 1 || mask[iR] === 1;
                const wU = y === 0 || mask[iU] === 1;
                const wD = y === sh - 1 || mask[iD] === 1;
                const hitWall = onEdge || wL || wR || wU || wD;

                const wallVal = hc * WALL_REFLECT;
                const hL = wL ? wallVal : h1[iL];
                const hR = wR ? wallVal : h1[iR];
                const hU = wU ? wallVal : h1[iU];
                const hD = wD ? wallVal : h1[iD];
                const hUL = (x === 0 || y === 0 || mask[iUL] === 1) ? wallVal : h1[iUL];
                const hUR = (x === sw - 1 || y === 0 || mask[iUR] === 1) ? wallVal : h1[iUR];
                const hDL = (x === 0 || y === sh - 1 || mask[iDL] === 1) ? wallVal : h1[iDL];
                const hDR = (x === sw - 1 || y === sh - 1 || mask[iDR] === 1) ? wallVal : h1[iDR];

                const avg = 0.20 * (hL + hR + hU + hD) + 0.05 * (hUL + hUR + hDL + hDR);
                const damp = hitWall ? BOUNDARY_DAMPING : WAVE_DAMPING;
                const val = (avg * 2.0 - h2[i]) * damp;
                h2[i] = val;
                energy += Math.abs(val);
            }
        }

        // 交换双缓冲
        this.h1 = h2;
        this.h2 = h1;
        return energy / (sw * sh);
    }

    private packNormalsToTexture(): void {
        const sw = this.simW;
        const sh = this.simH;
        const h = this.h1;
        const mask = this.obstacleMask;
        const px = this.texPixels;
        const normalGain = 2.05;

        for (let y = 0; y < sh; y++) {
            const yu = y > 0 ? y - 1 : 0;
            const yd = y < sh - 1 ? y + 1 : sh - 1;
            const row = y * sw;
            const rowU = yu * sw;
            const rowD = yd * sw;
            for (let x = 0; x < sw; x++) {
                const i = row + x;
                const off = i * 4;
                if (mask[i] === 1) {
                    px[off] = 128;
                    px[off + 1] = 128;
                    px[off + 2] = 128;
                    px[off + 3] = 255;
                    continue;
                }
                const hc = h[i];
                const xl = x > 0 ? x - 1 : 0;
                const xr = x < sw - 1 ? x + 1 : sw - 1;
                const hL = mask[row + xl] ? hc : h[row + xl];
                const hR = mask[row + xr] ? hc : h[row + xr];
                const hU = mask[rowU + x] ? hc : h[rowU + x];
                const hD = mask[rowD + x] ? hc : h[rowD + x];
                const nx = (hL - hR) * normalGain;
                const ny = (hU - hD) * normalGain;
                const hv = Math.max(-1, Math.min(1, hc));

                px[off] = encodeSignedSqrtByte(nx);
                px[off + 1] = encodeSignedSqrtByte(ny);
                px[off + 2] = Math.round((hv * 0.5 + 0.5) * 255);
                px[off + 3] = 255;
            }
        }
    }

    private renderOnce(): void {
        const gl = this.gl;
        if (!gl || !this.program || !this.waveTex || this.simW <= 0 || this.simH <= 0) return;

        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.useProgram(this.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.waveTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.simW, this.simH, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.texPixels);

        gl.uniform2f(this.uResolution, this.canvas.width, this.canvas.height);
        gl.uniform2f(this.uTexel, 1 / this.simW, 1 / this.simH);
        gl.uniform1f(this.uDark, isDarkTheme() ? 1.0 : 0.0);
        gl.uniform4f(this.uSeed, this.seed[0], this.seed[1], this.seed[2], this.seed[3]);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    private tick = (now: number): void => {
        this.rafId = null;
        if (this.destroyed || !this.enabled || !this.program) return;
        if (document.hidden || this.host.classList.contains("fn__none") || !this.host.isConnected) return;

        if (this.obstaclesDirty) {
            this.refreshObstacleMask();
        }
        const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameMs) / 1000));
        this.lastFrameMs = now;
        this.simAccum += dt;

        let energy = 1;
        let steps = 0;
        while (this.simAccum >= FIXED_DT && steps < 2) {
            energy = this.stepWavePDE();
            this.simAccum -= FIXED_DT;
            steps++;
        }

        if (steps > 0) {
            if (energy < SLEEP_ENERGY_THRESHOLD && this.pendingRebounds.length === 0) {
                this.h1.fill(0);
                this.h2.fill(0);
                this.packNeutralTexture();
                this.renderOnce();
                return; // 水面恢复静谧，彻底停止 rAF（0% 后台占用）
            }
            this.packNormalsToTexture();
            this.renderOnce();
        }

        this.rafId = requestAnimationFrame(this.tick);
    };
}
