/**
 * water/shaders.ts
 *
 * WebGL1（ESSL 1.0）物理统一 3D 镜湖映天着色器（方案 B2：全 GPU 3D 湖平面解析波包）：
 * - 点击涟漪与自然猫爪阵风共享同一条斜视透视相机射线 I 与 y = 0 湖平面投影，彻底消除俯视正圆与斜视湖面的视角分裂；
 * - 点击波包采用纯解析 3D 色散毛细-重力波群（外圈主波 + 延迟回弹次波 + 远小近大斜视椭圆 + 浮点连续消融），零网格锯齿、零 CPU PDE、零纹理上传；
 * - 单一三维法线 N 统一驱动天空/6 层多态体积云/柔和日月亮影/左上角四季悬枝树影反射、菲涅尔波谷暗影与浪尖月光/夕阳高光。
 */

export const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
    v_uv = a_pos * 0.5 + 0.5;
    v_uv.y = 1.0 - v_uv.y;
    gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

export const FRAG_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 v_uv;
uniform sampler2D u_noiseTex;
uniform sampler2D u_treeTex;
uniform vec2 u_resolution;
uniform float u_dark;
uniform float u_dropActive;
uniform vec4 u_drops[8];
uniform vec4 u_seed;

// CPU 预计算并周期包裹的天空与光照 Uniform（零每像素调色开销、长时运行零浮点漂移）
uniform vec3 u_horizon;
uniform vec3 u_midSky;
uniform vec3 u_zenith;
uniform vec3 u_sunTint;
uniform vec3 u_cloudLit;
uniform vec3 u_cloudShadow;
uniform vec3 u_deepWater;
// x = sunGlow, y = cloudCover, z = dayVis, w = nightVis
uniform vec4 u_skyParams;
uniform vec3 u_sunDir;
uniform vec3 u_moonDir;
uniform vec3 u_domLightDir;
// 多态真实云境权重：x = 火烧云权重, y = 蓝调余晖高空云权重, z = 月夜深云权重, w = 真实月相照度比例 [0..1]
uniform vec4 u_cloudMood;
// 连续四季权重：x = 春, y = 夏, z = 秋, w = 冬（总和恒为 1）
uniform vec4 u_seasonWeights;
// 365 天精细植物物候：x = 成熟全尺寸叶落叶阈值, y = 春芽显露度, z = 秋叶枯褐化, w = 枝头积雪覆盖度
uniform vec4 u_treePhenology;
// xy = 云层平滑漂移（已周期包裹）, zw = 高空卷云漂移（已周期包裹）
uniform vec4 u_windDrift;
// 屏幕空间统一实时单位风向向量（+x 向右，+y 向下）：统一驱动云流、湖面阵风、波纹漂移、斜雨与悬枝摇曳
uniform vec2 u_windDir;
// xy = 阵风团偏移（已周期包裹）, z = 阵风波相位（0..2PI）, w = 连续时间（已周期包裹）
uniform vec4 u_breezeTime;
// 四季动态系数：x = 高空卷云浓度增益, y = 夜间星辉亮度增益, z = 湖面微风强度增益, w = 寒冬微霜/极光强度
uniform vec4 u_seasonFx;
// 天气平滑权重：x = 阴云程度, y = 降雨强度(0..1), z = 降雪强度(0..1), w = 湖面远岚轻雾
uniform vec4 u_weather;
// 天气特效参数：x = 骤雨强度, y = 远天云底闪电亮度(0..1), z = 闪电方位X(-0.7..0.7), w = 120s 精确整周期降水时间
uniform vec4 u_weatherFx;
// CPU 预计算云遮日/月透射遮蔽系数（每帧算 1 次，省去每像素 12~24 次 texture2D 采样）
uniform vec2 u_bodyOcc;

const float PI = 3.14159265;

vec2 hash22(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
}

float remap01(float v, float lo, float hi) {
    return clamp((v - lo) / max(0.0001, hi - lo), 0.0, 1.0);
}

float hgPhase(float cosTheta, float g) {
    float g2 = g * g;
    float denom = max(0.001, 1.0 + g2 - 2.0 * g * cosTheta);
    return (1.0 - g2) / (4.0 * PI * denom * sqrt(denom));
}

// 真实静止星空倒影（大小星等分层、针尖锐利不闪烁，位于 3D 云层之后，随波纹折断并被流云真实遮挡）
vec2 starLayer(vec2 dir, float scale, float cut) {
    vec2 gv = dir * scale;
    vec2 id = floor(gv);
    vec2 f = fract(gv) - 0.5;
    vec2 rnd = hash22(id + u_seed.xy * 19.0);
    float exist = step(cut, rnd.x);
    vec2 pos = (rnd - 0.5) * 0.72;
    float dist = length(f - pos);
    float mag = pow(rnd.y, 2.2);
    float rCore = mix(0.018, 0.036, mag);
    float core = smoothstep(rCore, 0.004, dist) * mix(0.45, 1.0, mag);
    float halo = smoothstep(0.095, 0.010, dist) * smoothstep(0.72, 0.98, rnd.y);
    return vec2(exist * core, exist * halo);
}

// 冬夜高空体积北极光（4 层电离层垂幔步进 + 磁力射线细纹 + 翠绿→冰青→星紫光谱渐变）
vec3 evalWinterAurora(vec3 dir, float elev, float auroraVis) {
    if (auroraVis <= 0.004) return vec3(0.0);
    float horizonMask = smoothstep(0.08, 0.24, elev) * (1.0 - smoothstep(0.76, 0.96, elev));
    if (horizonMask <= 0.004) return vec3(0.0);

    float phase = u_windDrift.z * (PI * 0.10);
    vec3 accum = vec3(0.0);

    const int AURORA_LAYERS = 4;
    for (int k = 0; k < AURORA_LAYERS; k++) {
        float fk = float(k) / float(AURORA_LAYERS - 1);
        vec2 p = dir.xz / (dir.y + 0.15 + fk * 0.13);

        vec2 warpUv = vec2(p.x * 0.15 + u_windDrift.z * 0.15, p.y * 0.10 - u_windDrift.w * 0.10);
        float nWarp = texture2D(u_noiseTex, warpUv).a - 0.5;

        float fold1 = sin(p.x * 1.38 + phase + u_seed.x * 6.28) * 0.34 + cos(p.x * 2.45 - phase + u_seed.z * 6.28) * 0.11;
        float fold2 = -sin(p.x * 1.12 - phase + u_seed.y * 6.28) * 0.28 + nWarp * 0.36;

        float d1 = p.y - (1.92 + fold1 + nWarp * 0.48);
        float d2 = p.y - (1.40 + fold2);

        float b1 = exp(-abs(d1) * (d1 < 0.0 ? 8.8 : 3.9));
        float b2 = exp(-abs(d2) * (d2 < 0.0 ? 7.2 : 3.6)) * 0.64;

        vec2 rayUv = vec2(p.x * 0.78 + nWarp * 0.32 + u_windDrift.z * 0.10, p.y * 0.08 + fk * 0.07);
        float rayNoise = texture2D(u_noiseTex, rayUv).g;
        float rays = 0.42 + 0.58 * smoothstep(0.22, 0.84, rayNoise);

        float sheet = (b1 + b2) * rays * (1.0 - fk * 0.46);
        vec3 col = mix(vec3(0.14, 0.90, 0.68), vec3(0.22, 0.72, 0.98), smoothstep(0.0, 0.52, fk));
        col = mix(col, vec3(0.56, 0.36, 0.92), smoothstep(0.42, 1.0, fk));

        accum += col * sheet * 0.25;
    }

    float sideBalance = 0.72 + 0.28 * smoothstep(0.0, 0.35, abs(dir.x));
    return accum * auroraVis * horizonMask * sideBalance;
}

// 3D 雕塑感积云场（宏观通道先行精确早退：晴空像素直接跳过 billow 与 erode 两次采样，100% 数学等价）
vec2 sampleCumulusField(vec2 skyXZ, float hFrac, float coverage) {
    vec2 wind = u_windDrift.xy;

    vec2 macroUv = skyXZ * 0.26 + wind + vec2(hFrac * 0.018, -hFrac * 0.008);
    vec4 nMacro = texture2D(u_noiseTex, macroUv);
    float macroBase = nMacro.a * 0.52 + nMacro.r * 0.25;
    float baseCut = 1.0 - coverage + hFrac * 0.16;
    if (macroBase + 0.23 <= baseCut - 0.06) return vec2(0.0);

    vec2 flowWarp = vec2(nMacro.a - 0.5, nMacro.r - 0.5) * 0.32;
    vec2 billowUv = (skyXZ + flowWarp) * 0.62 + wind * 1.35 + vec2(hFrac * 0.030, -hFrac * 0.016);
    vec4 nBillow = texture2D(u_noiseTex, billowUv);

    float island = macroBase + nBillow.g * 0.23;
    float baseShape = remap01(island, baseCut - 0.06, baseCut + 0.24);
    if (baseShape <= 0.002) return vec2(0.0);

    vec2 erodeUv = (skyXZ + flowWarp * 0.68) * 1.72 + wind * 1.90 + vec2(-hFrac * 0.036, hFrac * 0.026);
    vec4 nErode = texture2D(u_noiseTex, erodeUv);
    float finePuff = nErode.b * 0.56 + nErode.a * 0.44;
    float microBillow = nBillow.r * 0.52 + nErode.g * 0.48;

    float heightEnv = smoothstep(0.0, 0.20, hFrac) * smoothstep(1.06, 0.58, hFrac);
    float edgeErode = (1.0 - finePuff) * mix(0.45, 0.24, hFrac) * (1.0 - baseShape * 0.58);
    float sculpted = remap01(baseShape - edgeErode, 0.04, 0.52) * heightEnv;
    float relief = clamp(nBillow.g * 0.36 + microBillow * 0.36 + finePuff * 0.28, 0.0, 1.0);
    return vec2(sculpted, relief);
}

// 1-tap 粗粒度云体自阴影
float sampleCumulusShadow(vec2 skyXZ, float hFrac, float coverage) {
    vec2 macroUv = skyXZ * 0.26 + u_windDrift.xy + vec2(hFrac * 0.018, -hFrac * 0.008);
    vec4 nMacro = texture2D(u_noiseTex, macroUv);
    float island = nMacro.a * 0.62 + nMacro.r * 0.38;
    float baseCut = 1.0 - coverage + hFrac * 0.16;
    return remap01(island, baseCut - 0.04, baseCut + 0.26);
}

/**
 * 物理统一的真实湖面微风波浪场（猫爪阵风区 + 柔润长波微涌）：
 * 同时输出真实 3D 表面坡度 windGrad、高度场 windHeight（供点击波包做真实波-波折射与高度叠加）以及局地风速向量。
 */
