/**
 * ============================================================================
 * ⚠️ 勿删 / DO NOT DELETE
 * ============================================================================
 * water/experimental/floating-ice.archive.ts
 *
 * 实验性「3D 镜湖物理浮冰（偏白低眩光 + 冰封止波 + 缓慢融化）」完整存档代码。
 *
 * 说明：
 * - 本文件故意不被插件主入口 import，因此 Vite / Rollup 打包时完全不占用插件体积（0 bytes）；
 * - 已经过初轮实测调优：压低了偏白顶面的正午高光与基础亮度（从刺眼纯白调为柔和冰珍珠白），
 *   保留了完整四层立体结构（水下青冰裙边阴影 / 垂直干舷冰壁 / 粒雪微起伏顶面 / 弯月面波光）
 *   以及冰封止波、水波推动扭矩、边缘向内热侵蚀融化全套物理逻辑。
 * - 后续接入寒冬自然触发或再度启用时，只需：
 *   1. 在 `water-canvas.ts` 引入 `LakeIcePool`，绑定 `u_iceActive` / `u_icePos[6]` / `u_iceState[6]`；
 *   2. 将 `FLOATING_ICE_GLSL_UNIFORMS`、`FLOATING_ICE_GLSL_FUNCS` 拼入 `shaders.ts`，
 *      在法线合成处调用 `evalIceWaveDamping`，在前景雾之前调用 `compositeFloatingIce`。
 * ============================================================================
 */

export const MAX_ICE_FLOES = 6;
const BASE_MELT_DURATION_SEC = 68;

interface IceFloeSlot {
    nx: number;
    ny: number;
    vx: number;
    vy: number;
    angle: number;
    vAngle: number;
    radius: number;
    thickness: number;
    melt: number;
    seed: number;
    active: boolean;
}

export class LakeIcePool {
    private readonly slots: IceFloeSlot[];
    public readonly posData = new Float32Array(MAX_ICE_FLOES * 4);
    public readonly stateData = new Float32Array(MAX_ICE_FLOES * 4);
    private lastStepMs = 0;

    constructor() {
        this.slots = Array.from({ length: MAX_ICE_FLOES }, () => ({
            nx: 0,
            ny: 0,
            vx: 0,
            vy: 0,
            angle: 0,
            vAngle: 0,
            radius: 0,
            thickness: 1,
            melt: 0,
            seed: 0,
            active: false
        }));
        this.clear();
    }

    public spawn(nowMs: number): void {
        let target = this.slots[0];
        for (let i = 0; i < MAX_ICE_FLOES; i++) {
            const s = this.slots[i];
            if (!s.active) {
                target = s;
                break;
            }
            if (s.melt > target.melt) {
                target = s;
            }
        }

        let bestX = 0.22 + Math.random() * 0.56;
        let bestY = 0.28 + Math.random() * 0.52;
        let bestMinDist = -1;
        for (let attempt = 0; attempt < 8; attempt++) {
            const cx = 0.14 + Math.random() * 0.72;
            const cy = 0.24 + Math.random() * 0.60;
            let minDist = 10;
            for (let i = 0; i < MAX_ICE_FLOES; i++) {
                const other = this.slots[i];
                if (!other.active || other === target) continue;
                const d = Math.hypot(cx - other.nx, cy - other.ny);
                if (d < minDist) minDist = d;
            }
            if (minDist > bestMinDist) {
                bestMinDist = minDist;
                bestX = cx;
                bestY = cy;
            }
        }

        target.nx = bestX;
        target.ny = bestY;
        target.vx = 0.0022 + Math.random() * 0.0018;
        target.vy = (Math.random() - 0.5) * 0.0012;
        target.angle = Math.random() * Math.PI * 2;
        target.vAngle = (Math.random() - 0.5) * 0.055;
        target.radius = 0.052 + Math.random() * 0.044;
        target.thickness = 0.78 + Math.random() * 0.44;
        target.melt = 0;
        target.seed = Math.random() * 100;
        target.active = true;
        if (this.lastStepMs === 0) this.lastStepMs = nowMs;
    }

    public applyWaveImpulse(clickNx: number, clickNy: number): void {
        for (let i = 0; i < MAX_ICE_FLOES; i++) {
            const s = this.slots[i];
            if (!s.active) continue;
            const dx = s.nx - clickNx;
            const dy = s.ny - clickNy;
            const dist = Math.hypot(dx, dy);
            if (dist < 0.005 || dist > 0.36) continue;
            const falloff = (1 - dist / 0.36) * (1 - dist / 0.36);
            const push = 0.012 * falloff;
            s.vx += (dx / dist) * push;
            s.vy += (dy / dist) * push * 0.65;
            s.vAngle += (dx * 0.7 - dy * 0.3 >= 0 ? 1 : -1) * 0.09 * falloff;
        }
    }