void evalLakeWindWaves(
    vec2 uv,
    float aspect,
    out vec2 windGrad,
    out vec2 capGrad,
    out float windHeight,
    out float gust,
    out float rippleSlopeMag
) {
    vec2 wp = vec2(uv.x * aspect, uv.y);

    vec2 gustUv = wp * 0.32 - vec2(u_breezeTime.x * 0.5, u_breezeTime.y * 0.25) + u_seed.xy * 1.9;
    float gustWarp = texture2D(u_noiseTex, gustUv * 0.55 + u_breezeTime.xy * 0.25).a;
    float gustRaw = texture2D(u_noiseTex, gustUv + vec2(gustWarp * 0.26, -gustWarp * 0.14)).a;
    float perspFade = smoothstep(0.04, 0.28, uv.y);
    // 风力耦合阵风覆盖范围与基础湖涌：连续光滑过渡（最低 0.30 仍保留鲜活微澜，最大 2.00 大风浪涌铺满湖面）
    float windGain = max(0.30, u_seasonFx.z);
    float windNorm = clamp((windGain - 0.30) / 1.70, 0.0, 1.0);
    float gustLo = mix(0.46, 0.22, windNorm);
    float gustHi = mix(0.80, 0.62, windNorm);
    gust = smoothstep(gustLo, gustHi, gustRaw) * perspFade * mix(0.36, 1.12, windNorm);

    vec2 domUv = vec2(wp.x * 1.35 - u_breezeTime.x * 0.25, wp.y * 3.2 - u_breezeTime.y * 0.5) + u_seed.zw;
    vec4 domN = texture2D(u_noiseTex, domUv);
    float phWarp = (domN.a - 0.5) * 4.2 + (domN.g - 0.5) * 2.0;

    float py = pow(max(uv.y, 0.02), 0.76);
    float ph = u_breezeTime.z;

    // 多向柔润基础湖涌：随连续风力光滑缩放（0.30 轻澜镜湖 → 1.00 微风 → 2.00 大风涌浪）
    float swellScale = mix(0.38, 1.65, windNorm);
    float sPh1 = wp.x * 7.5 + py * 26.0 + phWarp * 0.6 - ph * 1.0;
    float sPh2 = -wp.x * 6.4 + py * 34.0 - phWarp * 0.5 + ph * 1.0;
    float sPh3 = wp.x * 13.5 - py * 48.0 + phWarp * 0.85 - ph * 2.0 + u_seed.z * 6.28;
    float swell1 = cos(sPh1);
    float swell2 = cos(sPh2);
    float swell3 = cos(sPh3);
    float swellH = (sin(sPh1) * 0.44 + sin(sPh2) * 0.36 + sin(sPh3) * 0.20) * 0.022 * perspFade * swellScale;
    vec2 baseSwell = (
        vec2(0.28, 0.96) * swell1 * 0.52 +
        vec2(-0.30, 0.95) * swell2 * 0.48 +
        vec2(0.42, -0.90) * swell3 * 0.26
    ) * 0.0155 * perspFade * swellScale;

    float p1 = wp.x * 11.0 + py * 74.0 + phWarp * 1.15 - ph * 1.0 + u_seed.x * 6.28;
    float p2 = -wp.x * 15.0 + py * 108.0 - phWarp * 0.95 - ph * 2.0 + u_seed.y * 6.28;
    float p3 = wp.x * 22.0 + py * 164.0 + phWarp * 1.45 - ph * 2.0 + u_seed.z * 6.28;
    float p4 = -wp.x * 19.0 + py * 228.0 - phWarp * 1.25 - ph * 3.0 + u_seed.w * 6.28;
    // 真实细密毛细波列（与主波列共用同一真实波场相位，供镜面高光真实反射出贯穿湖面的浮光跃金）
    float p5 = wp.x * 29.0 + py * 310.0 + phWarp * 1.60 - ph * 3.0 + u_seed.x * 3.14;
    float p6 = -wp.x * 34.0 + py * 405.0 - phWarp * 1.40 - ph * 4.0 + u_seed.y * 4.71;
    float w1 = cos(p1);
    float w2 = cos(p2);
    float w3 = cos(p3);
    float w4 = cos(p4);
    float w5 = cos(p5);
    float w6 = cos(p6);

    vec2 chopUv = vec2(wp.x * 2.8 + u_breezeTime.x * 0.5, py * 16.0 - u_breezeTime.y * 1.0);
    float chop = 0.48 + 0.52 * texture2D(u_noiseTex, chopUv).b;

    float windAmp = (0.017 + 0.068 * gust) * u_seasonFx.z * perspFade * chop;
    vec2 gustGrad = vec2(
        (w1 * 0.25 - w2 * 0.27 + w3 * 0.23 - w4 * 0.19 + w5 * 0.12 - w6 * 0.10) * 0.44,
        (w1 * 0.22 + w2 * 0.28 + w3 * 0.24 + w4 * 0.19 + w5 * 0.15 + w6 * 0.11)
    ) * windAmp;

    // 真实毛细波脊微斜率（全湖连续存在且随风力平滑呼吸，令阳光/月光精确点亮每一道真实迎光波脊）
    float capAmp = (0.030 + 0.052 * gust) * mix(0.55, 1.38, windNorm) * perspFade * chop;
    capGrad = vec2(
        (w2 * -0.18 + w3 * 0.20 - w4 * 0.18 + w5 * 0.16 - w6 * 0.14) * 0.36,
        (w2 * 0.22 + w3 * 0.26 + w4 * 0.25 + w5 * 0.23 + w6 * 0.19)
    ) * capAmp;

    float gustH = (sin(p1) * 0.34 + sin(p2) * 0.28 + sin(p3) * 0.22 + sin(p4) * 0.16) * windAmp * 0.52;

    windGrad = baseSwell + gustGrad;
    windHeight = swellH + gustH;
    rippleSlopeMag = length(gustGrad);
}

// 单层非斜切圆柱透视雨滴波包（同时累加雨滴高度 rainHeight，供点击波与之真实波-波叠加）
void evalRainRippleLayer(
    vec2 lakeP,
    float scale,
    float rate,
    float density,
    float ampScale,
    float t,
    vec2 seedShift,
    inout vec2 rainGrad,
    inout float rainHeight,
    inout float rainEnergy,
    inout float splashGlint
) {
    vec2 g = lakeP * scale + seedShift;
    vec2 id = floor(g);
    vec2 f = fract(g) - 0.5;

    vec2 baseRnd = hash22(id + seedShift * 1.73 + u_seed.xy * 13.0);
    float tCycle = t * rate + baseRnd.x;
    float age = fract(tCycle);
    float nCycles = 120.0 * rate;
    float cycleId = mod(floor(tCycle), nCycles);

    vec2 dropRnd = hash22(id * 1.17 + vec2(cycleId * 0.73, cycleId * 1.31) + seedShift);
    if (dropRnd.x > density) return;

    vec2 center = (dropRnd - 0.5) * 0.26;
    vec2 delta = f - center;
    float r = length(delta);
    if (r > 0.36) return;

    float sizeVar = 0.76 + 0.44 * fract(dropRnd.x * 13.7 + dropRnd.y * 7.3);
    vec2 dir = delta / max(r, 0.0005);
    float r0 = age * 0.25 * sizeVar;
    float dr = r - r0;
    float sigma = (0.032 + age * 0.040) * sizeVar;
    float centerFlat = smoothstep(0.0, (0.020 + age * 0.062) * sizeVar, r);
    float env = exp(-(dr * dr) / (2.0 * sigma * sigma)) * centerFlat;
    float life = smoothstep(0.0, 0.07, age) * exp(-age * 2.45) * smoothstep(1.0, 0.62, age);

    float k = 58.0 / sizeVar;
    float ph = k * (r - age * 0.29 * sizeVar);
    float sPh = sin(ph);
    float cPh = cos(ph);
    float h = env * sPh * life * ampScale * 0.55;
    float dh = env * (cPh - (dr / (sigma * sigma * k)) * sPh);
    float slopeR = dh * life * ampScale * (0.85 + 0.30 * sizeVar);

    rainGrad += vec2(-slopeR * dir.x, slopeR * dir.y);
    rainHeight += h;
    rainEnergy += abs(slopeR) * 2.4;

    if (age < 0.14) {
        float sLife = smoothstep(0.0, 0.025, age) * smoothstep(0.14, 0.03, age);
        splashGlint += smoothstep(0.044, 0.008, r) * sLife * ampScale * 7.5;
    }
}

/**
 * 4 层错相 3D 透视湖面雨滴涟漪：
 * - 使用无边角斜切的对数透视坐标 lakeP；
 * - 同时输出 rainGrad 与 rainHeight，直接参与统一水面高度场与点击波包物理叠加。
 */
void evalRainRipples(vec2 uv, float aspect, out vec2 rainGrad, out float rainHeight, out float rainEnergy, out float splashGlint) {
    rainGrad = vec2(0.0);
    rainHeight = 0.0;
    rainEnergy = 0.0;
    splashGlint = 0.0;
    float rain = u_weather.y;
    if (rain <= 0.004) return;

    float perspVis = smoothstep(0.05, 0.18, uv.y);
    if (perspVis <= 0.004) return;

    vec2 lakeP = vec2(uv.x * aspect, -log(0.32 + uv.y * 0.88) * 1.65);
    float t = u_weatherFx.w;
    float amp = mix(0.068, 0.105, u_weatherFx.x) * rain * perspVis;

    evalRainRippleLayer(lakeP, 6.5, 0.75, clamp(rain * 0.68, 0.0, 0.76), amp * 1.08, t, vec2(1.7, 3.1), rainGrad, rainHeight, rainEnergy, splashGlint);
    evalRainRippleLayer(lakeP, 9.5, 1.00, clamp(rain * 0.78, 0.0, 0.84), amp * 0.96, t, vec2(5.3, 2.4), rainGrad, rainHeight, rainEnergy, splashGlint);
    evalRainRippleLayer(lakeP, 13.0, 1.25, clamp((rain - 0.15) * 0.92, 0.0, 0.86), amp * 0.82, t, vec2(9.1, 6.8), rainGrad, rainHeight, rainEnergy, splashGlint);
    if (rain > 0.45) {
        evalRainRippleLayer(lakeP, 17.5, 1.50, clamp((rain - 0.45) * 1.45, 0.0, 0.85), amp * 0.68, t, vec2(13.4, 4.2), rainGrad, rainHeight, rainEnergy, splashGlint);
    }

    rainEnergy = clamp(rainEnergy, 0.0, 1.0);
    splashGlint = clamp(splashGlint, 0.0, 1.0);
}

/**
 * 彻底重构的统一流体点击水波（与原生湖风波浪 / 雨滴涟漪共享同一水面物理）：
 * 1. 波长与幅值彻底降回真实湖面流体尺度（k=86 柔润水涌而非 k=155 激光刻痕靶心），完全通过镜面反射法线 N 呈现，零人工“特效贴纸环”感；
 * 2. 物理顺风漂移 + 环境水体剪切：波心随风阵缓慢下风向平流，在强风/雨区波前沿风向轻度拉伸；
 * 3. 强耦合环境高度场折射：直接以真实的底层湖面起伏（windHeight + rainHeight + 先前点击波高度）对波前相位进行宏观弯折（可达 0.4~0.8 波长），
 *    在静水雾湖里柔滑舒展，在风阵/雨湖里被原波真实打弯、切碎、相消、融回水面湍流！
 */
void evalClickWavePackets(
    vec2 uv,
    float aspect,
    vec2 windGrad,
    float windHeight,
    float gust,
    vec2 rainGrad,
    float rainHeight,
    float rainEnergy,
    out vec2 dropGrad,
    out float dropHeight
) {
    dropGrad = vec2(0.0);
    dropHeight = 0.0;
    if (u_dropActive < 0.5) return;

    // 真实环境水体状态：风力强度 + 阵风 + 降水湍流（直接决定点击水波的形变、漂移、碎波与耗散速度！）
    float windState = clamp(u_seasonFx.z * (0.28 + 0.95 * gust) + u_weatherFx.x * 0.55, 0.0, 1.5);
    float chopState = clamp(gust * 0.85 + rainEnergy * 1.05 + u_weather.y * 0.55 + u_weatherFx.x * 0.45, 0.0, 1.6);

    vec2 wp = vec2(uv.x * aspect, uv.y);
    // 随风同向推进的宏观水面流场（低频水团涡流 + 中频水纹波列剪切）
    vec4 eddy1 = texture2D(u_noiseTex, wp * 0.65 - vec2(u_breezeTime.x * 0.55, u_breezeTime.y * 0.22) + u_seed.xy);
    vec4 eddy2 = texture2D(u_noiseTex, wp * 1.65 - vec2(u_breezeTime.x * 1.10, -u_breezeTime.y * 0.32) + u_seed.zw);
    vec2 ambientGrad = windGrad + rainGrad;
    float ambientHeight = windHeight + rainHeight;

    for (int i = 0; i < 8; i++) {
        vec4 d = u_drops[i];
        float age = d.z;
        if (age < 0.0 || age > 3.6) continue;

        float depthScale = mix(0.58, 1.18, clamp(d.y, 0.0, 1.0));
        float squash = mix(0.38, 0.65, clamp(d.y, 0.0, 1.0));

        // 1. 适度顺风平流漂移（随表层风向柔和微漂，同时稳住点击波主体）
        // 统一实时风向驱动波包随风漂移与轻微拉斜
        vec2 windAdvect = u_windDir * 0.0165 * windState * age;
        vec2 rawDelta = vec2((uv.x - d.x) * aspect - windAdvect.x, -(uv.y - d.y - windAdvect.y) / squash) / depthScale;

        // 2. 适度风剪切各向异性（阵风/雨天沿风向轻柔拉伸）
        float shear = clamp(windState * 0.095 * smoothstep(0.12, 1.05, age), 0.0, 0.14);
        vec2 delta = vec2(rawDelta.x * (1.0 - shear), rawDelta.y * (1.0 + shear * 0.68));

        float r = length(delta);
        float maxReach = 0.11 + age * 0.29;
        if (r > maxReach) continue;

        vec2 dir = delta / max(r, 0.0005);

        // 3. 均衡物理环境波前折射：初生清晰，展开后随底层湖浪、水流涡旋与邻波产生自然可见的柔弯与波-波交汇
        float grow = smoothstep(0.011, 0.090, r) * smoothstep(0.05, 0.50, age);
        vec2 localFieldGrad = ambientGrad + dropGrad * 1.02;
        float localFieldH = ambientHeight + dropHeight * 1.22;

        float gradAlong = dot(localFieldGrad, dir);
        float gradCross = localFieldGrad.x * dir.y - localFieldGrad.y * dir.x;

        float heightRefract = localFieldH * (1.22 + 1.18 * chopState);
        float slopeRefract = (gradAlong * 0.45 + gradCross * 0.28) * (0.78 + 0.90 * chopState);
        float eddyRefract = ((eddy1.a - 0.5) * 0.030 + (eddy2.g - 0.5) * 0.018) * (0.44 + 0.92 * chopState) * (0.64 + age * 0.52);
        float rW = max(0.0, r + (heightRefract + slopeRefract + eddyRefract) * grow);

        float centerFlat = smoothstep(0.0, 0.022 + age * 0.050, r);

        // 4. 克制清透的单主波群（移除冗余内圈次波，收窄包络减少一道波前，单次点击呈现 1~2 道干净舒展的液态波脊）
        float r0 = age * 0.188;
        float dr = rW - r0;
        float sigma = 0.021 + age * (0.017 + 0.008 * chopState);
        float env = exp(-(dr * dr) / (2.0 * sigma * sigma)) * centerFlat;
        if (env < 0.002) continue;

        // 5. 水面湍流耗散（静水清雅舒展，阵风/雨天自然加速融入水浪）
        float dampRate = 1.15 + chopState * 0.56;
        float lifeEnv = smoothstep(0.0, 0.070, age) * exp(-age * dampRate) * smoothstep(3.6, 2.15, age);
        float geomSpread = 1.0 / sqrt(1.0 + r * 7.2);

        // 6. 中等强度的波浪叠加呼吸（保持波环主体辨识度，同时沿环不同方位随迎浪/顺浪呈现清晰的强弱起伏）
        float align01 = 0.5 + 0.5 * clamp(gradAlong * 24.0, -1.0, 1.0);
        float breakField = eddy2.a * 0.55 + align01 * 0.45;
        float breakStrength = clamp((0.32 + 0.48 * chopState) * grow, 0.0, 0.76);
        float patchMod = mix(1.0, 0.46 + 0.80 * smoothstep(0.18, 0.86, breakField), breakStrength);
        float amp = 0.098 * d.w * lifeEnv * geomSpread * patchMod;

        float k1 = 88.0;
        float phase1 = k1 * (rW - age * 0.218) - dr * dr * 135.0;
        float s1 = sin(phase1);
        float c1 = cos(phase1);
        float hTot = env * s1 * amp;
        float kEff1 = k1 - dr * 270.0;
        float dh1 = env * (kEff1 * c1 - (dr / (sigma * sigma)) * s1) / k1;
        float slopeR = dh1 * amp * 1.21;

        // 均衡的法线切向偏转，波脊既保持环状主体又自然顺应底层波浪走向
        float bendAng = clamp((gradCross * 4.6 + (eddy2.r - 0.5) * (0.24 + 0.35 * chopState)) * grow, -0.46, 0.46);
        vec2 bentDir = normalize(dir + vec2(-dir.y, dir.x) * bendAng);

        dropGrad += vec2(-slopeR * bentDir.x, slopeR * bentDir.y);
        dropHeight += hTot;
    }
}

// 2 层前景斜风细雨丝（纯 GPU 精确 120s 周期包裹，克制清透不干扰文字阅读）
float evalAirborneRainLayer(vec2 uv, float aspect, float colScale, float rowScale, float baseSpd, float slant, float density, float width, float layerSeed, float t) {
    vec2 p = vec2((uv.x + (uv.y - 0.5) * slant) * aspect * colScale, uv.y * rowScale);
    float colId = floor(p.x);
    vec2 crnd = hash22(vec2(colId, layerSeed) + u_seed.xy * 7.0);
    float spd = baseSpd + floor(crnd.x * 3.0) * 0.5;
    float yShift = p.y - t * spd + crnd.y * 19.0;
    float rowId = mod(floor(yShift), 120.0 * spd);

    vec2 rcell = hash22(vec2(colId * 1.13, rowId * 0.91) + vec2(layerSeed, layerSeed * 1.7));
    if (rcell.x > density) return 0.0;

    float fx = fract(p.x) - (0.24 + 0.52 * rcell.y);
    float fy = fract(yShift);
    float hMask = smoothstep(width, 0.0, abs(fx));
    float vMask = smoothstep(0.10, 0.84, fy) * smoothstep(0.96, 0.84, fy);
    return hMask * vMask;
}

vec3 evalAirborneRain(vec2 uv, float aspect, float dayVis, float nightVis, float fireWeight, float lightning) {
    float rain = u_weather.y;
    if (rain <= 0.004) return vec3(0.0);

    float storm = u_weatherFx.x;
    float t = u_weatherFx.w;
    float windSlant = clamp(u_seasonFx.z, 0.15, 2.2);
    float slant = -u_windDir.x * mix(0.08, 0.21, storm) * mix(0.35, 1.55, clamp(windSlant * 0.52, 0.0, 1.0));

    float farStreaks = evalAirborneRainLayer(uv, aspect, 52.0, 5.4, 2.5, slant * 0.86, clamp(rain * 0.40, 0.0, 0.48), 0.078, 11.3, t);
    float nearStreaks = evalAirborneRainLayer(uv, aspect, 30.0, 3.2, 3.5, slant, clamp(rain * 0.30, 0.0, 0.38), 0.052, 27.9, t);

    float alpha = (farStreaks * 0.38 + nearStreaks * 0.62) * rain * mix(0.20, 0.26, storm);
    vec3 rainTint = mix(
        u_dark > 0.5 ? vec3(0.68, 0.80, 0.95) : vec3(0.95, 0.98, 1.00),
        u_dark > 0.5 ? vec3(0.52, 0.66, 0.86) : vec3(0.84, 0.91, 0.99),
        nightVis
    );
    if (fireWeight > 0.01) {
        rainTint = mix(rainTint, vec3(1.00, 0.82, 0.68), fireWeight * 0.48);
    }
    rainTint += vec3(0.72, 0.84, 0.98) * lightning * 0.24;
    return rainTint * alpha * (u_dark > 0.5 ? 0.94 : 0.84);
}

// 3 层 3D 视差飘雪（远景细粉雪 + 中景轻盈摇曳雪花 + 稀疏近景柔和景深雪片，精确 120s 周期包裹）
float evalSnowLayer(vec2 uv, float aspect, float scale, float fallSpd, float driftSpd, float density, float radius, float swayAmp, float omegaCycles, float softExp, float layerSeed, float t) {
    vec2 p = vec2(uv.x * aspect, uv.y) * scale;
    float xShift = p.x - t * driftSpd + layerSeed * 3.1;
    float yShift = p.y - t * fallSpd + layerSeed * 1.9;

    float perX = 120.0 * driftSpd;
    float perY = 120.0 * fallSpd;
    vec2 id = vec2(mod(floor(xShift), perX), mod(floor(yShift), perY));
    vec2 f = fract(vec2(xShift, yShift)) - 0.5;

    vec2 rnd = hash22(id + vec2(layerSeed * 7.3, layerSeed * 13.7) + u_seed.zw * 9.0);
    if (rnd.x > density) return 0.0;

    float omega = (2.0 * PI * omegaCycles) / 120.0;
    float flutter = sin(t * omega + rnd.y * 6.28318 + id.y * 1.37) * swayAmp;
    vec2 center = vec2((rnd.x / max(density, 0.001) - 0.5) * 0.44 + flutter, (rnd.y - 0.5) * 0.48);
    float rSize = radius * (0.68 + 0.56 * fract(rnd.x * 17.3 + rnd.y * 9.1));
    float d = length(f - center);
    float flake = smoothstep(rSize, rSize * 0.14, d);
    return pow(clamp(flake, 0.0, 1.0), softExp);
}

vec3 evalAirborneSnow(vec2 uv, float aspect, float nightVis, float fireWeight) {
    float snow = u_weather.z;
    if (snow <= 0.004) return vec3(0.0);

    float t = u_weatherFx.w;
    float farFlakes = evalSnowLayer(uv, aspect, 22.0, 0.50, 0.50, 0.46 * snow, 0.060, 0.12, 10.0, 1.15, 3.7, t);
    float midFlakes = evalSnowLayer(uv, aspect, 12.0, 0.75, 0.25, 0.36 * snow, 0.076, 0.16, 14.0, 1.25, 19.1, t);
    float nearBokeh = evalSnowLayer(uv, aspect, 5.6, 1.00, 0.25, 0.19 * snow, 0.105, 0.18, 8.0, 2.05, 41.3, t);

    float snowAlpha = clamp((farFlakes * 0.32 + midFlakes * 0.58 + nearBokeh * 0.32) * snow, 0.0, 0.82);
    vec3 snowTint = mix(
        u_dark > 0.5 ? vec3(0.86, 0.93, 1.00) : vec3(1.00, 1.00, 1.00),
        u_dark > 0.5 ? vec3(0.76, 0.87, 0.98) : vec3(0.96, 0.98, 1.00),
        nightVis
    );
    if (fireWeight > 0.01) {
        snowTint = mix(snowTint, vec3(1.00, 0.90, 0.80), fireWeight * 0.45);
    }
    return snowTint * snowAlpha * (u_dark > 0.5 ? 0.92 : 0.84);
}