    public clear(): void {
        for (let i = 0; i < MAX_ICE_FLOES; i++) {
            this.slots[i].active = false;
            const off = i * 4;
            this.posData[off] = 0;
            this.posData[off + 1] = 0;
            this.posData[off + 2] = 0;
            this.posData[off + 3] = 0;
            this.stateData[off] = 1;
            this.stateData[off + 1] = 0;
            this.stateData[off + 2] = 0;
            this.stateData[off + 3] = 0;
        }
        this.lastStepMs = 0;
    }

    public sync(nowMs: number, windAmp: number, winterWeight: number, dayVis: number): boolean {
        const dt = this.lastStepMs > 0 ? Math.min(0.12, Math.max(0, (nowMs - this.lastStepMs) / 1000)) : 0.016;
        this.lastStepMs = nowMs;

        const meltSpeed = (1 / BASE_MELT_DURATION_SEC) * (1.0 - winterWeight * 0.35 + dayVis * 0.22);
        const targetWindVx = 0.0028 * Math.max(0.3, windAmp);
        const targetWindVy = -0.0004 * Math.max(0.3, windAmp);
        const drag = Math.exp(-dt * 1.45);
        const angDrag = Math.exp(-dt * 0.85);

        for (let i = 0; i < MAX_ICE_FLOES; i++) {
            const a = this.slots[i];
            if (!a.active) continue;
            for (let j = i + 1; j < MAX_ICE_FLOES; j++) {
                const b = this.slots[j];
                if (!b.active) continue;
                const dx = b.nx - a.nx;
                const dy = b.ny - a.ny;
                const dist = Math.hypot(dx, dy);
                const minSep = (a.radius + b.radius) * 0.85;
                if (dist > 0.001 && dist < minSep) {
                    const repel = (minSep - dist) * 0.08 * dt;
                    const rx = (dx / dist) * repel;
                    const ry = (dy / dist) * repel;
                    a.vx -= rx;
                    a.vy -= ry;
                    b.vx += rx;
                    b.vy += ry;
                }
            }
        }

        let anyActive = false;
        for (let i = 0; i < MAX_ICE_FLOES; i++) {
            const s = this.slots[i];
            const off = i * 4;
            if (!s.active) {
                this.stateData[off + 3] = 0;
                continue;
            }

            s.melt += dt * meltSpeed;
            if (s.melt >= 1.0) {
                s.active = false;
                this.stateData[off] = 1;
                this.stateData[off + 3] = 0;
                continue;
            }

            s.vx = targetWindVx + (s.vx - targetWindVx) * drag;
            s.vy = targetWindVy + (s.vy - targetWindVy) * drag;
            s.nx += s.vx * dt;
            s.ny += s.vy * dt;

            if (s.nx > 1.14) s.nx = -0.14;
            if (s.nx < -0.14) s.nx = 1.14;
            s.ny = Math.max(0.16, Math.min(0.92, s.ny));

            s.vAngle *= angDrag;
            s.angle = (s.angle + (s.vAngle + 0.012 * (s.seed % 2 > 1 ? 1 : -1)) * dt) % (Math.PI * 2);

            this.posData[off] = s.nx;
            this.posData[off + 1] = s.ny;
            this.posData[off + 2] = s.radius;
            this.posData[off + 3] = s.angle;

            this.stateData[off] = s.melt;
            this.stateData[off + 1] = s.seed;
            this.stateData[off + 2] = s.thickness;
            this.stateData[off + 3] = 1.0;
            anyActive = true;
        }
        return anyActive;
    }
}

export const FLOATING_ICE_GLSL_UNIFORMS = `
uniform float u_iceActive;
uniform vec4 u_icePos[6];
uniform vec4 u_iceState[6];
`;

/**
 * 柔和低眩光版 WebGL1 物理浮冰着色器片段（已压低日间白色亮度避免刺眼）：
 * - 顶面由刺眼纯白压低为柔和冰珍珠白 (0.78..0.85)，暗面偏冷灰冰蓝；
 * - 压低雪粒高光与湿冰镜面反射峰值，保留通透立体冰壁与水下青冰吃水层次。
 */