// 给定 3D 反射射线 R（及入射射线 I、微风与点击波面坡度、全局云遮日 sunShade 与云遮月 moonShade），渲染完整 3D 天穹 + 6 层多态体积云 + 清晰圆润日/月影 + 物理星河与冬夜极光
vec3 traceSkyDome(vec3 R, vec3 I, vec2 windGrad, vec2 dropGrad, float totalSlope, float topScreenMist, float sunShade, float moonShade) {
    float sunGlow = u_skyParams.x;
    float cloudCover = u_skyParams.y;
    float dayVis = u_skyParams.z;
    float nightVis = u_skyParams.w;

    float fireWeight = u_cloudMood.x;
    float blueAfterglow = u_cloudMood.y;
    float nightCloudDepth = u_cloudMood.z;
    float moonIllum = u_cloudMood.w;
    float cirrusFire = clamp(fireWeight + blueAfterglow * 0.82, 0.0, 1.0);
    float moonPower = 0.34 + 0.66 * moonIllum;

    float belowHorizon = smoothstep(0.05, -0.08, R.y);
    vec3 dir = normalize(vec3(R.x, max(R.y, 0.040), R.z));
    float elev = clamp(dir.y, 0.0, 1.0);

    vec3 sky = mix(u_horizon, u_midSky, smoothstep(0.04, 0.38, elev));
    sky = mix(sky, u_zenith, smoothstep(0.28, 0.88, elev));

    // 云遮日 / 云遮月全局天穹漫射冷降：厚云挡住日/月时直照退去，天穹柔和沉降并转向清冷漫射
    if (sunShade > 0.004) {
        vec3 coolAmbient = u_dark > 0.5 ? vec3(0.055, 0.088, 0.152) : vec3(0.36, 0.50, 0.68);
        sky = mix(sky, mix(sky * (u_dark > 0.5 ? 0.78 : 0.84), coolAmbient, 0.22), sunShade * (u_dark > 0.5 ? 0.86 : 0.76));
    }
    if (moonShade > 0.004) {
        vec3 deepNight = u_dark > 0.5 ? vec3(0.015, 0.028, 0.062) : vec3(0.14, 0.21, 0.34);
        sky = mix(sky, mix(sky * (u_dark > 0.5 ? 0.74 : 0.82), deepNight, 0.26), moonShade * (u_dark > 0.5 ? 0.82 : 0.72));
    }

    // 日/月影专属柔阻尼反射射线（保留水波柔润晃动与点击波纹折动，同时避免细碎横浪将圆润的日影/月影切扁拉散）
    vec2 bodyWaveGrad = windGrad * 0.28 + dropGrad * 0.52;
    vec3 Nbody = normalize(vec3(bodyWaveGrad.x * 0.96, 1.0, -bodyWaveGrad.y * 0.96));
    vec3 rawBodyR = reflect(I, Nbody);
    vec3 bodyDir = normalize(vec3(rawBodyR.x, max(rawBodyR.y, 0.040), rawBodyR.z));
    vec2 rTan = bodyDir.xy / max(0.05, bodyDir.z);
    vec2 sTan = u_sunDir.xy / max(0.05, u_sunDir.z);
    vec2 mTan = u_moonDir.xy / max(0.05, u_moonDir.z);
    vec2 sPlane = vec2(rTan.x - sTan.x, (rTan.y - sTan.y) * 1.15);
    vec2 mPlane = vec2(rTan.x - mTan.x, (rTan.y - mTan.y) * 1.15);
    float sunDist = length(sPlane);
    float moonDist = length(mPlane);

    float sunCos = max(dot(dir, u_sunDir), 0.0);
    float moonCos = max(dot(dir, u_moonDir), 0.0);

    if (dayVis > 0.001) {
        // 物理真实：白昼正午太阳仰角高且动态范围极高，不硬画假圆盘；仅保留柔和的大气散射暖光，清晨/黄昏低太阳另于水面生成碎金光柱（浮光跃金）
        float directSunVis = mix(1.0, 0.34, sunShade);
        float sc2 = sunCos * sunCos;
        float sc4 = sc2 * sc2;
        float sunScatter = (sc4 * sunCos * 0.38 + pow(max(sunCos, 0.0001), 16.0) * 0.18) * dayVis * directSunVis;
        if (u_dark > 0.5) {
            sky += u_sunTint * sunScatter * (0.34 + 0.48 * sunGlow);
        } else {
            sky = mix(sky, u_sunTint, clamp(sunScatter * sunGlow * 0.72, 0.0, 0.52));
        }

        // 清晨与黄昏低太阳时，远方天际保留柔和弥散的落日/朝霞辉光（绝不画生硬圆盘）
        float lowSunVis = dayVis * fireWeight * smoothstep(0.04, 0.20, elev) * directSunVis;
        if (sunDist < 0.52 && lowSunVis > 0.002) {
            float sunEdgeFade = smoothstep(0.52, 0.10, sunDist);
            float softHorizonGlow = (exp(-sunDist * 8.5) * 0.42 + exp(-sunDist * 3.4) * 0.18) * sunEdgeFade;
            vec3 dawnDuskCol = mix(u_sunTint, vec3(1.00, 0.80, 0.44), 0.58);
            if (u_dark > 0.5) {
                sky += dawnDuskCol * softHorizonGlow * lowSunVis * 0.72;
            } else {
                sky = mix(sky, dawnDuskCol, clamp(softHorizonGlow * lowSunVis * 0.62, 0.0, 0.58));
            }
        }
    }

    vec2 cirrusXZ = dir.xz / (dir.y + 0.16);
    vec2 cirrusUv = cirrusXZ * vec2(0.16, 0.46) + u_windDrift.zw + u_seed.zw * 2.9;
    float cWarp = texture2D(u_noiseTex, cirrusUv * 0.55).a;
    float cirrusRaw = texture2D(u_noiseTex, cirrusUv + vec2(cWarp * 0.22, -cWarp * 0.07)).a;
    float cirrusFine = texture2D(u_noiseTex, cirrusUv * 2.5 + vec2(0.4, -0.2)).b;
    float cirrusMask = smoothstep(0.56, 0.84, cirrusRaw * 0.68 + cirrusFine * 0.32) * smoothstep(0.06, 0.24, elev);

    vec3 cirrusDayCol = mix(u_cloudLit, u_sunTint, 0.24 * sunGlow);
    vec3 cirrusSunsetCol = mix(
        u_dark > 0.5 ? vec3(0.84, 0.32, 0.38) : vec3(0.98, 0.60, 0.54),
        u_dark > 0.5 ? vec3(1.00, 0.68, 0.32) : vec3(1.00, 0.84, 0.56),
        clamp(pow(max(sunCos, 0.0001), 2.5) * 0.85 + 0.15, 0.0, 1.0)
    );
    vec3 cirrusBlueCol = u_dark > 0.5 ? vec3(0.66, 0.36, 0.58) : vec3(0.95, 0.72, 0.82);
    vec3 cirrusNightCol = mix(
        u_dark > 0.5 ? vec3(0.08, 0.13, 0.24) : vec3(0.42, 0.51, 0.67),
        u_dark > 0.5 ? vec3(0.38, 0.48, 0.64) : vec3(0.70, 0.77, 0.87),
        exp(-moonDist * 4.0) * moonPower
    );

    vec3 cirrusCol = mix(cirrusDayCol, cirrusNightCol, nightCloudDepth);
    cirrusCol = mix(cirrusCol, cirrusBlueCol, blueAfterglow * 0.82);
    cirrusCol = mix(cirrusCol, cirrusSunsetCol, fireWeight * 0.90);

    float cirrusGain = u_seasonFx.x * (1.0 + cirrusFire * 0.42) * mix(1.0, 0.58, nightCloudDepth * (1.0 - blueAfterglow));
    float cirrusAlpha = clamp(cirrusMask * cirrusGain * (u_dark > 0.5 ? 0.30 : 0.40), 0.0, 0.78);

    float domCos = mix(moonCos, sunCos, smoothstep(0.15, 0.85, dayVis));
    float phaseFwd = hgPhase(domCos, 0.70);
    float phaseBack = hgPhase(domCos, -0.24);
    float phaseTerm = clamp(mix(phaseBack, phaseFwd, 0.78) * 1.45, 0.18, 2.4);
    float phaseMul = 0.70 + 0.30 * phaseTerm;

    vec3 dayShadeCol = mix(u_cloudShadow * (u_dark > 0.5 ? 1.0 : 0.93), u_midSky, 0.22);
    vec3 dayBrightCol = mix(u_cloudLit, u_sunTint, clamp(sunGlow * 0.26 * (1.0 - sunShade * 0.75), 0.0, 0.32));
    // 云遮日时，其余云体顶面直照减弱、云腹转沉冷蓝，反衬太阳方位云隙银边更富戏剧感
    if (sunShade > 0.004) {
        dayShadeCol = mix(dayShadeCol, dayShadeCol * vec3(0.76, 0.82, 0.92), sunShade * 0.72);
        dayBrightCol = mix(dayBrightCol, mix(dayBrightCol * 0.84, u_midSky * 1.06, 0.24), sunShade * 0.68);
    }

    vec3 fireCoolShadow = u_dark > 0.5 ? vec3(0.10, 0.09, 0.21) : vec3(0.42, 0.40, 0.60);
    vec3 fireCrimson    = u_dark > 0.5 ? vec3(0.84, 0.25, 0.22) : vec3(0.95, 0.46, 0.38);
    vec3 fireGold       = u_dark > 0.5 ? vec3(1.00, 0.65, 0.26) : vec3(1.00, 0.80, 0.46);

    vec3 blueLowShadow  = u_dark > 0.5 ? vec3(0.045, 0.068, 0.155) : vec3(0.32, 0.40, 0.62);
    vec3 blueLowLit     = u_dark > 0.5 ? vec3(0.24, 0.22, 0.40) : vec3(0.74, 0.67, 0.83);
    vec3 blueLowFringe  = u_dark > 0.5 ? vec3(0.58, 0.32, 0.46) : vec3(0.92, 0.68, 0.74);

    vec3 nightCoreCol   = u_dark > 0.5 ? mix(u_zenith * 0.62, u_midSky * 0.44, 0.45) : mix(u_cloudShadow * 0.78, u_midSky * 0.86, 0.35);
    vec3 nightMoonLit   = u_dark > 0.5 ? vec3(0.24, 0.32, 0.48) : vec3(0.54, 0.62, 0.76);
    vec3 nightSilverRim = u_dark > 0.5 ? vec3(0.76, 0.84, 0.95) : vec3(0.84, 0.90, 0.97);

    float sunRimTight = exp(-sunDist * 6.5) * 0.85 + pow(max(sunCos, 0.0001), 10.0) * 0.55;
    float sunEdgeGain = sunRimTight * dayVis * mix(0.65, 1.25, fireWeight) * (u_dark > 0.5 ? 0.95 : 0.62);
    vec3 sunRimCol = mix(vec3(1.00, 0.99, 0.96), vec3(1.00, 0.74, 0.34), clamp(fireWeight * 0.90 + sunGlow * 0.35, 0.0, 1.0));

    float moonNearField = exp(-moonDist * 4.6);
    float moonRimTight = exp(-moonDist * 8.2) * 0.48 + pow(max(moonCos, 0.0001), 12.0) * 0.22;
    float moonEdgeGain = moonRimTight * nightVis * moonPower * (u_dark > 0.5 ? 0.48 : 0.26);

    float invRy = 1.0 / (dir.y + 0.14);
    vec2 pBot = dir.xz * invRy * 0.98;
    vec2 pTop = dir.xz * invRy * 1.22;
    vec2 sunStepXZ = normalize(u_domLightDir.xz + vec2(0.0001, 0.0001)) * 0.15;

    float transmittance = 1.0;
    vec3 cloudAccum = vec3(0.0);
    float fogDomeSuppress = clamp(u_weather.w - max(u_weather.y, u_weather.z) * 0.65, 0.0, 1.0);
    // 大雾天穹保留清晰柔美的淡云与蓝天倒影（仅轻度柔化），让薄雾清隙处的水面一眼可辨为真实镜湖！
    float distFade = smoothstep(0.04, 0.20, elev) * (1.0 - fogDomeSuppress * 0.24);

    if (distFade > 0.005 && cloudCover > 0.03) {
        // 循环不变量外提：避免在 4 层体积步进里重复计算 exp / pow / 颜色混合
        float shadowHShift = mix(0.22, -0.18, fireWeight);
        float fireSunBoost = 0.55 + 0.45 * pow(max(sunCos, 0.0001), 1.6);
        float fireBlend = fireWeight * (u_dark > 0.5 ? 0.94 : 0.82);
        float nightBlend = nightCloudDepth * (1.0 - blueAfterglow * 0.45);
        vec3 nightSnowLift = mix(nightCoreCol, u_cloudShadow, u_weather.z * 0.68);
        float backSilCoeff = exp(-sunDist * 7.5) * dayVis * mix(u_dark > 0.5 ? 0.30 : 0.20, u_dark > 0.5 ? 0.54 : 0.40, sunShade);
        bool hasMoonShade = moonShade > 0.004 && nightVis > 0.01;
        float moonBackSilCoeff = hasMoonShade ? exp(-moonDist * 7.2) * nightVis * (u_dark > 0.5 ? 0.42 : 0.28) * moonShade : 0.0;
        float pureCloudy = clamp(u_weather.x - max(u_weather.y, u_weather.z) - u_weather.w * 0.5, 0.0, 1.0);
        vec3 sunRimTerm = sunRimCol * (sunEdgeGain * (1.0 + pureCloudy * 0.18 + sunShade * 0.38) * (1.0 - pureCloudy * 0.32));
        vec3 moonRimTerm = nightSilverRim * (moonEdgeGain * (1.0 + pureCloudy * 0.10 + moonShade * 0.16));
        vec3 breakGlowTerm = pureCloudy > 0.02
            ? mix(u_dark > 0.5 ? vec3(0.54, 0.62, 0.74) : vec3(0.92, 0.91, 0.89), u_sunTint, 0.36 * dayVis) * (pureCloudy * (u_dark > 0.5 ? 0.14 : 0.055))
            : vec3(0.0);
        bool hasBolt = u_weatherFx.y > 0.004;
        vec3 boltTerm = hasBolt
            ? (u_dark > 0.5 ? vec3(0.68, 0.80, 0.98) : vec3(0.88, 0.94, 1.00)) * (exp(-abs(dir.x - u_weatherFx.z) * 3.6) * smoothstep(0.06, 0.28, elev) * u_weatherFx.y * (u_dark > 0.5 ? 0.78 : 0.42))
            : vec3(0.0);

        // 4 层等光学厚度（Beer-Lambert 2.22 = 1.48×1.5）体积步进：在湖面反射下视觉厚度与轮廓等价，算力直降 33%
        const int STEPS = 4;
        for (int i = 0; i < STEPS; i++) {
            float fi = (float(i) + 0.5) / float(STEPS);
            vec2 sliceXZ = mix(pBot, pTop, fi);
            vec2 cVal = sampleCumulusField(sliceXZ, fi, cloudCover);
            float dens = cVal.x;
            if (dens > 0.004) {
                float relief = cVal.y;
                float sunDens = sampleCumulusShadow(sliceXZ + sunStepXZ, clamp(fi + shadowHShift, 0.05, 0.95), cloudCover);
                float directShadow = exp(-sunDens * 2.35);
                float selfDiff = clamp((dens - sunDens) * 1.50 + 0.50, 0.0, 1.0);
                float powder = 1.0 - exp(-dens * 4.5);

                float vertLit = mix(mix(0.40, 1.12, fi), mix(1.24, 0.30, fi), fireWeight);
                float lit = clamp((directShadow * 0.60 + selfDiff * 0.40) * mix(0.66, 1.22, powder) * phaseMul * vertLit, 0.0, 1.0);

                vec3 stepCol = mix(dayShadeCol, dayBrightCol, smoothstep(0.06, 0.88, lit * 0.78 + relief * 0.28));

                if (blueAfterglow > 0.01) {
                    vec3 blueCol = mix(blueLowShadow, blueLowLit, smoothstep(0.10, 0.88, lit * 0.65 + relief * 0.30));
                    float lowEdge = (1.0 - fi) * smoothstep(0.05, 0.48, dens) * (1.0 - smoothstep(0.48, 0.86, dens));
                    blueCol = mix(blueCol, blueLowFringe, lowEdge * 0.52);
                    stepCol = mix(stepCol, blueCol, blueAfterglow * 0.78);
                }

                if (fireWeight > 0.01) {
                    float underLit = clamp(lit * 0.78 + (1.0 - fi) * (0.28 + 0.34 * directShadow) + relief * 0.16, 0.0, 1.0);
                    vec3 fireCol = mix(fireCoolShadow, fireCrimson, smoothstep(0.06, 0.54, underLit));
                    fireCol = mix(fireCol, fireGold, smoothstep(0.48, 0.96, underLit) * fireSunBoost);
                    stepCol = mix(stepCol, fireCol, fireBlend);
                }

                if (nightCloudDepth > 0.01) {
                    float moonFace = clamp((directShadow * 0.65 + relief * 0.35) * (0.14 + 0.86 * moonNearField) * moonPower, 0.0, 1.0);
                    vec3 nightCol = mix(nightSnowLift, nightMoonLit, smoothstep(0.08, 0.82, moonFace));
                    stepCol = mix(stepCol, nightCol, nightBlend);
                }

                float thinEdge = smoothstep(0.015, 0.28, dens) * (1.0 - smoothstep(0.30, 0.76, dens));
                float densSil = smoothstep(0.24, 0.78, dens);
                stepCol *= (1.0 - backSilCoeff * densSil);
                if (hasMoonShade) {
                    stepCol *= (1.0 - moonBackSilCoeff * densSil);
                    stepCol = mix(stepCol, stepCol * vec3(0.76, 0.82, 0.92), moonShade * 0.48);
                }
                stepCol += sunRimTerm * thinEdge;
                stepCol += moonRimTerm * (thinEdge * (0.45 + 0.55 * directShadow));
                if (pureCloudy > 0.02) {
                    stepCol += breakGlowTerm * thinEdge;
                }
                if (hasBolt) {
                    stepCol += boltTerm * ((1.0 - fi * 0.75) * (0.38 + 0.62 * thinEdge));
                }

                float stepAlpha = (1.0 - exp(-dens * 2.22)) * distFade;
                cloudAccum += transmittance * stepCol * stepAlpha;
                transmittance *= (1.0 - stepAlpha);
                if (transmittance < 0.025) break;
            }
        }
    }

    if (nightVis > 0.02) {
        // 真实点光源湖面星影：既保留星星比树影更敏锐的物理微移与波光曳动，又通过阻尼法线避免高频跨格剧烈乱窜
        vec2 starWaveGrad = windGrad * 0.22 + dropGrad * 0.34;
        vec3 Nstar = normalize(vec3(starWaveGrad.x * 0.96, 1.0, -starWaveGrad.y * 0.96));
        vec3 rawStarR = reflect(I, Nstar);
        vec3 starRay = normalize(vec3(rawStarR.x, max(rawStarR.y, 0.040), rawStarR.z));
        float starElev = clamp(starRay.y, 0.0, 1.0);
        vec2 starProj = starRay.xz / (starRay.y + 0.36);
        vec2 s1 = starLayer(starProj, 16.5, 0.918);
        vec2 s2 = starLayer(starProj + vec2(3.7, 1.9), 28.5, 0.922);
        float starCalm = exp(-totalSlope * 7.5);
        float starOcc = transmittance * (1.0 - cirrusAlpha * 0.65) * starCalm;
        float starCore = (s1.x * 0.96 + s2.x * 0.62) * nightVis * starOcc * smoothstep(0.08, 0.30, starElev);
        float starBloom = (s1.y * 0.55 + s2.y * 0.25) * nightVis * starOcc * smoothstep(0.10, 0.32, starElev);
        vec3 starTint = mix(vec3(0.84, 0.92, 1.00), vec3(1.00, 0.94, 0.80), s2.x);
        sky += starTint * (starCore + starBloom * 0.16) * u_seasonFx.y * (u_dark > 0.5 ? 0.96 : 0.48);

        float auroraVis = u_seasonFx.w * smoothstep(0.05, 0.48, nightVis);
        if (auroraVis > 0.004) {
            vec3 aurora = evalWinterAurora(dir, elev, auroraVis);
            if (u_dark > 0.5) {
                sky += aurora * transmittance * 0.92;
            } else {
                sky = mix(sky, mix(sky, aurora * 1.45 + vec3(0.10, 0.42, 0.52), 0.44), clamp(length(aurora) * transmittance * 1.15, 0.0, 0.46));
            }
        }

        sky = mix(sky, cirrusCol, cirrusAlpha * 0.72);

        if (moonDist < 0.38) {
            float directMoonVis = mix(1.0, 0.36, moonShade);
            float moonVis = smoothstep(0.02, 0.36, nightVis) * smoothstep(0.06, 0.17, elev) * directMoonVis;
            float haloEdgeFade = smoothstep(0.38, 0.10, moonDist);
            // 清晰圆润、一眼可辨的明月倒影圆盘（带极柔和的临边柔光与清雅银晕）
            float moonDisc = smoothstep(0.033, 0.022, moonDist);
            float moonLimb = 0.88 + 0.12 * smoothstep(0.032, 0.010, moonDist);
            float softOrb = moonDisc * moonLimb;
            float innerGlow = exp(-moonDist * 17.5) * (u_dark > 0.5 ? 0.26 : 0.14);
            float outerHalo = exp(-moonDist * 6.8) * (u_dark > 0.5 ? 0.075 : 0.034) * haloEdgeFade;

            vec3 orbTint = u_dark > 0.5 ? vec3(0.99, 0.965, 0.89) : vec3(0.985, 0.99, 0.975);
            vec3 haloCol = u_dark > 0.5 ? vec3(0.76, 0.86, 0.98) : vec3(0.88, 0.93, 0.99);
            sky += haloCol * (innerGlow + outerHalo) * moonVis * moonPower;
            sky = mix(sky, orbTint, clamp(softOrb * moonVis * moonPower * (u_dark > 0.5 ? 0.95 : 0.80), 0.0, 0.95));
        }
    } else {
        sky = mix(sky, cirrusCol, cirrusAlpha);
    }

    vec3 combined = sky * transmittance + cloudAccum;
    float thinVeil = 4.0 * transmittance * (1.0 - transmittance);

    if (nightVis > 0.02 && moonDist < 0.44) {
        float moonVis = smoothstep(0.02, 0.36, nightVis) * smoothstep(0.08, 0.22, elev);
        float aureoleEdge = smoothstep(0.44, 0.12, moonDist);
        float cloudVeil = clamp(thinVeil + cirrusAlpha * transmittance * 0.45, 0.0, 1.0);
        // 能量守恒的薄云月华：柔和散射出淡银晕圈，峰值严格低于无遮挡明月本体与内晕
        float innerAureole = exp(-moonDist * 11.0) * 0.13 + exp(-moonDist * 4.8) * 0.045 * aureoleEdge;
        vec3 aureoleTint = mix(vec3(0.84, 0.91, 0.99), vec3(0.97, 0.94, 0.87), exp(-moonDist * 16.0));
        combined += aureoleTint * innerAureole * cloudVeil * moonVis * moonPower * mix(1.0, 0.62, moonShade) * (u_dark > 0.5 ? 0.52 : 0.28);
    }
    if (dayVis > 0.01 && sunDist < 0.44) {
        float sunElevVis = dayVis * smoothstep(0.06, 0.18, elev);
        float sunAurEdge = smoothstep(0.44, 0.12, sunDist);
        float sunVeil = clamp(thinVeil + cirrusAlpha * transmittance * 0.45, 0.0, 1.0);
        float solarAureole = exp(-sunDist * 7.8) * 0.48 + exp(-sunDist * 3.6) * 0.16 * sunAurEdge;
        vec3 solarAurCol = mix(vec3(1.00, 0.98, 0.93), vec3(1.00, 0.72, 0.34), clamp(fireWeight * 0.85 + sunGlow * 0.30, 0.0, 1.0));
        combined += solarAurCol * solarAureole * sunVeil * sunElevVis * (u_dark > 0.5 ? 0.86 : 0.46);
    }

    if (u_weatherFx.y > 0.004) {
        float skyBolt = exp(-abs(dir.x - u_weatherFx.z) * 2.9) * smoothstep(0.05, 0.30, elev) * u_weatherFx.y;
        combined += vec3(0.70, 0.82, 0.98) * skyBolt * (u_dark > 0.5 ? 0.14 : 0.09);
    }

    float mistBoost = u_weather.w;
    float fogStr = clamp(mistBoost - max(u_weather.y, u_weather.z) * 0.65, 0.0, 1.0);

    // 大雾专属：无云天穹的柔和漫射辉光（参照真实晨雾天穹——柔暖珍珠/霞光晕中心 + 银月华）
    if (fogStr > 0.01) {
        if (dayVis > 0.01) {
            float broadGlow = exp(-sunDist * 1.55) * 0.24 + exp(-sunDist * 4.2) * 0.18;
            float fogSunFade = smoothstep(0.03, 0.22, elev);
            vec3 fogSunCol = mix(
                u_dark > 0.5 ? vec3(0.42, 0.52, 0.64) : vec3(0.95, 0.94, 0.90),
                u_dark > 0.5 ? vec3(0.76, 0.56, 0.52) : vec3(0.99, 0.86, 0.80),
                clamp(fireWeight * 0.88 + sunGlow * 0.35, 0.0, 1.0)
            );
            combined = mix(combined, fogSunCol, clamp(broadGlow * fogSunFade * dayVis * fogStr * (u_dark > 0.5 ? 0.48 : 0.42), 0.0, 0.48));
        }
        if (nightVis > 0.01 && moonDist < 0.78) {
            float fogMoonFade = smoothstep(0.78, 0.12, moonDist) * smoothstep(0.04, 0.18, elev);
            float fogMoonCorona = (exp(-moonDist * 3.0) * 0.42 + exp(-moonDist * 7.8) * 0.28) * fogMoonFade * smoothstep(0.04, 0.36, nightVis) * moonPower * fogStr;
            vec3 fogMoonCol = u_dark > 0.5 ? vec3(0.66, 0.80, 0.94) : vec3(0.86, 0.91, 0.96);
            combined += fogMoonCol * fogMoonCorona * (u_dark > 0.5 ? 0.68 : 0.34);
        }
    }

    float horizonMist = smoothstep(mix(0.14, 0.24, mistBoost), 0.04, elev) * mix(0.32, 0.42, mistBoost);
    combined = mix(combined, u_horizon, horizonMist);
    combined = mix(combined, u_deepWater, belowHorizon * 0.42);

    if (u_dark < 0.5) {
        // 阴天/大雾/降水与夜晚收敛顶部纯白泛光，保留清雅蓝调与深邃月夜层次
        float weatherGlareMute = 1.0 - clamp(u_weather.x * 0.82 + fogStr * 0.90, 0.0, 0.90);
        float mistAtten = (1.0 - max(nightVis * 0.94, fireWeight * 0.42)) * weatherGlareMute;
        combined = mix(combined, mix(u_horizon, vec3(0.95, 0.97, 0.99), 0.45), topScreenMist * mistAtten);
    }
    return combined;
}