export const FLOATING_ICE_GLSL_FUNCS = `
float evalIceFloeSDF(vec2 p, float baseR, float melt, float seed) {
    float effR = baseR * (1.0 - melt * 0.66);
    float r = length(p);
    float ang = atan(p.y, p.x);

    float poly =
        cos(3.0 * ang + seed * 1.7) * 0.14 +
        sin(4.0 * ang - seed * 2.3) * 0.09 +
        cos(5.0 * ang + seed * 0.9) * 0.055;
    float crispness = 1.0 - melt * 0.68;
    vec2 nUv = p * 5.8 + vec2(seed * 0.17, seed * 0.31);
    float edgeNoise = (texture2D(u_noiseTex, nUv).r - 0.5) * 0.24 * crispness;
    float localR = effR * (1.0 + poly * mix(0.45, 1.0, crispness) + edgeNoise);
    return r - localR;
}

float evalIceWaveDamping(vec2 uv, float aspect) {
    float damp = 0.0;
    for (int i = 0; i < 6; i++) {
        vec4 st = u_iceState[i];
        if (st.w < 0.5) continue;
        vec4 pos = u_icePos[i];
        float melt = st.x;
        float depthScale = mix(0.58, 1.18, clamp(pos.y, 0.0, 1.0));
        float squash = mix(0.38, 0.65, clamp(pos.y, 0.0, 1.0));
        vec2 raw = vec2((uv.x - pos.x) * aspect, -(uv.y - pos.y) / squash) / depthScale;
        float bound = pos.z * 1.38;
        if (abs(raw.x) > bound || abs(raw.y) > bound) continue;
        float r = length(raw);
        float effR = pos.z * (1.0 - melt * 0.66);
        float m = smoothstep(effR * 1.25, effR * 0.72, r) * (1.0 - smoothstep(0.75, 1.0, melt));
        damp = max(damp, m);
    }
    return damp;
}

vec3 compositeFloatingIce(
    vec3 col,
    vec2 uv,
    float aspect,
    vec3 V,
    vec2 nTotal,
    float dayVis,
    float nightVis,
    float fireWeight,
    float sunShade,
    float moonShade
) {
    float bodyShade = max(sunShade, moonShade);
    vec3 L = normalize(vec3(u_domLightDir.x, max(0.28, u_domLightDir.y), u_domLightDir.z));
    vec3 H = normalize(L + V);

    // 柔和低眩光冰珍珠白（压低日间纯白亮度避免刺眼，与天空雾蓝自然融合）
    vec3 daySnowTop = mix(vec3(0.76, 0.82, 0.88), vec3(0.82, 0.87, 0.92), dayVis);
    daySnowTop = mix(daySnowTop, vec3(0.86, 0.78, 0.71), fireWeight * 0.40);
    vec3 nightSnowTop = mix(vec3(0.42, 0.52, 0.66), vec3(0.54, 0.64, 0.76), u_cloudMood.w);
    vec3 baseSnowCol = mix(daySnowTop, nightSnowTop, smoothstep(0.05, 0.85, nightVis));
    if (u_dark > 0.5) {
        baseSnowCol *= mix(0.76, 0.66, nightVis);
    }
    baseSnowCol *= (1.0 - bodyShade * 0.24);

    vec3 iceShadowCol = mix(
        mix(vec3(0.52, 0.65, 0.77), vec3(0.66, 0.61, 0.66), fireWeight * 0.38),
        vec3(0.22, 0.32, 0.45),
        smoothstep(0.05, 0.85, nightVis)
    );
    if (u_dark > 0.5) iceShadowCol *= 0.74;

    vec3 iceWallLit = mix(vec3(0.64, 0.76, 0.85), vec3(0.36, 0.49, 0.64), smoothstep(0.05, 0.85, nightVis));
    vec3 iceWallDark = mix(vec3(0.40, 0.56, 0.70), vec3(0.16, 0.26, 0.40), smoothstep(0.05, 0.85, nightVis));
    vec3 subIceTint = mix(vec3(0.24, 0.48, 0.60), vec3(0.11, 0.23, 0.34), smoothstep(0.05, 0.85, nightVis));

    for (int i = 0; i < 6; i++) {
        vec4 st = u_iceState[i];
        if (st.w < 0.5) continue;
        vec4 pos = u_icePos[i];
        float melt = st.x;
        float seed = st.y;
        float thickness = st.z;

        float depthScale = mix(0.58, 1.18, clamp(pos.y, 0.0, 1.0));
        float squash = mix(0.38, 0.65, clamp(pos.y, 0.0, 1.0));
        vec2 raw = vec2((uv.x - pos.x) * aspect, -(uv.y - pos.y) / squash) / depthScale;
        float bound = pos.z * 1.48;
        if (abs(raw.x) > bound || abs(raw.y) > bound) continue;

        float c = cos(pos.w);
        float s = sin(pos.w);
        vec2 pBase = vec2(raw.x * c - raw.y * s, raw.x * s + raw.y * c);
        float freeboard = 0.011 * thickness * (1.0 - melt * 0.74);
        vec2 rawTop = raw - vec2(0.0, freeboard);
        vec2 pTop = vec2(rawTop.x * c - rawTop.y * s, rawTop.x * s + rawTop.y * c);

        vec2 rawSub = raw + vec2(0.002, 0.013 * thickness * (1.0 - melt * 0.65));
        vec2 pSub = vec2(rawSub.x * c - rawSub.y * s, rawSub.x * s + rawSub.y * c);

        float dBase = evalIceFloeSDF(pBase, pos.z, melt, seed);
        float dTop = evalIceFloeSDF(pTop, pos.z * 0.96, melt, seed);
        float dSub = evalIceFloeSDF(pSub, pos.z * 1.12, melt, seed);

        float aa = 0.0028 / depthScale;
        float lifeFade = 1.0 - smoothstep(0.80, 1.0, melt);

        float subMask = smoothstep(aa * 4.5, -aa * 3.0, dSub) * lifeFade;
        if (subMask > 0.005) {
            float shadowAlpha = subMask * mix(0.38, 0.14, melt) * (u_dark > 0.5 ? 0.80 : 0.68);
            vec3 waterUnder = mix(u_deepWater * 0.72, subIceTint, smoothstep(-0.002, -0.024, dSub) * 0.64);
            col = mix(col, waterUnder, shadowAlpha);
        }

        float baseMask = smoothstep(aa, -aa, dBase);
        float topMask = smoothstep(aa, -aa, dTop);
        float wallMask = clamp(baseMask - topMask, 0.0, 1.0) * lifeFade;
        if (wallMask > 0.005) {
            float wallNoise = texture2D(u_noiseTex, pBase * 14.0 + vec2(seed * 0.23, 0.0)).g;
            vec3 wallCol = mix(iceWallDark, iceWallLit, 0.45 + wallNoise * 0.45);
            float wallAlpha = wallMask * mix(0.88, 0.46, melt);
            col = mix(col, wallCol, wallAlpha);
        }

        if (topMask > 0.005) {
            vec2 texUv = pTop * 9.5 + vec2(seed * 0.13, seed * 0.29);
            vec4 nTex = texture2D(u_noiseTex, texUv);
            vec4 nTex2 = texture2D(u_noiseTex, texUv * 2.3 + vec2(0.37, 0.71));

            float h0 = nTex.r * 0.65 + nTex2.g * 0.35;
            float hx = (nTex.g - 0.5) * 0.55 + (nTex2.r - 0.5) * 0.28;
            float hz = (nTex.b - 0.5) * 0.55 + (nTex2.a - 0.5) * 0.28;
            vec3 iceN = normalize(vec3(hx * (1.0 - melt * 0.45), 1.0, hz * (1.0 - melt * 0.45)));

            float ndl = clamp(dot(iceN, L) * 0.60 + 0.46, 0.0, 1.0);
            vec3 snowLitCol = mix(iceShadowCol, baseSnowCol, smoothstep(0.18, 0.92, ndl));
            float crustSpark = pow(max(dot(iceN, H), 0.0001), 44.0) * (1.0 - bodyShade * 0.65) * (0.12 + 0.18 * dayVis);
            snowLitCol += mix(u_sunTint, vec3(0.88, 0.93, 0.98), 0.55) * crustSpark * (1.0 - melt * 0.5);

            float rimDist = max(0.0, -dTop);
            float wetRim = 1.0 - smoothstep(0.0, mix(0.006, 0.026, melt), rimDist);
            float meltPool = smoothstep(0.68 - melt * 0.52, 0.86 - melt * 0.42, 1.0 - h0) * smoothstep(0.18, 0.85, melt);
            float wetness = clamp(wetRim * (0.35 + 0.65 * melt) + meltPool * 0.75, 0.0, 1.0);

            vec3 wetIceCol = mix(col, mix(iceWallLit, u_midSky, 0.35), 0.54);
            float wetSpec = pow(max(dot(iceN, H), 0.0001), 78.0) * wetness * (1.0 - bodyShade * 0.6);
            wetIceCol += vec3(0.88, 0.94, 0.98) * wetSpec * 0.24;

            vec3 finalTopCol = mix(snowLitCol, wetIceCol, wetness * 0.65);

            float coreOpacity = mix(0.88, 0.68, smoothstep(0.0, 0.75, melt)) * lifeFade;
            float edgeThin = mix(1.0, 0.58, wetRim * (0.3 + 0.7 * melt));
            float topAlpha = topMask * clamp(coreOpacity * edgeThin, 0.0, 0.90);
            col = mix(col, finalTopCol, topAlpha);
        }

        float lapBoost = 1.0 + clamp(length(nTotal) * 18.0, 0.0, 0.85);
        float meniscus = exp(-abs(dBase) / max(0.0012, aa * 1.4)) * (1.0 - topMask * 0.85) * lifeFade;
        col += mix(u_horizon, vec3(0.90, 0.95, 0.99), 0.60) * meniscus * lapBoost * (u_dark > 0.5 ? 0.12 : 0.16) * (1.0 - bodyShade * 0.5);
    }

    return col;
}
`;