/**
 * 物理统一的前景空气层湖雾（唯一雾效合成层，严格位于水面、树影与所有水波之上！）：
 * - 清晰的空间明暗分层：下方是深润清透的琉璃蓝波光镜湖，上方飘浮着明亮温润的珠白流岚雾团；
 * - 浓淡分布鲜明自然：屏幕内同时存在透水清隙（~0.04，水面/树影/波纹清晰可见）与中大尺度慢流雾团（~0.64，水/树/波三者同步柔隐入白雾）；
 * - 绝不用水波“挖空”雾层，确保水、树、波在浓雾与薄雾下的 Z 轴前后遮挡关系 100% 物理自洽！
 */
vec3 applyLakeFogVeil(vec3 col, vec2 uv, float aspect, float dayVis, float nightVis, float fireWeight) {
    float fogStr = clamp(u_weather.w - max(u_weather.y, u_weather.z) * 0.65, 0.0, 1.0);
    if (fogStr <= 0.008) return col;

    // 1. 强化近中景玻璃镜湖水面的深润质感（让飘浮其上的亮白雾带与水体形成强烈真实景深！）
    float lakeDepthShade = smoothstep(0.18, 0.88, uv.y) * fogStr;
    vec3 lakeTint = u_dark > 0.5 ? vec3(0.032, 0.068, 0.122) : mix(vec3(0.24, 0.43, 0.62), vec3(0.17, 0.29, 0.46), nightVis);
    col = mix(col, mix(col, lakeTint, 0.30), lakeDepthShade * (u_dark > 0.5 ? 0.38 : 0.44));

    // 2. 空间浓淡分明的中大尺度慢流雾团（严格 120s 整周期，零跳变）
    float perspY = pow(max(uv.y, 0.01), 0.78);
    vec2 p = vec2(uv.x * aspect, perspY);
    float ft = u_weatherFx.w / 120.0;
    float slowSwell = sin(ft * 2.0 * PI * 2.0 + p.x * 1.2) * 0.018;

    // 远岸天际漂浮白岚（带有横向浓淡起伏，远岸约 0.14..0.50，近水自然淡去）
    vec2 farUv = vec2(p.x * 0.30 - ft * 1.0, uv.y * 1.15) + u_seed.xy * 1.3;
    float farVar = smoothstep(0.24, 0.80, texture2D(u_noiseTex, farUv).a);
    float farFogBank = smoothstep(0.44, 0.03, uv.y) * (0.14 + 0.36 * farVar);

    // 主聚合流岚雾团（尺度 ~0.38，延伸至中近景湖面：清隙区归零彻底显露镜湖波纹，浓团区聚成饱满厚润的飘浮雾带！）
    vec2 warpUv = vec2(p.x * 0.22 - ft * 1.0, p.y * 0.95) + vec2(0.24, -0.13);
    float warp = (texture2D(u_noiseTex, warpUv).a - 0.5) * 0.32;
    vec2 patchUv = vec2(p.x * 0.38 - ft * 2.0 + warp, p.y * 1.50 + slowSwell - warp * 0.34) + u_seed.xy * 1.7;
    float patchN1 = texture2D(u_noiseTex, patchUv).a;
    float patchN2 = texture2D(u_noiseTex, patchUv * 0.55 + vec2(0.37, 0.21)).a;
    float patchRaw = patchN1 * 0.64 + patchN2 * 0.36;
    float patchDensity = smoothstep(0.45, 0.74, patchRaw);
    float midFog = pow(patchDensity, 1.10) * smoothstep(0.03, 0.18, uv.y) * smoothstep(1.06, 0.56, uv.y) * 0.64;

    // 次层交错飘带雾幔（中近景湖面肉眼可见的缓慢游移雾丝，与主雾团错开位置呈现清晰的空间浓淡变化）
    vec2 veilUv = vec2(p.x * 0.46 - ft * 3.0 - warp * 0.48, p.y * 1.95 - slowSwell) + u_seed.zw * 2.1;
    float veilN = texture2D(u_noiseTex, veilUv).a;
    float veilPatch = smoothstep(0.48, 0.78, veilN) * smoothstep(0.10, 0.34, uv.y) * smoothstep(1.08, 0.62, uv.y) * 0.44;

    // 极轻空气底雾（0.035）+ 明显空间变化的亮白雾团（清隙 ~0.04 清晰见水 ↔ 最浓雾团可达 ~0.82 同步柔隐水/树/波！）
    float totalFog = clamp((0.035 + farFogBank + midFog + veilPatch) * fogStr, 0.0, u_dark > 0.5 ? 0.70 : 0.82);

    float lightX = mix(u_moonDir.x, u_sunDir.x, smoothstep(0.15, 0.85, dayVis));
    float tyndall = exp(-abs((uv.x - 0.5) * 1.65 - lightX * 0.68) * 1.70) * smoothstep(0.88, 0.08, uv.y);

    // 亮洁温润的珠白/银蓝流岚色（与下方深润镜湖蓝形成 unmistakable 的物理空气层分离！）
    vec3 fogBaseCol = u_dark > 0.5
        ? mix(vec3(0.20, 0.28, 0.38), vec3(0.14, 0.21, 0.32), nightVis)
        : mix(vec3(0.86, 0.91, 0.95), vec3(0.62, 0.71, 0.82), nightVis);
    vec3 fogLitCol = u_dark > 0.5
        ? mix(vec3(0.44, 0.57, 0.72), vec3(0.56, 0.46, 0.52), fireWeight * 0.55)
        : mix(vec3(0.96, 0.98, 0.995), vec3(1.00, 0.92, 0.87), fireWeight * 0.68);

    float bankCore = clamp(tyndall * 0.40 + (midFog + veilPatch) * 1.15 + farFogBank * 0.55, 0.0, 0.94);
    vec3 fogCol = mix(fogBaseCol, fogLitCol, bankCore);

    // 真实散射消光：浓雾团核心同时压缩背后水面与水波的对比度，杜绝锐利线条穿透浓雾的假象
    float scatterLift = smoothstep(0.28, 0.80, totalFog);
    vec3 softened = mix(col, fogCol, totalFog);
    return mix(softened, fogCol, scatterLift * 0.16);
}

/**
 * 左上角四季双树临水悬枝倒影（共享统一波面法线 nTotal 物理折断与微风摇曳）：
 * - 明确两棵树：左岸红枫（Tree 1，leafHue < 0.5）+ 上岸银杏（Tree 2，leafHue > 0.5）；
 * - 初春：枝叶稀疏、刚刚抽芽的纤巧嫩绿新叶；
 * - 盛夏：苍翠浓荫全覆盖；
 * - 深秋：左岸红枫绯红朱丹 + 上岸银杏灿烂金黄；
 * - 寒冬：落叶净尽，双树枝干与枝杈被蓬松厚实的洁白大雪覆盖（带立体冷蓝阴影与暖白雪顶）。
 */
vec3 compositeTreeReflection(vec3 baseWater, vec2 uv, float aspect, vec2 nTotal, float waveEnergy, float sunShade, float moonShade) {
    vec2 baseUv = vec2(uv.x * aspect / 0.64, uv.y / 0.60);
    if (baseUv.x > 1.08 || baseUv.y > 1.08) return baseWater;

    float sp = u_seasonWeights.x;
    float su = u_seasonWeights.y;
    float au = u_seasonWeights.z;
    float wi = u_seasonWeights.w;

    // 365 天精细植物物候：落叶→枯叶→光秃→初雪→化雪→大雪维持→融雪→早春抽芽→盛夏满冠
    float matureCut = u_treePhenology.x;
    float budShow = u_treePhenology.y;
    float witherAmt = u_treePhenology.z;
    float phenSnow = u_treePhenology.w;

    // 寒冬厚雪压枝时枝条略沉稳（轻度阻尼，既保留清晰可见的摇曳又带雪枝分量）
    float snowCover = max(phenSnow, u_weather.z * 0.92);
    float tipReach = clamp(length(baseUv), 0.0, 1.35);

    // =========================================================================
    // 克制自然的三级物理风动树冠（粗干稳固锚定、外梢细枝顺风弯折回弹、有叶季节叠加叶柄微颤与翻叶光泽）：
    // =========================================================================
    float windStrength = clamp(u_seasonFx.z, 0.30, 3.0);
    float windNorm = clamp((windStrength - 0.30) / 1.70, 0.0, 1.0);
    float stormExtra = max(0.0, windStrength - 2.0) * 0.35;
    float wt = u_breezeTime.w;

    vec2 wpTree = vec2(uv.x * aspect, uv.y);
    vec2 treeGustUv = wpTree * 0.32 - vec2(u_breezeTime.x * 0.5, u_breezeTime.y * 0.25) + u_seed.xy * 1.9;
    float treeGustRaw = texture2D(u_noiseTex, treeGustUv).a;
    float treeGust = smoothstep(mix(0.40, 0.16, windNorm), mix(0.78, 0.58, windNorm), treeGustRaw);

    vec2 eddyUv = baseUv * 1.05 - vec2(u_breezeTime.x * 1.5, u_breezeTime.y * 0.75) + u_seed.zw * 2.3;
    vec4 eddyN = texture2D(u_noiseTex, eddyUv);

    vec2 wBase = normalize(u_windDir + vec2(0.0001, 0.0));
    float veerAng = (eddyN.g - 0.5) * (0.24 + 0.14 * windNorm);
    float vc = cos(veerAng);
    float vs = sin(veerAng);
    vec2 windDir = vec2(wBase.x * vc - wBase.y * vs, wBase.x * vs + wBase.y * vc);
    vec2 windPerp = vec2(-windDir.y, windDir.x);

    vec2 fromRoot = baseUv - vec2(0.03, 0.03);
    float dRoot = length(fromRoot);
    vec2 radDir = fromRoot / max(0.04, dRoot);
    vec2 tanDir = vec2(-radDir.y, radDir.x);

    float coarseWood = texture2D(u_treeTex, clamp(baseUv, vec2(0.002), vec2(0.996)), 3.2).r;
    float rootFree = smoothstep(0.10, 0.34, dRoot);
    float boughFlex = rootFree * clamp(dRoot * dRoot * 0.95, 0.0, 1.0) * (1.0 - smoothstep(0.48, 0.86, coarseWood) * 0.82);
    float twigFlex = smoothstep(0.18, 0.48, dRoot) * (1.0 - smoothstep(0.36, 0.76, coarseWood));
    float snowDamp = mix(1.0, 0.82, snowCover);

    // Tier 1：主枝克制顺风弯折（全部频率为 0.05 精确整数倍）
    float boughWave = sin(wt * 0.95 + (baseUv.x - baseUv.y) * 2.2 + eddyN.r * 2.0 + u_seed.x * 6.28);
    float boughGustPush = (0.40 + 0.75 * treeGust) * (windNorm * 0.78 + stormExtra * 0.45);
    float boughOsc = boughWave * (0.32 + 0.58 * windNorm + 0.30 * treeGust) * (0.42 + 0.58 * windNorm);
    vec2 boughDir = dot(windDir, tanDir) * tanDir + windDir * 0.20;
    vec2 boughDisp = boughDir * ((boughGustPush * 0.0085 + boughOsc * 0.0065) * boughFlex);

    // Tier 2：外梢细枝自然顺风倾斜 + 柔韧回弹
    float twigPh1 = wt * 1.85 + baseUv.x * 3.8 + baseUv.y * 3.2 + eddyN.r * 3.0 + u_seed.y * 6.28;
    float twigPh2 = wt * 2.85 - baseUv.x * 4.8 + baseUv.y * 5.2 + eddyN.b * 3.4 + u_seed.z * 6.28;
    float twigSwing = sin(twigPh1) * 0.66 + sin(twigPh2) * 0.34;
    float twigCross = cos(twigPh1 + 0.9) * 0.60 + sin(twigPh2 + 1.4) * 0.40;
    float twigMeanBend = (0.35 + 0.80 * treeGust) * (0.0025 + 0.0120 * windNorm + 0.0060 * stormExtra);
    float twigOscAmp = (0.0030 + 0.0095 * windNorm + 0.0045 * stormExtra) * (0.60 + 0.62 * treeGust) * snowDamp;
    vec2 fineTwigDisp = (
        windDir * (twigMeanBend + twigSwing * twigOscAmp) +
        windPerp * (twigCross * twigOscAmp * 0.40)
    ) * twigFlex;

    vec2 branchUv = baseUv - (boughDisp + fineTwigDisp) + vec2(nTotal.x * 0.25, -nTotal.y * 0.34);
    if (branchUv.x <= 0.002 || branchUv.y <= 0.002 || branchUv.x >= 0.996 || branchUv.y >= 0.996) {
        return baseWater;
    }

    vec4 trBranch = texture2D(u_treeTex, branchUv);
    float woodA = trBranch.r;
    float barkHue = trBranch.b;
    float snowRaw = trBranch.a;

    // Tier 3：叶片高频微颤 + 迎风翻叶微光（冬季自动跳过）
    float leafPrio = 0.0;
    float leafHue = barkHue;
    float leafShimmer = 0.0;
    bool hasFoliage = (sp + su + au) > 0.005 && (matureCut < 0.84 || budShow > 0.005);
    if (hasFoliage) {
        float lf1 = sin(wt * 4.80 + baseUv.x * 19.0 - baseUv.y * 16.0 + eddyN.a * 4.6);
        float lf2 = cos(wt * 6.80 - baseUv.x * 23.0 + baseUv.y * 21.0 + eddyN.g * 5.0);
        float leafFlex = smoothstep(0.14, 0.40, dRoot) * (1.0 - smoothstep(0.45, 0.82, coarseWood) * 0.55);
        float leafAmp = (0.0014 + 0.0042 * windNorm + 0.0020 * stormExtra) * (0.55 + 0.78 * treeGust) * leafFlex;
        vec2 leafFlutterDisp = (windDir * (0.35 + lf1 * 0.65) + windPerp * (lf2 * 0.80)) * leafAmp;
        vec2 leafUv = clamp(branchUv - leafFlutterDisp, vec2(0.002), vec2(0.996));
        vec4 trLeaf = texture2D(u_treeTex, leafUv);
        leafPrio = trLeaf.g;
        leafHue = trLeaf.b;
        leafShimmer = (lf1 * 0.55 + lf2 * 0.45) * (0.032 + 0.075 * windNorm + 0.050 * treeGust) * leafFlex;
    }

    // 物理积雪与融雪形态（自然物候 + 手动「飘雪」天气联动）：
    // 初雪与化雪时优先在平缓粗枝脊上凝积/残留，细梢与薄边先融化，大雪时全冠厚实覆雪！
    // 下限严格锁在 > 0（0.015），杜绝大雪期（snowCover → 1）将空水面 snowRaw=0 误判为积雪！
    float snowCut = mix(0.90, 0.14, snowCover);
    float snowLo = max(0.015, snowCut - 0.14);
    float snowA = smoothstep(snowLo, snowCut + 0.14, snowRaw) * smoothstep(0.0, 0.18, snowCover) * mix(0.72, 1.0, snowCover);

    // 彻底杜绝「冬季叶子变小逆生长」：
    // - 成熟全尺寸叶（0.20..0.78）按 matureCut 锐利逐片凋落（只变枯、变少，绝不向内缩成小芽）；
    // - 春芽层（0.88..1.00）在秋冬恒被排除，仅在春季抽芽期（budShow > 0）于裸枝梢头萌发！
    float isBudBand = smoothstep(0.80, 0.85, leafPrio);
    float canopyFillBud = smoothstep(0.50, 0.26, matureCut);
    float matureMask = smoothstep(matureCut - 0.025, matureCut + 0.025, leafPrio) * smoothstep(0.08, 0.18, leafPrio);
    float matureA = matureMask * mix(1.0 - isBudBand, 1.0, canopyFillBud);
    float budA = smoothstep(0.79, 0.87, leafPrio) * budShow;
    float leafA = max(matureA, budA);

    if (woodA <= 0.01 && leafA <= 0.01 && snowA <= 0.01) return baseWater;

    float dayVis = u_skyParams.z;
    float nightVis = u_skyParams.w;
    float fireWeight = u_cloudMood.x;
    float blueAfterglow = u_cloudMood.y;

    // 枝干与叶片分别独立解码树种与 3D 光影，微颤错位时红枫与银杏依然零串色
    float isTree2Bark = smoothstep(0.44, 0.56, barkHue);
    float barkTone = isTree2Bark > 0.5 ? clamp((barkHue - 0.56) / 0.40, 0.0, 1.0) : clamp((barkHue - 0.04) / 0.40, 0.0, 1.0);
    float isTree2 = smoothstep(0.44, 0.56, leafHue);
    float localTone = isTree2 > 0.5 ? clamp((leafHue - 0.56) / 0.40, 0.0, 1.0) : clamp((leafHue - 0.04) / 0.40, 0.0, 1.0);

    // 1. 真 3D 圆柱体树皮光影与前后景景深差（红枫树皮略暖深褐，银杏树皮略冷灰褐；近景明晰、远景沉敛）
    vec3 barkShadDay = mix(
        u_dark > 0.5 ? vec3(0.06, 0.05, 0.07) : mix(vec3(0.14, 0.11, 0.10), vec3(0.12, 0.13, 0.15), isTree2Bark),
        vec3(0.10, 0.14, 0.22),
        wi
    );
    vec3 barkLitDay = mix(
        u_dark > 0.5 ? vec3(0.18, 0.16, 0.19) : mix(vec3(0.36, 0.30, 0.26), vec3(0.33, 0.34, 0.37), isTree2Bark),
        vec3(0.28, 0.34, 0.44),
        wi
    );
    vec3 barkDay = mix(barkShadDay, barkLitDay, smoothstep(0.08, 0.92, barkTone));
    if (fireWeight > 0.01) {
        barkDay = mix(barkDay, barkDay * vec3(1.22, 0.88, 0.74) + vec3(0.08, 0.03, 0.01) * barkTone, fireWeight * 0.58);
    }
    if (blueAfterglow > 0.01) {
        barkDay = mix(barkDay, mix(vec3(0.12, 0.15, 0.28), vec3(0.26, 0.29, 0.46), barkTone), blueAfterglow * 0.44);
    }
    if (sunShade > 0.004) {
        barkDay = mix(barkDay, barkDay * vec3(0.76, 0.82, 0.92), sunShade * (0.45 + 0.30 * barkTone));
    }
    vec3 barkNight = mix(
        u_dark > 0.5 ? vec3(0.014, 0.022, 0.044) : vec3(0.055, 0.084, 0.155),
        u_dark > 0.5 ? vec3(0.040, 0.060, 0.104) : vec3(0.132, 0.178, 0.275),
        barkTone
    );
    vec3 barkCol = mix(barkDay, barkNight, nightVis);
    // 雨天湿润树皮色泽更深沉润泽
    if (u_weather.y > 0.01) {
        barkCol *= mix(1.0, 0.80, u_weather.y);
    }

    // 2. 四季双树叶片配色（leafHue < 0.5 = 左岸红枫系；leafHue > 0.5 = 上岸银杏系）

    // 初春刚刚发芽：娇嫩黄绿/青翠新芽（左树偏嫩芽浅翠，上树偏鹅黄新绿 + 极少量微白花芽）
    vec3 spTree1 = mix(vec3(0.46, 0.72, 0.38), vec3(0.66, 0.84, 0.46), localTone);
    vec3 spTree2 = mix(vec3(0.58, 0.79, 0.42), vec3(0.84, 0.90, 0.58), localTone);
    vec3 springCol = mix(spTree1, spTree2, isTree2);

    // 盛夏苍翠浓荫：树冠由内影深翠向外梢透光青金自然过渡，双树叶色略有冷暖深浅更显立体层次
    vec3 suTree1 = mix(vec3(0.09, 0.28, 0.19), vec3(0.24, 0.56, 0.30), smoothstep(0.08, 0.72, localTone));
    suTree1 = mix(suTree1, vec3(0.42, 0.72, 0.36), smoothstep(0.70, 1.00, localTone));
    vec3 suTree2 = mix(vec3(0.16, 0.40, 0.26), vec3(0.44, 0.72, 0.38), smoothstep(0.08, 0.74, localTone));
    suTree2 = mix(suTree2, vec3(0.64, 0.84, 0.44), smoothstep(0.72, 1.00, localTone));
    vec3 summerCol = mix(suTree1, suTree2, isTree2);

    // 深秋双色惊艳：左岸红枫（内荫深酒红 → 中段京都绯红 → 梢头炽烈朱丹）+ 上岸银杏（内荫暖琥珀 → 梢头灿烂银杏金）
    vec3 auMaple = mix(vec3(0.44, 0.07, 0.10), vec3(0.84, 0.22, 0.13), smoothstep(0.08, 0.68, localTone));
    auMaple = mix(auMaple, vec3(0.95, 0.42, 0.16), smoothstep(0.68, 1.00, localTone));
    vec3 auGinkgo = mix(vec3(0.78, 0.44, 0.10), vec3(0.96, 0.74, 0.18), smoothstep(0.08, 0.72, localTone));
    auGinkgo = mix(auGinkgo, vec3(1.00, 0.88, 0.34), smoothstep(0.72, 1.00, localTone));
    vec3 autumnCol = mix(auMaple, auGinkgo, isTree2);

    // 仅在有叶季节间归一化插值，并叠加深秋→初冬「枯叶化」（鲜红/金黄自然枯转为焦茶红褐与枯黄琥珀，枝叶只变枯变少、绝不缩小）
    float foliageSum = max(0.001, sp + su + au);
    vec3 leafCol = (springCol * sp + summerCol * su + autumnCol * au) / foliageSum;
    if (budA > matureA) {
        leafCol = mix(leafCol, springCol, smoothstep(0.0, 0.45, budShow));
    }
    if (witherAmt > 0.01) {
        vec3 dryMaple = mix(vec3(0.24, 0.12, 0.09), vec3(0.46, 0.24, 0.14), smoothstep(0.08, 0.92, localTone));
        vec3 dryGinkgo = mix(vec3(0.38, 0.27, 0.13), vec3(0.62, 0.46, 0.22), smoothstep(0.08, 0.92, localTone));
        vec3 dryCol = mix(dryMaple, dryGinkgo, isTree2);
        leafCol = mix(leafCol, dryCol, clamp(witherAmt * 0.92, 0.0, 0.94));
    }

    // 3. 24 小时全连续真实天光响应（正午透亮 → 晨曦/暮金暖染 → 蓝调暮紫 → 月宵冷蓝 + 云遮日时向阳高光柔和转冷暗）
    float sunLift = mix(0.92, 1.05, smoothstep(0.24, 0.52, u_sunDir.y)) * dayVis + (1.0 - dayVis);
    float shimmerVis = (0.32 + 0.68 * dayVis * (1.0 - sunShade * 0.55)) * (1.0 - nightVis * 0.65);
    leafCol *= sunLift * (1.0 + leafShimmer * shimmerVis);
    if (sunShade > 0.004) {
        vec3 shadedLeaf = leafCol * vec3(0.76, 0.83, 0.93);
        leafCol = mix(leafCol, shadedLeaf, sunShade * (0.48 + 0.36 * localTone));
    }
    if (fireWeight > 0.01) {
        vec3 sunsetLeaf = mix(leafCol * vec3(0.94, 0.72, 0.66), vec3(1.00, 0.66, 0.26), 0.38 * localTone);
        leafCol = mix(leafCol, sunsetLeaf, fireWeight * 0.76);
    }
    if (blueAfterglow > 0.01) {
        vec3 twilightLeaf = mix(vec3(0.26, 0.30, 0.48), leafCol * vec3(0.76, 0.78, 0.98) + vec3(0.06, 0.04, 0.12), 0.58);
        leafCol = mix(leafCol, twilightLeaf, blueAfterglow * 0.56);
    }
    if (nightVis > 0.01) {
        vec3 nightTint = u_dark > 0.5 ? vec3(0.032, 0.058, 0.118) : vec3(0.105, 0.162, 0.285);
        vec3 nocturnalLeaf = mix(nightTint, leafCol * (u_dark > 0.5 ? 0.15 : 0.28) + nightTint * 0.48, 0.42 + 0.34 * localTone);
        leafCol = mix(leafCol, nocturnalLeaf, smoothstep(0.05, 0.85, nightVis));
    }
    if (u_dark > 0.5 && dayVis > 0.01) {
        leafCol *= mix(0.68, 0.82, fireWeight);
    }
    if (u_weather.y > 0.01) {
        leafCol *= mix(1.0, 0.88, u_weather.y);
    }

    // 4. 严格与 135° 刚体旋转后的真实朝天轴 REFLECTION_SKY_DIR = (+0.7071, +0.7071) 一致的寒冬积雪立体着色：
    // 朝天雪顶（+skyDir 侧）明亮洁白，紧贴枝干的背天面（-skyDir 侧）带冷冰蓝阴影（随 branchUv 同步摆动）
    vec3 snowCol = vec3(0.96, 0.98, 1.00);
    if (snowA > 0.01) {
        float snowSkySide = texture2D(u_treeTex, clamp(branchUv + vec2(0.0038, 0.0038), vec2(0.002), vec2(0.996))).a;
        float snowShade = clamp(0.46 + (snowRaw - snowSkySide) * 1.55, 0.0, 1.0);
        vec3 snowLitDay = u_dark > 0.5 ? vec3(0.78, 0.86, 0.96) : vec3(0.995, 0.998, 1.00);
        vec3 snowShadDay = u_dark > 0.5 ? vec3(0.36, 0.48, 0.66) : vec3(0.70, 0.81, 0.94);
        vec3 snowDay = mix(snowShadDay, snowLitDay, snowShade);
        if (fireWeight > 0.01) {
            snowDay = mix(snowDay, mix(vec3(0.76, 0.68, 0.82), vec3(1.00, 0.86, 0.72), snowShade), fireWeight * 0.68);
        }
        if (blueAfterglow > 0.01) {
            snowDay = mix(snowDay, mix(vec3(0.50, 0.58, 0.80), vec3(0.84, 0.86, 0.97), snowShade), blueAfterglow * 0.52);
        }
        if (sunShade > 0.004) {
            snowDay = mix(snowDay, mix(snowShadDay, snowDay * vec3(0.84, 0.90, 0.98), 0.55), sunShade * 0.62);
        }
        vec3 snowNight = mix(
            u_dark > 0.5 ? vec3(0.11, 0.18, 0.30) : vec3(0.28, 0.38, 0.54),
            u_dark > 0.5 ? vec3(0.36, 0.48, 0.64) : vec3(0.56, 0.65, 0.78),
            snowShade
        );
        if (moonShade > 0.004) {
            snowNight = mix(snowNight, snowNight * vec3(0.70, 0.78, 0.90), moonShade * 0.62);
        }
        snowCol = mix(snowDay, snowNight, nightVis);
    }

    // 5. 3D 枝干 → 叶片 → 镜像厚雪三层自然合成（倒影深处轻微融入水体色泽，真实贴合镜湖）
    float coverA = woodA;
    vec3 treeCol = barkCol;

    if (leafA > 0.01) {
        float leafMix = leafA / max(0.001, leafA + coverA * 0.55);
        treeCol = mix(treeCol, leafCol, leafMix);
        coverA = clamp(coverA + leafA * (1.0 - coverA * 0.25), 0.0, 1.0);
    }
    if (snowA > 0.01) {
        // 枝干上方有木质底色时按积雪厚度平滑覆盖；超出枝干轮廓的纯雪边缘（coverA → 0）必须为 100% 纯雪色，杜绝混入深色树皮形成暗晕
        float snowOnWood = smoothstep(0.14, 0.64, snowA);
        float snowMix = mix(1.0, snowOnWood, coverA);
        treeCol = mix(treeCol, snowCol, snowMix);
        coverA = max(coverA, snowA * 0.96);
    }

    if (coverA <= 0.005) return baseWater;

    // 夜晚树影在水面降亮基础上再额外叠一层沉敛压暗，避免夜湖左上角树冠/雪枝发亮抢镜
    float treeNightLayer = smoothstep(0.05, 0.85, nightVis);
    if (treeNightLayer > 0.005) {
        vec3 nightTreeSink = mix(baseWater * 0.72, u_deepWater, 0.55);
        treeCol = mix(treeCol * (u_dark > 0.5 ? 0.72 : 0.74), nightTreeSink, treeNightLayer * (u_dark > 0.5 ? 0.28 : 0.24));
    }

    float edgeFade = smoothstep(0.99, 0.82, max(branchUv.x, branchUv.y));
    float treeFogStr = clamp(u_weather.w - max(u_weather.y, u_weather.z) * 0.65, 0.0, 1.0);
    // 树影仅保留极其轻柔的高空远景雾气柔化（树冠到水面的空气衰减）；主要前景遮挡统一交由水面之上的 applyLakeFogVeil 负责，确保水/树/波三者 Z 轴严格一致！
    float reflOpacity = mix(0.84, 0.66, clamp(waveEnergy * 0.9, 0.0, 1.0)) * (u_dark > 0.5 ? 0.90 : 0.85) * (1.0 - treeFogStr * mix(0.16, 0.22, isTree2));
    float depthWaterMix = mix(0.12, 0.20, clamp(baseUv.y * 0.85, 0.0, 1.0));
    vec3 reflectedTree = mix(treeCol, mix(baseWater, u_deepWater, 0.34), mix(depthWaterMix, 0.08, snowCover));
    if (treeFogStr > 0.01) {
        float upperAirHaze = clamp((mix(0.22, 0.30, isTree2) + tipReach * 0.22) * treeFogStr, 0.0, 0.58);
        reflectedTree = mix(reflectedTree, mix(u_horizon, baseWater, 0.35), upperAirHaze);
    }
    return mix(baseWater, reflectedTree, coverA * edgeFade * reflOpacity);
}

void main() {
    float aspect = u_resolution.x / max(1.0, u_resolution.y);
    float sunGlow = u_skyParams.x;
    float cloudCover = u_skyParams.y;
    float dayVis = u_skyParams.z;
    float nightVis = u_skyParams.w;
    float fireWeight = u_cloudMood.x;
    float moonPower = 0.34 + 0.66 * u_cloudMood.w;

    // 1. 统一 3D 斜视观察射线 I
    float camY = mix(-0.24, -0.82, pow(max(v_uv.y, 0.0001), 0.95));
    vec3 rawI = vec3((v_uv.x - 0.5) * aspect * 0.68, camY, 1.0);
    vec3 I = normalize(rawI);
    vec3 V = -I;

    // 2. 统一水体高度场与法线管线：先算湖风波场与雨滴波场（高度 + 坡度），再让点击波包在同一高度场中发生顺风漂移、相位折射与波-波融合！
    vec2 windGrad;
    vec2 capGrad;
    float windHeight;
    float gust;
    float windSlopeMag;
    evalLakeWindWaves(v_uv, aspect, windGrad, capGrad, windHeight, gust, windSlopeMag);

    vec2 rainGrad;
    float rainHeight;
    float rainEnergy;
    float splashGlint;
    evalRainRipples(v_uv, aspect, rainGrad, rainHeight, rainEnergy, splashGlint);

    vec2 dropGrad;
    float hC;
    evalClickWavePackets(v_uv, aspect, windGrad, windHeight, gust, rainGrad, rainHeight, rainEnergy, dropGrad, hC);

    // 真实水体矢量叠加（所有水波一律只经由统一表面法线 N 与高度 hTotal 驱动，彻底消除“独立圆形点击特效”）
    vec2 bgWaveGrad = windGrad + rainGrad;
    float alignBoost = 1.0 + clamp(dot(dropGrad, bgWaveGrad) * 32.0, -0.22, 0.28);
    vec2 nTotal = (dropGrad + bgWaveGrad) * alignBoost;
    float hTotal = windHeight + rainHeight + hC;
    float totalSlope = length(nTotal);
    float superposedEnergy = clamp(totalSlope * 4.2, 0.0, 1.0);

    vec3 N0 = vec3(0.0, 1.0, 0.0);
    vec3 N = normalize(vec3(nTotal.x * 0.96, 1.0, -nTotal.y * 0.96));

    // 2.5. 全局云遮日 & 云遮月（CPU 每帧精确评估 1 次并通过 u_bodyOcc 下发，与湖面流云倒影 100% 同源）
    float fogStrMain = clamp(u_weather.w - max(u_weather.y, u_weather.z) * 0.65, 0.0, 1.0);
    float weatherClear = 1.0 - clamp(u_weather.x * 0.72 + max(u_weather.y, u_weather.z) * 0.85 + fogStrMain * 0.82, 0.0, 0.92);
    float clearDayFactor = dayVis * weatherClear;
    float clearNightFactor = nightVis * weatherClear;
    float sunShade = smoothstep(0.08, 0.78, u_bodyOcc.x) * clearDayFactor;
    float moonShade = smoothstep(0.08, 0.78, u_bodyOcc.y) * clearNightFactor;
    float sunSkyOpen = mix(1.0, 0.14, sunShade);
    float moonSkyOpen = mix(1.0, 0.14, moonShade);

    // 3. 物理镜面反射 R = reflect(I, N)
    vec3 R = reflect(I, N);
    float topScreenMist = smoothstep(0.11, 0.0, v_uv.y) * 0.45;
    vec3 reflected = traceSkyDome(R, I, windGrad + rainGrad * 0.55, dropGrad, totalSlope, topScreenMist, sunShade, moonShade);

    // 4. 左上角四季双树倒影合成
    float combinedEnergy = clamp(superposedEnergy * 0.85 + gust * 0.26, 0.0, 1.0);
    reflected = compositeTreeReflection(reflected, v_uv, aspect, nTotal, combinedEnergy, sunShade, moonShade);

    // 5. 真·线性物理菲涅尔波面明暗 + 湖面流云投影带（日间/月夜流云掠过湖面留下移动云荫，云遮日/月时全湖同步沉入清凉阴影）
    float cosCalm = clamp(dot(V, N0), 0.0, 1.0);
    float cosWave = clamp(dot(V, N), 0.0, 1.0);
    float slopeDelta = cosWave - cosCalm;
    float bodyShade = max(sunShade, moonShade);

    float waterReveal = clamp(slopeDelta * 1.30 + max(0.0, -hTotal) * 0.25, 0.0, 0.33);
    vec3 col = mix(reflected, u_deepWater, waterReveal * (u_dark > 0.5 ? 0.68 : 0.44));
    float crestLift = clamp(-slopeDelta * 0.84, 0.0, 0.12) * mix(1.0, 0.52, bodyShade);
    col += mix(u_midSky, u_horizon, 0.55) * crestLift * (u_dark > 0.5 ? 0.54 : 0.36);

    // 夜晚水面整体柔和降亮并随近景水深轻柔沉入深蓝镜水（保留月光/星辉与树影层级感）
    if (nightVis > 0.01) {
        float nightFade = smoothstep(0.02, 0.82, nightVis);
        float lakeDepthFactor = smoothstep(0.04, 0.82, v_uv.y);
        float waterDim = nightFade * mix(u_dark > 0.5 ? 0.12 : 0.10, u_dark > 0.5 ? 0.26 : 0.24, lakeDepthFactor);
        col = mix(col, u_deepWater, waterDim * 0.52);
        col *= (1.0 - waterDim * 0.46);
    }

    float clearSkyFactor = max(clearDayFactor, clearNightFactor);
    if (clearSkyFactor > 0.01) {
        vec2 lakeCloudXZ = vec2((v_uv.x - 0.5) * aspect * 1.35, 1.0 / (0.28 + v_uv.y * 0.92)) + u_domLightDir.xz * 0.45;
        float localCloudShadow = smoothstep(0.18, 0.68, sampleCumulusShadow(lakeCloudXZ * 0.55, 0.38, cloudCover)) * clearSkyFactor;
        float lakeShade = clamp(localCloudShadow * 0.42 + bodyShade * 0.72, 0.0, 1.0) * smoothstep(0.04, 0.34, v_uv.y);
        vec3 coolLakeShadow = mix(u_deepWater, u_midSky * vec3(0.68, 0.78, 0.92), u_dark > 0.5 ? 0.26 : 0.54);
        col = mix(col, coolLakeShadow, lakeShade * (u_dark > 0.5 ? 0.26 : 0.20));
    }

    // 6. 纯物理波面法线驱动的日/月纵向光柱（浮光跃金 / 浮光跃银）：
    //    100% 由真实水面波浪（nTotal + 同源物理毛细波 capGrad）与半角向量 H 的 Cox-Munk 斜率匹配自然生出：
    //    - 零假噪点贴图，每一颗碎金/碎银亮斑都严密贴合真实水波迎光波脊；
    //    - 日间太阳浮光跃金能量显著强于夜间月光，从远岸到近水连成一道璀璨跃动的纵向金色波光，波谷自然沉暗！
    float weatherSpecVis = 1.0 - clamp(u_weather.x * 0.72 + max(u_weather.y, u_weather.z) * 0.85 + fogStrMain * 0.82, 0.0, 0.94);
    vec2 nSpec2 = nTotal + capGrad * 1.45;
    float specSlopeMag = length(nSpec2);
    float rippleActive = smoothstep(0.005, 0.024, specSlopeMag);
    if (rippleActive > 0.004 && weatherSpecVis > 0.01) {
        vec2 nSpecSlope = vec2(nSpec2.x, -nSpec2.y);
        vec2 waveSlopeSpec = vec2(nSpecSlope.x * 1.25, nSpecSlope.y * 3.85);
        float windRough = clamp((u_seasonFx.z - 0.30) / 1.70, 0.0, 1.0);
        float depthFade = smoothstep(0.03, 0.12, v_uv.y);

        if (nightVis > 0.01) {
            vec3 Hmoon = normalize(u_moonDir + V);
            vec2 hMoon = Hmoon.xz / max(0.18, Hmoon.y);
            vec2 mErr = waveSlopeSpec - hMoon;
            float rxM = mix(0.018, 0.034, windRough);
            float ryM = mix(0.038, 0.068, windRough);
            float mTight = exp(-0.5 * ((mErr.x * mErr.x) / (rxM * rxM) + (mErr.y * mErr.y) / (ryM * ryM)));
            float mBroad = exp(-0.5 * ((mErr.x * mErr.x) / (rxM * rxM * 4.0) + (mErr.y * mErr.y) / (ryM * ryM * 4.8))) * smoothstep(-0.004, 0.034, abs(nSpecSlope.y));
            float mVis = rippleActive * depthFade * smoothstep(0.04, 0.42, nightVis) * moonPower * moonSkyOpen * weatherSpecVis;
            float rawMoon = (mTight * 0.98 + mBroad * 0.28) * mVis;
            float moonGlint = rawMoon / (1.0 + rawMoon * 0.58);

            vec3 moonCol = mix(vec3(0.76, 0.87, 0.99), vec3(0.99, 0.96, 0.88), clamp(mTight * 1.5, 0.0, 1.0));
            col += moonCol * moonGlint * (u_dark > 0.5 ? 0.82 : 0.48);
        }

        if (dayVis > 0.01) {
            vec3 Hsun = normalize(u_sunDir + V);
            vec2 hSun = Hsun.xz / max(0.18, Hsun.y);
            // 严格纵向聚焦（窄 rxS）+ 全湖波脊俯仰匹配（真实毛细波脊 nSpecSlope.y 扫过 hSun.y 即刻迸发耀眼碎金！）
            vec2 sErr = waveSlopeSpec - hSun;
            // 破晓/夕阳低仰角掠射期利用水面高菲涅尔反射令波脊金柱更连贯璀璨，色彩转入纯粹熔金琥珀
            float lowSunAmt = 1.0 - smoothstep(0.14, 0.33, u_sunDir.y);
            float sunsetGold = clamp(max(fireWeight, lowSunAmt * 0.90), 0.0, 1.0);
            float rxS = mix(0.022, 0.044, windRough) * mix(1.0, 1.18, sunsetGold);
            float ryS = mix(0.048, 0.092, windRough) * mix(1.0, 1.28, sunsetGold);
            float sTight = exp(-0.5 * ((sErr.x * sErr.x) / (rxS * rxS) + (sErr.y * sErr.y) / (ryS * ryS)));
            // 仅在真正有坡度起伏的波脊上点亮柔金波肩（相邻波谷保持蓝/暮水色，形成强对比碎金条纹）
            float waveRidgeMask = smoothstep(0.010, 0.052, abs(nSpecSlope.y));
            float sBroad = exp(-0.5 * ((sErr.x * sErr.x) / (rxS * rxS * 4.4) + (sErr.y * sErr.y) / (ryS * ryS * 6.4))) * waveRidgeMask;

            float sunPathVis = mix(dayVis, smoothstep(0.02, 0.58, dayVis), sunsetGold);
            float goldenStr = mix(0.86, 1.22, sunsetGold);
            float sVis = rippleActive * depthFade * sunPathVis * goldenStr * sunSkyOpen * weatherSpecVis;

            // 保色度熔金着色：先以饱和琥珀暖金压低背景蓝通道（杜绝直接相加过曝成死白），再点亮晶莹碎金波尖
            vec3 goldShoulder = mix(vec3(1.00, 0.91, 0.62), vec3(1.00, 0.62, 0.14), sunsetGold);
            vec3 goldMidSpark = mix(vec3(1.00, 0.94, 0.72), vec3(1.00, 0.78, 0.26), sunsetGold);
            vec3 peakSparkCol = mix(vec3(1.00, 0.99, 0.88), vec3(1.00, 0.95, 0.66), sunsetGold);

            float shoulderAmt = clamp(sBroad * sVis * mix(u_dark > 0.5 ? 0.52 : 0.66, u_dark > 0.5 ? 0.74 : 0.86, sunsetGold), 0.0, 0.88);
            col = mix(col, goldShoulder, shoulderAmt);

            float rawSun = (sTight * mix(2.45, 2.85, sunsetGold) + sBroad * 0.62) * sVis;
            float sunGlint = rawSun / (1.0 + rawSun * 0.44);
            vec3 sparkTarget = mix(goldMidSpark, peakSparkCol, clamp(sTight * 1.35, 0.0, 1.0));
            if (u_dark > 0.5) {
                col += sparkTarget * sunGlint * mix(1.36, 1.52, sunsetGold);
            } else {
                float sparkBlend = clamp(sunGlint * mix(0.76, 0.94, sunsetGold), 0.0, 0.95);
                col = mix(col, sparkTarget, sparkBlend);
                col += peakSparkCol * (sTight * sunGlint * mix(0.46, 0.34, sunsetGold));
            }
        }
    }

    // 7. 统一波脊微光与雨滴入水微闪（完全按真实合成波面斜率响应，清透自然）
    float crestSpecEnergy = clamp(superposedEnergy * 0.78, 0.0, 1.0);
    if (crestSpecEnergy > 0.015 || splashGlint > 0.005) {
        vec3 Hsky = normalize(vec3(-0.348, 0.816, 0.458) + V);
        float ridgeSpec = pow(max(dot(N, Hsky), 0.0001), 122.0) * crestSpecEnergy;
        vec3 glintCol = mix(vec3(0.95, 0.985, 1.0), vec3(0.82, 0.91, 1.0), nightVis);
        col += glintCol * ridgeSpec * (u_dark > 0.5 ? 0.39 : 0.25);
        col += glintCol * splashGlint * (u_dark > 0.5 ? 0.42 : 0.30);
    }

    // 8. 空气前景层（严格位于水面、树影与全部水波之上！浓雾团同时自然遮掩水面/树影/水波，彻底杜绝层级错位）
    if (u_weather.w > 0.01) {
        col = applyLakeFogVeil(col, v_uv, aspect, dayVis, nightVis, fireWeight);
    }
    if (u_weather.y > 0.004) {
        col += evalAirborneRain(v_uv, aspect, dayVis, nightVis, fireWeight, u_weatherFx.y);
    }
    if (u_weather.z > 0.004) {
        vec3 snowLayerCol = evalAirborneSnow(v_uv, aspect, nightVis, fireWeight);
        col = col + snowLayerCol * (1.0 - col * (u_dark > 0.5 ? 0.25 : 0.52));
    }

    // 9. 寒冬与飘雪四角极轻霜镜晕
    if (u_seasonFx.w > 0.01) {
        vec2 edgeD = (v_uv - 0.5) * vec2(1.9, 1.9);
        float cornerFrost = smoothstep(0.62, 1.28, length(edgeD)) * u_seasonFx.w;
        vec3 frostCol = u_dark > 0.5 ? vec3(0.46, 0.70, 0.96) : vec3(0.95, 0.985, 1.00);
        col = mix(col, frostCol, cornerFrost * (u_dark > 0.5 ? 0.14 : 0.24));
    }

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;
