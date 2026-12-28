/**
 * water/shaders.ts
 *
 * WebGL1（ESSL 1.0）物理统一 3D 镜湖映天着色器（方案 B2：全 GPU 3D 湖平面解析波包）：
 * - 点击涟漪与自然猫爪阵风共享同一条斜视透视相机射线 I 与 y = 0 湖平面投影，彻底消除俯视正圆与斜视湖面的视角分裂；
 * - 点击波包采用纯解析 3D 色散毛细-重力波群（外圈主波 + 延迟回弹次波 + 远小近大斜视椭圆 + 浮点连续消融），零网格锯齿、零 CPU PDE、零纹理上传；
 * - 单一三维法线 N 统一驱动天空/6 层多态体积云/柔和日月亮影/左上角四季悬枝树影反射、菲涅尔波谷暗影与浪尖月光/夕阳高光。
 */

import { TREE_SWAY_GLSL, TREE_UV_SCALE_X, TREE_UV_SCALE_Y } from "./tree-shared-glsl";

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
uniform sampler2D u_leafTex;
uniform sampler2D u_skyDomeTex;
uniform float u_leafActive;
uniform vec4 u_leafBounds;
uniform float u_treeAge;
uniform float u_surfLeafActive;
uniform vec4 u_surfFgBounds;
uniform vec4 u_surfReflBounds;
uniform vec4 u_surfRippleBounds;
uniform vec4 u_sLeafA[12];
uniform vec4 u_sLeafB[12];
uniform vec4 u_sLeafC[12];
uniform vec4 u_sLeafD[12];
uniform float u_iceActive;
uniform vec4 u_icePos[6];
uniform vec4 u_iceState[6];
uniform vec2 u_resolution;
uniform float u_dark;
uniform float u_dropActive;
uniform vec4 u_drops[8];
// 隐藏彩蛋：连点水面 5 次浮现的「十万三千册」淡金目录双环法阵（xy=屏幕坐标, z=已过秒数<0未激活, w=随机旋转相位）
uniform vec4 u_grimoire;
uniform vec4 u_seed;

// CPU 预计算并周期包裹的天空与光照 Uniform（体积云与极光已移至 512×256 SkyDome FBO u_skyDomeTex）
uniform vec3 u_horizon;
uniform vec3 u_midSky;
uniform vec3 u_sunTint;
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

// 1-tap 粗粒度云体自阴影（供 Step 5 湖面流云投影带使用）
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

/**
 * 落叶与春樱触水瞬间的零延迟真实微涟漪（直接汇入统一波场 bgWaveGrad 与 hTotal，不占点击波槽位，零假白色光环）。
 */
void evalLeafLandingRipples(vec2 uv, float aspect, out vec2 leafGrad, out float leafHeight) {
    leafGrad = vec2(0.0);
    leafHeight = 0.0;
    if (u_surfLeafActive < 0.5) return;
    if (uv.x < u_surfRippleBounds.x || uv.x > u_surfRippleBounds.z || uv.y < u_surfRippleBounds.y || uv.y > u_surfRippleBounds.w) return;

    for (int i = 0; i < 12; i++) {
        vec4 lb = u_sLeafB[i];
        float alpha = lb.w;
        if (alpha < 0.0) break;
        if (alpha <= 0.01) continue;
        vec4 la = u_sLeafA[i];
        if (la.z > 0.001) continue;
        float age = u_sLeafD[i].z;
        if (age <= 0.001 || age >= 1.70) continue;

        float depthScale = mix(0.58, 1.18, clamp(la.y, 0.0, 1.0));
        float squash = mix(0.38, 0.65, clamp(la.y, 0.0, 1.0));
        vec2 raw = vec2((uv.x - la.x) * aspect, -(uv.y - la.y) / squash) / depthScale;
        if (abs(raw.x) > 0.22 || abs(raw.y) > 0.22) continue;
        float r = length(raw);
        if (r < 0.002 || r > 0.20) continue;

        float isPetal = lb.y < 0.5 ? 1.0 : 0.0;
        float r0 = (isPetal > 0.5 ? 0.014 : 0.020) + age * (isPetal > 0.5 ? 0.082 : 0.096);
        float dr = r - r0;
        float sigma = 0.014 + age * 0.015;
        if (abs(dr) > sigma * 3.0) continue;

        float env = exp(-(dr * dr) / (2.0 * sigma * sigma)) * smoothstep(0.002, 0.012, r);
        float life = smoothstep(0.0, 0.045, age) * exp(-age * 2.05) * smoothstep(1.65, 0.90, age);
        float amp = (isPetal > 0.5 ? 0.036 : 0.052) * lb.x * life * alpha;

        float k = isPetal > 0.5 ? 150.0 : 132.0;
        float ph = k * (r - age * 0.105);
        float sPh = sin(ph);
        float cPh = cos(ph);
        float slopeR = env * (cPh - (dr / (k * sigma * sigma)) * sPh) * amp;

        vec2 dir = raw / r;
        leafGrad += vec2(-slopeR * dir.x, slopeR * dir.y);
        leafHeight += env * sPh * amp * 0.48;
    }
}

float evalIceFloeSDF(vec2 p, float baseR, float melt, float seed) {
    float effR = baseR * (1.0 - melt * 0.66);
    float r = length(p);
    vec2 pSafe = p + vec2(0.00001, 0.0);
    float ang = atan(pSafe.y, pSafe.x);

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

float mapleLobeD(vec2 q, float len, float wid) {
    float t = clamp(q.y / len, 0.0, 1.0);
    float profile = sin(pow(t, 0.68) * 3.14159);
    float baseFill = (1.0 - smoothstep(0.0, 0.36, t)) * 0.44;
    float shoulder = 1.0 + 0.14 * sin(t * 9.4248) * smoothstep(0.20, 0.46, t) * (1.0 - smoothstep(0.76, 0.96, t));
    float halfW = wid * (profile * 0.92 + baseFill) * shoulder;
    float dx = abs(q.x) - halfW;
    float dy = max(-q.y - 0.05, q.y - len);
    return max(dx, dy);
}

/**
 * 植物学解析叶形 SDF（零纹理模糊，任意分辨率下皆锐利自然）：
 * - kind = 0：春樱缺口柔瓣；
 * - kind = 1：五裂日本红枫叶 + 掌状叶脉；
 * - kind = 2：宽扇浅凹微波缘银杏叶 + 细柄放射叶脉（严格对齐真实银杏形态）。
 */
vec2 evalLeafShapeSDF(vec2 p, float kind) {
    if (kind < 0.5) {
        vec2 q = vec2(p.x * 1.24, p.y - 0.04);
        float r = length(q);
        vec2 qSafe = q + vec2(0.00001, 0.0);
        float a = atan(qSafe.y, qSafe.x);
        float tipNotch = smoothstep(0.65, 1.0, sin(a)) * 0.16 * exp(-abs(q.x) * 4.5);
        float baseTaper = smoothstep(-0.20, -0.95, q.y) * 0.18;
        float rad = 0.62 - tipNotch - baseTaper + 0.06 * cos(a * 2.0);
        float d = r - rad;
        float mask = smoothstep(0.08, -0.05, d);
        float centerGrad = clamp(0.55 - q.y * 0.55, 0.0, 1.0);
        return vec2(mask, centerGrad);
    } else if (kind < 1.5) {
        vec2 q = p - vec2(0.0, -0.22);
        vec2 qM = vec2(abs(q.x), q.y);
        float d0 = mapleLobeD(q, 0.96, 0.27);
        vec2 q1 = vec2(qM.x * 0.6691 - qM.y * 0.7431, qM.x * 0.7431 + qM.y * 0.6691);
        float d1 = mapleLobeD(q1, 0.78, 0.23);
        vec2 q2 = vec2(qM.x * (-0.0698) - qM.y * 0.9976, qM.x * 0.9976 + qM.y * (-0.0698));
        float d2 = mapleLobeD(q2, 0.48, 0.17);
        float palmD = length(q - vec2(0.0, 0.18)) - 0.25;
        float stemD = max(abs(q.x) - 0.028, max(q.y - 0.05, -q.y - 0.42));
        float d = min(min(min(d0, d1), min(d2, palmD)), stemD);
        float mask = smoothstep(0.075, -0.04, d);
        float v0 = exp(-abs(q.x) * 18.0) * smoothstep(0.90, 0.04, q.y) * step(-0.02, q.y);
        float v1 = exp(-abs(q1.x) * 20.0) * smoothstep(0.72, 0.04, q1.y) * step(-0.02, q1.y);
        float tipBright = clamp(length(q) * 0.92 - max(v0, v1 * 0.80) * 0.45, 0.0, 1.0);
        return vec2(mask, tipBright);
    } else {
        vec2 q = p - vec2(0.0, -0.34);
        float r = length(q);
        vec2 qSafe = q + vec2(0.0, 0.00001);
        float a = atan(qSafe.x, qSafe.y);
        float absA = abs(a);
        float scallop = 0.018 * cos(absA * 14.0) * smoothstep(0.10, 0.88, absA);
        float outerEdge = 0.88 - 0.065 * exp(-absA * absA * 26.0) - 0.045 * absA + scallop;
        float angDist = (absA - 1.02) * max(0.24, r);
        float fanMaskD = max(max(r - outerEdge, angDist), 0.09 - r);
        float stemD = max(abs(q.x) - 0.028, max(q.y - 0.14, -q.y - 0.48));
        float d = min(fanMaskD, stemD);
        float mask = smoothstep(0.07, -0.035, d);
        float fanRib = 0.5 + 0.5 * cos(a * 16.0);
        float fanGrad = clamp(r / 0.88 - fanRib * 0.07, 0.0, 1.0);
        return vec2(mask, fanGrad);
    }
}

/**
 * 双投影落叶与春樱固有色真源：
 * - 春樱：樱粉渐柔白；
 * - 红枫：京都绯红 / 朱红 → 温润枯茶棕红；
 * - 银杏：清亮黄绿 / 柠檬金（明显区别于红枫红橘系）→ 枯橄榄黄芯 + 外扇缘自然焦褐。
 */
vec3 evalSurfaceLeafAlbedo(float kind, float tone, float shapeGrad, float wither) {
    if (kind < 0.5) {
        vec3 petalTip = mix(vec3(0.99, 0.76, 0.84), vec3(0.96, 0.66, 0.78), tone);
        vec3 petalBase = vec3(1.00, 0.94, 0.96);
        return mix(petalTip, petalBase, shapeGrad * 0.68);
    } else if (kind < 1.5) {
        float g = clamp(tone * 0.44 + shapeGrad * 0.58, 0.0, 1.0);
        vec3 freshMaple = mix(vec3(0.54, 0.08, 0.09), vec3(0.92, 0.27, 0.13), g);
        vec3 dryMaple = mix(vec3(0.30, 0.14, 0.09), vec3(0.52, 0.25, 0.13), g);
        return mix(freshMaple, dryMaple, smoothstep(0.08, 0.90, wither) * 0.86);
    } else {
        float g = clamp(tone * 0.46 + shapeGrad * 0.54, 0.0, 1.0);
        vec3 freshGinkgo = mix(vec3(0.64, 0.70, 0.16), vec3(0.95, 0.90, 0.26), g);
        vec3 dryCore = mix(vec3(0.50, 0.47, 0.20), vec3(0.68, 0.62, 0.26), g);
        vec3 dryRim = vec3(0.36, 0.22, 0.12);
        float rimFactor = smoothstep(0.54, 0.94, shapeGrad);
        vec3 dryGinkgo = mix(dryCore, dryRim, rimFactor * 0.78);
        return mix(freshGinkgo, dryGinkgo, smoothstep(0.08, 0.90, wither) * 0.88);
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

/**
 * 采样 512×256 离线天穹体积云 FBO（u_skyDomeTex），并按需实时叠加像素级尖锐星空与圆润明月圆盘：
 * - 反射射线 R 与阻尼星/月射线 100% 实时逐像素求交，保持镜面波纹折断与清透锐利度零损失；
 * - 4 层体积积云、卷云、极光、日/月华与闪电已由 SkyDomeRenderer 降频烘焙，主水面仅 1 次采样！
 */
vec3 sampleSkyDome(vec3 R, vec3 I, vec2 windGrad, vec2 dropGrad, float totalSlope, float topScreenMist, float moonShade) {
    float nightVis = u_skyParams.w;
    float fireWeight = u_cloudMood.x;
    float moonPower = 0.34 + 0.66 * u_cloudMood.w;

    float belowHorizon = smoothstep(0.05, -0.08, R.y);
    vec3 dir = normalize(vec3(R.x, max(R.y, 0.040), R.z));
    float elev = clamp(dir.y, 0.0, 1.0);

    float domeU = clamp(atan(dir.x, max(0.001, dir.z)) / PI + 0.5, 0.002, 0.998);
    float domeV = clamp(sqrt(max(0.0, (elev - 0.04) / 0.96)), 0.002, 0.998);
    vec4 skySample = texture2D(u_skyDomeTex, vec2(domeU, domeV));
    vec3 combined = skySample.rgb;
    float skyOpen = skySample.a;

    if (nightVis > 0.02) {
        // 像素级针尖星空：随水波阻尼折断，被 u_skyDomeTex.a 的实时云隙透射率精确遮挡
        vec2 starWaveGrad = windGrad * 0.22 + dropGrad * 0.34;
        vec3 Nstar = normalize(vec3(starWaveGrad.x * 0.96, 1.0, -starWaveGrad.y * 0.96));
        vec3 rawStarR = reflect(I, Nstar);
        vec3 starRay = normalize(vec3(rawStarR.x, max(rawStarR.y, 0.040), rawStarR.z));
        float starElev = clamp(starRay.y, 0.0, 1.0);
        vec2 starProj = starRay.xz / (starRay.y + 0.36);
        vec2 s1 = starLayer(starProj, 16.5, 0.918);
        vec2 s2 = starLayer(starProj + vec2(3.7, 1.9), 28.5, 0.922);
        float starOcc = skyOpen * exp(-totalSlope * 7.5);
        float starCore = (s1.x * 0.96 + s2.x * 0.62) * nightVis * starOcc * smoothstep(0.08, 0.30, starElev);
        float starBloom = (s1.y * 0.55 + s2.y * 0.25) * nightVis * starOcc * smoothstep(0.10, 0.32, starElev);
        vec3 starTint = mix(vec3(0.84, 0.92, 1.00), vec3(1.00, 0.94, 0.80), s2.x);
        combined += starTint * (starCore + starBloom * 0.16) * u_seasonFx.y * (u_dark > 0.5 ? 0.96 : 0.48);

        // 像素级清晰圆润明月圆盘：柔阻尼波面射线防细浪拉碎，穿过厚云时由 skyOpen 自然隐没
        vec2 bodyWaveGrad = windGrad * 0.28 + dropGrad * 0.52;
        vec3 Nbody = normalize(vec3(bodyWaveGrad.x * 0.96, 1.0, -bodyWaveGrad.y * 0.96));
        vec3 rawBodyR = reflect(I, Nbody);
        vec3 bodyDir = normalize(vec3(rawBodyR.x, max(rawBodyR.y, 0.040), rawBodyR.z));
        vec2 rTan = bodyDir.xy / max(0.05, bodyDir.z);
        vec2 mTan = u_moonDir.xy / max(0.05, u_moonDir.z);
        float moonDist = length(vec2(rTan.x - mTan.x, (rTan.y - mTan.y) * 1.15));
        if (moonDist < 0.38) {
            float directMoonVis = mix(1.0, 0.36, moonShade);
            float moonVis = smoothstep(0.02, 0.36, nightVis) * smoothstep(0.06, 0.17, elev) * directMoonVis * skyOpen;
            float haloEdgeFade = smoothstep(0.38, 0.10, moonDist);
            float moonDisc = smoothstep(0.033, 0.022, moonDist);
            float moonLimb = 0.88 + 0.12 * smoothstep(0.032, 0.010, moonDist);
            float innerGlow = exp(-moonDist * 17.5) * (u_dark > 0.5 ? 0.26 : 0.14);
            float outerHalo = exp(-moonDist * 6.8) * (u_dark > 0.5 ? 0.075 : 0.034) * haloEdgeFade;

            vec3 orbTint = u_dark > 0.5 ? vec3(0.99, 0.965, 0.89) : vec3(0.985, 0.99, 0.975);
            vec3 haloCol = u_dark > 0.5 ? vec3(0.76, 0.86, 0.98) : vec3(0.88, 0.93, 0.99);
            combined += haloCol * (innerGlow + outerHalo) * moonVis * moonPower;
            combined = mix(combined, orbTint, clamp(moonDisc * moonLimb * moonVis * moonPower * (u_dark > 0.5 ? 0.95 : 0.80), 0.0, 0.95));
        }
    }

    combined = mix(combined, u_deepWater, belowHorizon * 0.42);
    if (u_dark < 0.5) {
        float fogStr = clamp(u_weather.w - max(u_weather.y, u_weather.z) * 0.65, 0.0, 1.0);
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

${TREE_SWAY_GLSL}

/**
 * 树体（枝干 / 动态 FBO 叶片 / 寒冬积雪）统一大气色温与昼夜天光管线（唯一真源）：
 * 后续微调日照、云遮日、朝暮火烧云、蓝调余晖、月夜沉暗、深色模式或雨天湿润度时，
 * 仅需调整此处，枝干、挂枝叶片、飘落飞叶与积雪自动保持 100% 色温同步，永不脱节！
 */
vec3 applyTreeAtmosphere(
    vec3 dayBase,
    vec3 nightTarget,
    float tone,
    float dayVis,
    float nightVis,
    float fireWeight,
    float blueAfterglow,
    float sunShade,
    float moonShade,
    float fireStr,
    float blueStr,
    float darkDayMul,
    float rainWetMul
) {
    float sunLift = mix(0.93, 1.05, smoothstep(0.24, 0.52, u_sunDir.y)) * dayVis + (1.0 - dayVis);
    vec3 col = dayBase * sunLift;
    if (sunShade > 0.004) {
        col = mix(col, col * vec3(0.76, 0.83, 0.93), sunShade * (0.46 + 0.34 * tone));
    }
    if (fireWeight > 0.01) {
        vec3 warmCol = mix(col * vec3(0.95, 0.74, 0.67), vec3(1.00, 0.68, 0.28), 0.36 * tone);
        col = mix(col, warmCol, fireWeight * fireStr);
    }
    if (blueAfterglow > 0.01) {
        vec3 twiCol = mix(vec3(0.20, 0.24, 0.42), col * vec3(0.78, 0.80, 0.98) + vec3(0.05, 0.04, 0.11), 0.57);
        col = mix(col, twiCol, blueAfterglow * blueStr);
    }
    if (u_dark > 0.5 && dayVis > 0.01 && darkDayMul < 0.999) {
        col *= mix(darkDayMul, min(1.0, darkDayMul + 0.14), fireWeight);
    }
    if (nightVis > 0.01) {
        vec3 nCol = nightTarget;
        if (moonShade > 0.004) {
            nCol = mix(nCol, nCol * vec3(0.72, 0.80, 0.92), moonShade * 0.58);
        }
        col = mix(col, nCol, smoothstep(0.04, 0.86, nightVis));
    }
    if (u_weather.y > 0.01) {
        col *= mix(1.0, rainWetMul, u_weather.y);
    }
    return col;
}

// 统一叶片昼夜大气着色（树冠倒影、空中镜像与前景漂浮叶共享同一套色温真源）
vec3 shadeFoliageAtmosphere(
    vec3 albedo,
    bool isForeground,
    float dayVis,
    float nightVis,
    float fireWeight,
    float blueAfterglow,
    float sunShade,
    float moonShade
) {
    float lTone = smoothstep(0.12, 0.78, dot(albedo, vec3(0.299, 0.587, 0.114)));
    vec3 nightTint = isForeground
        ? (u_dark > 0.5 ? vec3(0.055, 0.100, 0.185) : vec3(0.165, 0.240, 0.375))
        : (u_dark > 0.5 ? vec3(0.032, 0.058, 0.118) : vec3(0.105, 0.162, 0.285));
    float albedoKeep = isForeground ? (u_dark > 0.5 ? 0.30 : 0.44) : (u_dark > 0.5 ? 0.16 : 0.29);
    vec3 nocturnal = mix(
        nightTint,
        albedo * albedoKeep + nightTint * (isForeground ? 0.38 : 0.47),
        (isForeground ? 0.46 : 0.42) + 0.34 * lTone
    );
    return applyTreeAtmosphere(
        albedo, nocturnal, lTone,
        dayVis, nightVis, fireWeight, blueAfterglow, sunShade, moonShade,
        isForeground ? 0.52 : 0.73,
        isForeground ? 0.40 : 0.55,
        isForeground ? 0.82 : 0.69,
        isForeground ? 0.92 : 0.88
    );
}

/**
 * 左上角四季双树悬枝倒影 + 全湖独立动态落叶合成（与水面共用统一波面法线 nTotal 物理折断）：
 * - 枝干与积雪：来自纯净静态图集 u_treeTex，运动学复用共享 evalTreeBranchSway；
 * - 全量独立叶片（挂枝 + 飘离 + 倒流归枝）：来自离屏 FBO u_leafTex，与枝干按严格等比法线偏移同步折射；
 * - 枝干 / 叶片 / 积雪全部通过上方唯一真源 applyTreeAtmosphere 统一着色，保证昼夜四季零色温漂移。
 */
vec3 compositeTreeReflection(vec3 baseWater, vec2 uv, float aspect, vec2 nTotal, float waveEnergy, float sunShade, float moonShade) {
    vec2 baseUv = vec2(uv.x * aspect / ${TREE_UV_SCALE_X.toFixed(2)}, uv.y / ${TREE_UV_SCALE_Y.toFixed(2)});
    bool inBranchBox = baseUv.x <= 1.08 && baseUv.y <= 1.08;
    bool inLeafBox = u_leafActive > 0.5
        && uv.x >= u_leafBounds.x && uv.x <= u_leafBounds.z
        && uv.y >= u_leafBounds.y && uv.y <= u_leafBounds.w;
    if (!inBranchBox && !inLeafBox) return baseWater;

    float wi = u_seasonWeights.w;
    float snowCover = max(u_treePhenology.w, u_weather.z * 0.92);
    float windStrength = clamp(u_seasonFx.z, 0.30, 3.0);

    // 1. 静态枝干与积雪采样（复用共享 evalTreeBranchSway，确保与叶片网格 100% 同频同幅摇曳）
    float woodA = 0.0;
    float barkHue = 0.5;
    float snowRaw = 0.0;
    float snowA = 0.0;
    float coarseWood = 0.0;
    vec2 branchUv = baseUv;
    if (inBranchBox) {
        coarseWood = texture2D(u_treeTex, clamp(baseUv, vec2(0.002), vec2(0.996)), 3.2).r;
        float treeGust;
        vec2 windDir;
        vec2 windPerp;
        float eddyPhase;
        vec2 branchDisp = evalTreeBranchSway(
            baseUv,
            coarseWood,
            snowCover,
            windStrength,
            u_breezeTime.w,
            u_windDir,
            u_seed,
            treeGust,
            windDir,
            windPerp,
            eddyPhase
        );

        branchUv = baseUv - branchDisp + vec2(nTotal.x * 0.25, -nTotal.y * 0.34);
        if (branchUv.x > 0.002 && branchUv.y > 0.002 && branchUv.x < 0.996 && branchUv.y < 0.996) {
            float branchEdgeFade = smoothstep(0.99, 0.82, max(branchUv.x, branchUv.y));
            vec4 trBranch = texture2D(u_treeTex, branchUv);
            woodA = trBranch.r * branchEdgeFade;
            barkHue = trBranch.r > 0.004 ? clamp(trBranch.b / trBranch.r, 0.0, 1.0) : 0.5;
            snowRaw = trBranch.g;

            // 下限严格锁在 > 0（0.015），杜绝大雪期将空水面 snowRaw=0 误判为积雪
            float snowCut = mix(0.90, 0.14, snowCover);
            float snowLo = max(0.015, snowCut - 0.14);
            snowA = smoothstep(snowLo, snowCut + 0.14, snowRaw)
                  * smoothstep(0.0, 0.18, snowCover)
                  * mix(0.72, 1.0, snowCover)
                  * branchEdgeFade;
        }
    }

    // 2. 独立动态叶片 FBO 采样（与枝干采用严格数学等价的波面法线偏移，确保挂枝叶与飞叶同源折射）
    vec4 leafSample = vec4(0.0);
    float leafA = 0.0;
    if (inLeafBox) {
        vec2 leafUv = uv + vec2(nTotal.x * (0.25 * ${TREE_UV_SCALE_X.toFixed(2)}) / aspect, -nTotal.y * (0.34 * ${TREE_UV_SCALE_Y.toFixed(2)}));
        if (leafUv.x > 0.001 && leafUv.y > 0.001 && leafUv.x < 0.999 && leafUv.y < 0.999) {
            leafSample = texture2D(u_leafTex, vec2(leafUv.x, 1.0 - leafUv.y));
            leafA = leafSample.a;
        }
    }

    if (woodA <= 0.01 && leafA <= 0.01 && snowA <= 0.01) return baseWater;

    float dayVis = u_skyParams.z;
    float nightVis = u_skyParams.w;
    float fireWeight = u_cloudMood.x;
    float blueAfterglow = u_cloudMood.y;

    // 3. 统一大气色温着色（自然写实的树种木色 + 随年份渐深苍老色阶 + 四季温润呼吸 + 克制各向同性微木纹与苍苔）：
    //    始终保留 3D 圆柱体积感，不做夸张黑条纹或与枝向冲突的斜向划痕。
    float isTree2Bark = smoothstep(0.44, 0.56, barkHue);
    vec3 barkCol = vec3(0.0);
    if (woodA > 0.01) {
        float barkTone = isTree2Bark > 0.5
            ? clamp((barkHue - 0.56) / 0.40, 0.0, 1.0)
            : clamp((barkHue - 0.04) / 0.40, 0.0, 1.0);
        float barkAge = clamp(u_treeAge, 0.0, 1.0);
        float sp = u_seasonWeights.x;
        float su = u_seasonWeights.y;
        float au = u_seasonWeights.z;

        // 细微各向同性有机木皮质感（不沿单一死角度拉扯，主干与横向分枝皆自然服帖）
        float trunkMask = smoothstep(0.18, 0.62, coarseWood);
        vec2 barkUv1 = branchUv * 12.5 + u_seed.xy * 1.7;
        vec2 barkUv2 = branchUv * 27.0 + vec2(0.37, -0.52);
        vec4 bN1 = texture2D(u_noiseTex, barkUv1);
        vec4 bN2 = texture2D(u_noiseTex, barkUv2);

        float microGrain = (bN1.r * 0.55 + bN2.g * 0.45) - 0.5;
        float texTone = clamp(barkTone + microGrain * (0.05 + 0.14 * barkAge) * (0.35 + 0.65 * trunkMask), 0.0, 1.0);
        float agedTone = mix(texTone, smoothstep(0.05, 0.94, texTone), barkAge * 0.28);

        // 克制写实的植物学三段式木色（深暗木影 / 温润中调木质 / 柔和天光木脊）：
        // - 日本红枫：2026 幼树温润嫩青褐 → 2099 古树深沉胡桃棕与暖灰褐
        // - 银杏：2026 幼树光洁浅暖驼灰 → 2099 古树深石褐与风霜银灰
        vec3 mapleCrevice = mix(vec3(0.14, 0.145, 0.11), vec3(0.095, 0.075, 0.068), barkAge);
        vec3 mapleMid     = mix(vec3(0.30, 0.285, 0.215), vec3(0.245, 0.195, 0.165), barkAge);
        vec3 mapleRidge   = mix(vec3(0.44, 0.42, 0.335), vec3(0.415, 0.375, 0.34), barkAge);

        vec3 ginkgoCrevice = mix(vec3(0.15, 0.145, 0.13), vec3(0.10, 0.095, 0.092), barkAge);
        vec3 ginkgoMid     = mix(vec3(0.315, 0.295, 0.265), vec3(0.255, 0.24, 0.22), barkAge);
        vec3 ginkgoRidge   = mix(vec3(0.46, 0.44, 0.40), vec3(0.445, 0.43, 0.405), barkAge);

        vec3 creviceCol = mix(mapleCrevice, ginkgoCrevice, isTree2Bark);
        vec3 midWoodCol = mix(mapleMid, ginkgoMid, isTree2Bark);
        vec3 ridgeCol   = mix(mapleRidge, ginkgoRidge, isTree2Bark);

        // 四季树皮温润呼吸：春微青润 / 夏沉稳深润 / 秋暖栗温厚 / 冬深胡桃暖棕微带冷霜脊
        vec3 seasonMul =
            vec3(0.97, 1.04, 0.94) * sp +
            vec3(0.94, 0.98, 0.95) * su +
            vec3(1.07, 0.97, 0.89) * au +
            vec3(0.91, 0.90, 0.93) * wi;
        creviceCol *= seasonMul;
        midWoodCol *= seasonMul;
        ridgeCol = mix(ridgeCol * seasonMul, ridgeCol * vec3(0.96, 0.98, 1.03) + vec3(0.03, 0.04, 0.06), wi * 0.34);

        vec3 barkDay = agedTone < 0.50
            ? mix(creviceCol, midWoodCol, agedTone / 0.50)
            : mix(midWoodCol, ridgeCol, (agedTone - 0.50) / 0.50);

        // 岁月淡苔、风霜银灰皮脊与古木地衣（年轻树保持干净温润木皮，2040→2099 百年古树深化风霜银脊与苍苔层次）
        float veteran = smoothstep(0.55, 0.98, barkAge);
        if (veteran > 0.01) {
            // 古树向阳皮脊泛出一层真实风霜银灰光泽
            float frostRidge = smoothstep(0.62, 0.94, agedTone) * veteran * smoothstep(0.20, 0.62, coarseWood);
            vec3 weatheredSilver = mix(vec3(0.49, 0.47, 0.44), vec3(0.54, 0.54, 0.52), isTree2Bark);
            barkDay = mix(barkDay, weatheredSilver, frostRidge * 0.36);
        }
        float patinaVis = smoothstep(0.28, 0.94, barkAge) * smoothstep(0.24, 0.64, coarseWood);
        if (patinaVis > 0.01) {
            float lichenN = bN1.a * 0.60 + bN2.b * 0.40;
            float lichenMask = smoothstep(mix(0.62, 0.52, veteran), 0.84, lichenN) * smoothstep(0.30, 0.88, agedTone) * patinaVis;
            vec3 springSummerMoss = vec3(0.28, 0.39, 0.23);
            vec3 autumnWinterLichen = vec3(0.49, 0.51, 0.47);
            vec3 patinaCol = mix(springSummerMoss, autumnWinterLichen, clamp(au * 0.55 + wi * 0.95, 0.0, 1.0));
            barkDay = mix(barkDay, patinaCol, lichenMask * mix(0.28, 0.48, veteran));
        }

        if (u_dark > 0.5) {
            barkDay *= vec3(0.54, 0.52, 0.56);
        }

        vec3 barkNight = mix(
            u_dark > 0.5 ? vec3(0.018, 0.022, 0.042) : vec3(0.065, 0.085, 0.145),
            u_dark > 0.5 ? vec3(0.055, 0.065, 0.105) : vec3(0.165, 0.195, 0.280),
            agedTone
        );
        barkCol = applyTreeAtmosphere(
            clamp(barkDay, 0.0, 1.0), barkNight, agedTone,
            dayVis, nightVis, fireWeight, blueAfterglow, sunShade, moonShade,
            0.58, 0.44, 1.0, 0.80
        );
    }

    vec3 leafCol = vec3(0.0);
    if (leafA > 0.01) {
        vec3 leafAlbedo = clamp(leafSample.rgb / max(leafA, 0.004), 0.0, 1.0);
        leafCol = shadeFoliageAtmosphere(leafAlbedo, false, dayVis, nightVis, fireWeight, blueAfterglow, sunShade, moonShade);
    }

    vec3 snowCol = vec3(0.96, 0.98, 1.00);
    if (snowA > 0.01) {
        float snowSkySide = texture2D(u_treeTex, clamp(branchUv + vec2(0.0038, 0.0038), vec2(0.002), vec2(0.996))).g;
        float snowShade = clamp(0.46 + (snowRaw - snowSkySide) * 1.55, 0.0, 1.0);
        vec3 snowLitDay = u_dark > 0.5 ? vec3(0.78, 0.86, 0.96) : vec3(0.995, 0.998, 1.00);
        vec3 snowShadDay = u_dark > 0.5 ? vec3(0.36, 0.48, 0.66) : vec3(0.70, 0.81, 0.94);
        vec3 snowDay = mix(snowShadDay, snowLitDay, snowShade);
        vec3 snowNight = mix(
            u_dark > 0.5 ? vec3(0.11, 0.18, 0.30) : vec3(0.28, 0.38, 0.54),
            u_dark > 0.5 ? vec3(0.36, 0.48, 0.64) : vec3(0.56, 0.65, 0.78),
            snowShade
        );
        snowCol = applyTreeAtmosphere(
            snowDay, snowNight, snowShade,
            dayVis, nightVis, fireWeight, blueAfterglow, sunShade, moonShade,
            0.66, 0.52, 1.0, 0.94
        );
    }

    // 4. 枝干 → 动态叶片 → 寒冬积雪三层合成
    float coverA = woodA;
    vec3 treeCol = barkCol;
    if (leafA > 0.01) {
        float leafMix = leafA / max(0.001, leafA + coverA * 0.50);
        treeCol = mix(treeCol, leafCol, leafMix);
        coverA = clamp(coverA + leafA * (1.0 - coverA * 0.25), 0.0, 1.0);
    }
    if (snowA > 0.01) {
        float snowOnWood = smoothstep(0.14, 0.64, snowA);
        float snowMix = mix(1.0, snowOnWood, coverA);
        treeCol = mix(treeCol, snowCol, snowMix);
        coverA = max(coverA, snowA * 0.96);
    }

    if (coverA <= 0.005) return baseWater;

    // 夜晚树影与飞叶同步沉敛压暗，避免夜湖中发亮抢镜
    float treeNightLayer = smoothstep(0.05, 0.85, nightVis);
    if (treeNightLayer > 0.005) {
        vec3 nightTreeSink = mix(baseWater * 0.72, u_deepWater, 0.55);
        treeCol = mix(treeCol * (u_dark > 0.5 ? 0.72 : 0.74), nightTreeSink, treeNightLayer * (u_dark > 0.5 ? 0.28 : 0.24));
    }

    float fogDepthMix = woodA > 0.01 ? isTree2Bark : 0.5;
    float tipReach = clamp(length(baseUv), 0.0, 1.35);
    float treeFogStr = clamp(u_weather.w - max(u_weather.y, u_weather.z) * 0.65, 0.0, 1.0);
    float reflOpacity = mix(0.84, 0.66, clamp(waveEnergy * 0.9, 0.0, 1.0)) * (u_dark > 0.5 ? 0.90 : 0.85) * (1.0 - treeFogStr * mix(0.16, 0.22, fogDepthMix));
    float depthWaterMix = mix(0.12, 0.20, clamp(uv.y * 1.15, 0.0, 1.0));
    vec3 reflectedTree = mix(treeCol, mix(baseWater, u_deepWater, 0.34), mix(depthWaterMix, 0.08, snowCover));
    if (treeFogStr > 0.01) {
        float upperAirHaze = clamp((mix(0.22, 0.30, fogDepthMix) + tipReach * 0.22) * treeFogStr, 0.0, 0.58);
        reflectedTree = mix(reflectedTree, mix(u_horizon, baseWater, 0.35), upperAirHaze);
    }
    return mix(baseWater, reflectedTree, coverA * reflOpacity);
}

/**
 * 双投影空中落叶/画外春樱的「水中真实镜像倒影层」：
 * - 紧随树影之后渲染于镜湖反射平面，采用与树影完全一致的波面法线折射偏移 nTotal；
 * - 当实体位于画框顶缘之外（airV < 0）时，水影依然清晰可见并随下落升起，直至 Y = 0 与空中实体精确汇合。
 */
vec3 compositeSurfaceLeafReflections(
    vec3 baseWater,
    vec2 uv,
    float aspect,
    vec2 nTotal,
    float waveEnergy,
    float sunShade,
    float moonShade
) {
    if (u_surfLeafActive < 0.5) return baseWater;
    if (uv.x < u_surfReflBounds.x || uv.x > u_surfReflBounds.z || uv.y < u_surfReflBounds.y || uv.y > u_surfReflBounds.w) return baseWater;

    vec2 refrUv = uv + vec2(nTotal.x * (0.25 * ${TREE_UV_SCALE_X.toFixed(2)}) / aspect, -nTotal.y * (0.34 * ${TREE_UV_SCALE_Y.toFixed(2)}));
    float dayVis = u_skyParams.z;
    float nightVis = u_skyParams.w;
    float fireWeight = u_cloudMood.x;
    float blueAfterglow = u_cloudMood.y;
    float treeNightLayer = smoothstep(0.05, 0.85, nightVis);
    float treeFogStr = clamp(u_weather.w - max(u_weather.y, u_weather.z) * 0.65, 0.0, 1.0);
    float reflOpacity = mix(0.76, 0.54, clamp(waveEnergy * 0.9, 0.0, 1.0)) * (u_dark > 0.5 ? 0.86 : 0.80) * (1.0 - treeFogStr * 0.20);

    vec3 outCol = baseWater;
    for (int i = 0; i < 12; i++) {
        vec4 lb = u_sLeafB[i];
        float alpha = lb.w;
        if (alpha < 0.0) break;
        if (alpha <= 0.005) continue;
        vec4 la = u_sLeafA[i];
        float wy = la.z;
        if (wy <= 0.001) continue;

        vec4 lc = u_sLeafC[i];
        vec4 ld = u_sLeafD[i];
        vec2 reflPos = vec2(la.x, lc.w);
        if (reflPos.y < -0.06 || reflPos.y > 1.08) continue;

        float kind = floor(lb.y);
        float reflSize = (kind < 0.5 ? 0.0125 : 0.0205) * ld.x;
        float reachX = (reflSize * 1.55) / max(0.5, aspect);
        float reachY = reflSize * 1.55;
        if (abs(refrUv.x - reflPos.x) > reachX || abs(refrUv.y - reflPos.y) > reachY) continue;

        float ang = la.w;
        float ca = cos(-ang);
        float sa = sin(-ang);
        vec2 dScr = vec2((refrUv.x - reflPos.x) * aspect, -(refrUv.y - reflPos.y));
        vec2 p = vec2(dScr.x * ca - dScr.y * sa, dScr.x * sa + dScr.y * ca) / max(0.001, reflSize);
        float tumbleSquash = 0.56 + 0.44 * abs(lb.z);
        p.y /= tumbleSquash;
        if (abs(p.x) > 1.25 || abs(p.y) > 1.25) continue;

        vec2 shape = evalLeafShapeSDF(p, kind);
        float mask = shape.x * alpha;
        if (mask <= 0.005) continue;

        float tone = fract(lb.y) / 0.90;
        vec3 albedo = evalSurfaceLeafAlbedo(kind, tone, shape.y, ld.y);
        vec3 leafCol = shadeFoliageAtmosphere(albedo, false, dayVis, nightVis, fireWeight, blueAfterglow, sunShade, moonShade);
        if (treeNightLayer > 0.005) {
            vec3 nightSink = mix(baseWater * 0.72, u_deepWater, 0.55);
            leafCol = mix(leafCol * 0.74, nightSink, treeNightLayer * 0.26);
        }
        float depthMix = mix(0.14, 0.24, clamp(uv.y * 1.15, 0.0, 1.0));
        vec3 reflectedLeaf = mix(leafCol, mix(baseWater, u_deepWater, 0.34), depthMix);
        if (treeFogStr > 0.01) {
            reflectedLeaf = mix(reflectedLeaf, mix(u_horizon, baseWater, 0.35), clamp(0.28 * treeFogStr, 0.0, 0.48));
        }
        float heightFade = smoothstep(1.65, 0.08, wy) * 0.45 + 0.55;
        outCol = mix(outCol, reflectedLeaf, mask * reflOpacity * heightFade);
    }

    return outCol;
}

/**
 * 柔和低眩光 3D 物理浮冰合成（水下青冰裙边阴影 / 垂直干舷冰壁 / 粒雪微起伏顶面 / 弯月面波光 + 缓慢融化）
 */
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

/**
 * 双投影前景实体层（解析 SDF 锐利叶片 + 3D 刚体波面倾摆 + 叶面自然拱度 + 湿润天光扫光 + 统一大气色温）：
 * - 仍在画框顶缘之上的叶片（airV < -0.06）严格跳过，绝不画内凭空闪现；
 * - 触水后平滑转入刚体 3D 波面倾摆、微弱水底接触影与湿润水膜光泽。
 */
vec3 compositeFloatingLeaves(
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
    if (u_surfLeafActive < 0.5) return col;
    if (uv.x < u_surfFgBounds.x || uv.x > u_surfFgBounds.z || uv.y < u_surfFgBounds.y || uv.y > u_surfFgBounds.w) return col;

    float bodyShade = max(sunShade, moonShade);
    float blueAfterglow = u_cloudMood.y;
    float squash = mix(0.54, 0.78, smoothstep(0.05, 0.95, uv.y));
    float sinT = squash;
    float cosT = sqrt(max(0.06, 1.0 - sinT * sinT));

    for (int i = 0; i < 12; i++) {
        vec4 lb = u_sLeafB[i];
        float alpha = lb.w;
        if (alpha < 0.0) break;
        if (alpha <= 0.005) continue;

        vec4 la = u_sLeafA[i];
        float wy = la.z;
        if (wy > 0.001 && la.y < -0.06) continue;

        vec4 lc = u_sLeafC[i];
        vec4 ld = u_sLeafD[i];
        vec2 lPos = la.xy;
        float ang = la.w;
        float kind = floor(lb.y);
        float tone = fract(lb.y) / 0.90;
        float tumbleVal = lb.z;
        float tiltX = lc.x;
        float tiltZ = lc.y;
        float heave = lc.z;
        float wither = ld.y;

        float baseSize = (kind < 0.5 ? 0.0125 : 0.0205) * lb.x;
        float reachX = (baseSize * 2.4) / max(0.5, aspect);
        float reachY = baseSize * 2.4 + 0.016;
        if (abs(uv.x - lPos.x) > reachX || abs(uv.y - lPos.y) > reachY) continue;

        float airBlend = smoothstep(0.0, 0.16, wy);
        float waterWeight = 1.0 - airBlend;
        float effTiltX = tiltX * waterWeight;
        float effTiltZ = tiltZ * waterWeight;
        vec2 bodyPos = vec2(lPos.x, lPos.y - heave * 0.0055 * waterWeight);

        // 贴水接触暗影（空中阶段已由真实水面倒影表现，随离水平滑淡出避免重影）
        if (waterWeight > 0.02) {
            vec2 flatShadowOff = vec2((0.0022 - effTiltX * 0.0075) / max(0.5, aspect), 0.0038 + max(0.0, heave) * 0.0030 - effTiltZ * 0.0065)
                + vec2(nTotal.x * 0.006, -nTotal.y * 0.009);
            vec2 shadowPos = bodyPos + flatShadowOff;
            vec2 sdRaw = vec2((uv.x - shadowPos.x) * aspect, (uv.y - shadowPos.y) / squash);
            float shDist = length(sdRaw) / max(0.001, baseSize * 0.88);
            if (shDist < 1.55) {
                float shMask = smoothstep(1.25, 0.15, shDist);
                float shStrength = 0.24 * waterWeight * alpha * (u_dark > 0.5 ? 0.85 : 1.0);
                col = mix(col, u_deepWater * 0.68, shMask * shStrength);
            }
        }

        // 贴水 3D 刚体波面逆投影 ↔ 空中自由滑翔平面
        vec2 dScr = vec2((uv.x - bodyPos.x) * aspect, uv.y - bodyPos.y);
        float denomY = max(0.20, mix(sinT - effTiltZ * cosT, 1.0, airBlend));
        float uPlane = dScr.x * sqrt(1.0 + effTiltX * effTiltX * 1.25);
        float vPlane = ((dScr.y - dScr.x * effTiltX * cosT * 1.15) / denomY) * sqrt(1.0 + effTiltZ * effTiltZ * 1.15);

        float curSize = baseSize * (1.0 + heave * 0.06 * waterWeight);
        float ca = cos(-ang);
        float sa = sin(-ang);
        vec2 p = vec2(uPlane * ca - vPlane * sa, uPlane * sa + vPlane * ca) / max(0.001, curSize);
        if (airBlend > 0.001) {
            float tumbleSquash = mix(1.0, 0.56 + 0.44 * abs(tumbleVal), airBlend);
            p.y /= tumbleSquash;
        }
        if (abs(p.x) > 1.25 || abs(p.y) > 1.25) continue;

        vec2 shape = evalLeafShapeSDF(p, kind);
        float mask = shape.x * alpha;
        if (mask <= 0.005) continue;

        vec3 leafCol = evalSurfaceLeafAlbedo(kind, tone, shape.y, wither);

        // 叶面自然 3D 弧面拱度 + 随波倾斜法线受光
        vec2 camberLocal = vec2(p.x * 0.30, -p.y * 0.24);
        vec2 camberWorld = vec2(camberLocal.x * ca + camberLocal.y * sa, -camberLocal.x * sa + camberLocal.y * ca);
        vec3 leafN = normalize(vec3(effTiltX * 1.80 + camberWorld.x, 1.0, effTiltZ * 1.80 - camberWorld.y));
        float nDotL = clamp(dot(leafN, u_domLightDir), 0.0, 1.0);
        float slopeLight = mix(0.72, 1.22, smoothstep(0.06, 0.88, nDotL));
        leafCol *= mix(1.0, slopeLight, 0.88);
        leafCol *= (1.0 + clamp(heave * 0.10 * waterWeight, -0.08, 0.10));

        // 与枝干/树冠叶片完全同源的唯一大气色温真源
        leafCol = shadeFoliageAtmosphere(clamp(leafCol, 0.0, 1.0), true, dayVis, nightVis, fireWeight, blueAfterglow, sunShade, moonShade);

        // 贴水湿润水膜光泽与天光掠射边缘高光
        if (waterWeight > 0.05) {
            vec3 Hleaf = normalize(u_domLightDir + V);
            float wetSpec = pow(max(dot(leafN, Hleaf), 0.0), 14.0) * (1.0 - bodyShade * 0.50) * (0.24 + 0.42 * dayVis);
            float rimFresnel = pow(1.0 - clamp(dot(leafN, V), 0.0, 1.0), 2.5) * 0.24;
            vec3 sheenCol = mix(mix(u_midSky, u_horizon, 0.55), u_sunTint, 0.48 * dayVis);
            leafCol += sheenCol * (wetSpec * 0.72 + rimFresnel * 0.48) * waterWeight * (u_dark > 0.5 ? 0.76 : 0.88);
        }

        col = mix(col, clamp(leafCol, 0.0, 1.0), mask * mix(0.93, 0.96, airBlend));
    }

    return col;
}

/**
 * 隐藏彩蛋共振水波（图案即水波浮雕 + 六芒星形宏大扩浪，直接汇入统一水面法线 nTotal）：
 * 1. 图案 1:1 水面浮雕：直接用与法阵完全同源的外环、内环及双旋转正三角形解析距离场雕刻 3D 液态水脊，
 *    让天空/云影/树影顺着金环与六芒星弦线真实折射；
 * 2. 宏大六瓣星形涌浪：长波长（k=46）宽峰主涌浪 + 次级尾波自六芒星 6 个顶点强劲推向全湖，
 *    随传播距离由张力平滑弛豫为宽阔圆涌，配合抬高的菲涅尔波谷/波脊动态范围呈现强烈 3D 浪涌感。
 */
void evalGrimoireWave(vec2 uv, float aspect, out vec2 grimGrad, out float grimHeight, out float grimEnergy) {
    grimGrad = vec2(0.0);
    grimHeight = 0.0;
    grimEnergy = 0.0;
    float age = u_grimoire.z;
    if (age < 0.0 || age > 3.8) return;

    float cx = u_grimoire.x;
    float cy = u_grimoire.y;
    float depthScale = mix(0.58, 1.18, clamp(cy, 0.0, 1.0));
    float squash = mix(0.38, 0.65, clamp(cy, 0.0, 1.0));
    vec2 raw = vec2((uv.x - cx) * aspect, -(uv.y - cy) / squash) / depthScale;
    float r = length(raw);
    float maxReach = 0.34 + age * 0.32;
    if (r < 0.0012 || r > maxReach) return;

    vec2 dir = raw / r;
    vec2 tang = vec2(-dir.y, dir.x);
    float rawAng = atan(raw.y, raw.x + 0.00001);
    float ang = rawAng + u_grimoire.w;
    float angCw = ang - age * 0.24;

    float expand = 1.0 - exp(-age * 2.85);
    float outerR = mix(0.036, 0.182, expand);
    float innerR = outerR * 0.785;

    // 统一在 raw 空间累加高度场梯度 gRaw = (dh/draw.x, dh/draw.y)，末尾一次性映射到湖面法线坐标 (-gRaw.x, +gRaw.y)
    vec2 gRaw = vec2(0.0);
    float hSum = 0.0;

    // 0. 起手深凹水坑 → 弹起水柱回震（0 ~ 0.85s）
    if (age < 0.88 && r < 0.20) {
        float impLife = smoothstep(0.0, 0.03, age) * exp(-age * 3.8);
        float wImp = 0.028 + age * 0.042;
        float eImp = exp(-(r * r) / (2.0 * wImp * wImp));
        float phImp = 72.0 * (r - age * 0.19);
        float sImp = sin(phImp);
        float cImp = cos(phImp);
        float ampImp = 0.36 * impLife;
        float slopeImp = eImp * (cImp - (r / (72.0 * wImp * wImp)) * sImp) * ampImp;
        gRaw += dir * slopeImp;
        hSum += eImp * sImp * 0.26 * impLife;
    }

    // 1. 图案 1:1 液态水脊浮雕（与淡金双环、内接旋转六芒星完全对齐，0 ~ 2.65s）
    if (age < 2.75 && r < outerR * 1.42) {
        float reliefLife = smoothstep(0.0, 0.12, age) * exp(-age * 0.52) * smoothstep(2.75, 1.55, age);

        // 1a. 外环玻璃水棱（正高度脊，外侧陡降、内侧托起金环，形成清晰环形水壁折光）
        float dOut = r - outerR;
        float wOut = 0.0085 + age * 0.0032;
        float hOutR = exp(-(dOut * dOut) / (2.0 * wOut * wOut));
        float gOutR = -(dOut / (wOut * wOut)) * hOutR * 0.0029 * reliefLife;
        gRaw += dir * gOutR;
        hSum += hOutR * 0.24 * reliefLife;

        // 1b. 内环柔润水棱
        float dIn = r - innerR;
        float wIn = 0.0068 + age * 0.0024;
        float hInR = exp(-(dIn * dIn) / (2.0 * wIn * wIn));
        float gInR = -(dIn / (wIn * wIn)) * hInR * 0.0015 * reliefLife;
        gRaw += dir * gInR;
        hSum += hInR * 0.13 * reliefLife;

        // 1c. 双旋转正三角形（六芒星）水刻浮雕：闭式精确边法向，令天空倒影沿 6 条星弦产生清澈液态折光！
        if (r < innerR * 1.08) {
            float triR = innerR * 0.50;
            float wTri = 0.0052 + age * 0.0014;
            float triMask = smoothstep(innerR * 1.06, innerR * 0.90, r);
            float triGain = 0.00105 * reliefLife * triMask;

            float a1 = mod(angCw + PI / 3.0, 2.0 * PI / 3.0) - PI / 3.0;
            float d1 = r * cos(a1) - triR;
            float h1 = exp(-(d1 * d1) / (2.0 * wTri * wTri));
            float nAng1 = rawAng - a1;
            gRaw += vec2(cos(nAng1), sin(nAng1)) * (-(d1 / (wTri * wTri)) * h1 * triGain);

            float angCcw = -ang - age * 0.20;
            float a2 = mod(angCcw + PI / 3.0, 2.0 * PI / 3.0) - PI / 3.0;
            float d2 = r * cos(a2) - triR;
            float h2 = exp(-(d2 * d2) / (2.0 * wTri * wTri));
            float nAng2 = rawAng + a2;
            gRaw += vec2(cos(nAng2), sin(nAng2)) * (-(d2 / (wTri * wTri)) * h2 * triGain);

            hSum += (h1 + h2) * 0.10 * reliefLife * triMask;
        }
    }

    // 2. 宏大六瓣星形主涌浪 + 跟随次浪（长波长宽波肩，贴合六芒星 6 顶点迸发并推向全湖！）
    float starAmp = 0.017 * exp(-age * 0.65);
    float starCos = cos(6.0 * angCw);
    float starSin = sin(6.0 * angCw);
    // 精确含切向梯度的星形等效半径：6 条星瓣侧面皆有真实三维迎光/背光斜面
    float rStar = r - starAmp * starCos;
    vec2 rStarGrad = dir + tang * ((6.0 * starAmp / max(r, 0.035)) * starSin);
    float hexBoost = 1.0 + 0.26 * starCos * exp(-age * 0.55);

    // 2a. 宽幅强力主涌浪（前峰高耸亮脊 + 后方深沉暗谷，横扫全湖，约普通点击波 3.4× 体感冲击）
    float rBore = 0.044 + age * 0.255;
    float drB = rStar - rBore;
    float sigB = 0.032 + age * 0.022;
    float envB = exp(-(drB * drB) / (2.0 * sigB * sigB)) * smoothstep(0.0, 0.026 + age * 0.040, r);
    float lifeB = smoothstep(0.0, 0.045, age) * exp(-age * 0.62) * smoothstep(3.8, 2.15, age) / sqrt(1.0 + r * 3.0);
    float kB = 48.0;
    float phB = kB * drB - 0.55;
    float sB = sin(phB);
    float cB = cos(phB);
    float slopeB = envB * (cB - (drB / (kB * sigB * sigB)) * sB) * (0.42 * lifeB * hexBoost);
    gRaw += rStarGrad * slopeB;
    hSum += envB * sB * 0.36 * lifeB * hexBoost;

    // 2b. 紧随主浪的第二道细腻色散尾波（层次饱满、不显单薄）
    float rTrail = max(0.015, 0.024 + age * 0.192);
    float drT = rStar - rTrail;
    float sigT = 0.024 + age * 0.017;
    float envT = exp(-(drT * drT) / (2.0 * sigT * sigT)) * smoothstep(0.0, 0.022 + age * 0.035, r);
    float lifeT = smoothstep(0.06, 0.18, age) * exp(-age * 0.78) * smoothstep(3.5, 1.90, age) / sqrt(1.0 + r * 3.8);
    float kT = 68.0;
    float phT = kT * drT;
    float sT = sin(phT);
    float cT = cos(phT);
    float slopeT = envT * (cT - (drT / (kT * sigT * sigT)) * sT) * (0.24 * lifeT);
    gRaw += rStarGrad * slopeT;
    hSum += envT * sT * 0.19 * lifeT;

    // 3. 飞溅水珠落水后的真实二次微涟漪（主水滴与细碎水珠落地瞬间在各自落点激起轻盈微澜）
    if (age >= 0.36 && age < 1.85) {
        float gAccW = 0.62;
        for (int k = 0; k < 10; k++) {
            float fk = float(k);
            vec2 rnd = hash22(vec2(fk * 3.17 + u_grimoire.w * 11.3, fk * 5.71 + cx * 19.0));
            float t0 = k == 0 ? 0.015 : rnd.x * 0.075;
            float vUp = (k == 0 ? 0.255 : (0.145 + rnd.y * 0.135)) * depthScale;
            float tFlight = (2.0 * vUp) / gAccW;
            float tLand = age - (t0 + tFlight);
            if (tLand <= 0.002 || tLand > 0.80) continue;

            float phi = k == 0 ? u_grimoire.w : ((fk - 1.0) / 9.0) * 2.0 * PI + u_grimoire.w + (rnd.y - 0.5) * 0.42;
            float speedR = k == 0 ? 0.006 * depthScale : (0.095 + rnd.x * 0.125) * depthScale;
            float radLand = (k == 0 ? 0.0 : 0.020 * depthScale) + speedR * tFlight;
            vec2 landRaw = vec2(cos(phi), sin(phi)) * (radLand / max(0.2, depthScale));
            vec2 dL = raw - landRaw;
            float rL = length(dL);
            if (rL < 0.001 || rL > 0.12) continue;

            float r0L = 0.006 + tLand * 0.108;
            float drL = rL - r0L;
            float sigL = 0.008 + tLand * 0.010;
            if (abs(drL) > sigL * 3.0) continue;
            float envL = exp(-(drL * drL) / (2.0 * sigL * sigL)) * smoothstep(0.001, 0.008, rL);
            float lifeL = smoothstep(0.0, 0.025, tLand) * exp(-tLand * 3.5) * smoothstep(0.80, 0.36, tLand);
            float phL = 142.0 * (rL - tLand * 0.125);
            float slL = envL * cos(phL) * (k == 0 ? 0.11 : 0.062) * lifeL;
            gRaw += (dL / rL) * slL;
            hSum += envL * sin(phL) * 0.036 * lifeL;
        }
    }

    // 柔和饱和限幅，保持极强 3D 浪涌张力同时绝不翻转破面（纯 ESSL 1.00 代数软限幅）
    float gLen = length(gRaw);
    if (gLen > 0.56) {
        float excess = (gLen - 0.56) * 2.5;
        gRaw *= (0.56 + 0.16 * (excess / (1.0 + excess))) / gLen;
    }

    grimGrad = vec2(-gRaw.x, gRaw.y);
    grimHeight = hSum;
    grimEnergy = clamp(gLen * 2.6, 0.0, 1.0);
}

/**
 * 隐藏彩蛋（连点水面 5 次触发）：「十万三千册」淡金魔道书目录双环 + 掠水星芒光斩 + 抛物线水花飞溅
 * - 仅受环境水波柔和扰动（不被自身强涌浪撕裂），确保双金环与旋转六芒星 1:1 严密锁在上方水脊浮雕之上；
 * - 起手 0.0~0.62s 沿法阵外缘疾掠对称月牙光斩与 4 芒星刃，同时自水冠迸射 14 颗真实 3D 抛物线晶莹水珠。
 */
vec3 applyGrimoireRipple(vec3 col, vec2 uv, float aspect, vec2 patternWarpGrad, float grimEnergy, float dayVis, float nightVis) {
    float age = u_grimoire.z;
    if (age < 0.0 || age > 3.2) return col;

    float cx = u_grimoire.x;
    float cy = u_grimoire.y;
    float depthScale = mix(0.58, 1.18, clamp(cy, 0.0, 1.0));
    float squash = mix(0.38, 0.65, clamp(cy, 0.0, 1.0));
    vec2 rawBase = vec2((uv.x - cx) * aspect, -(uv.y - cy) / squash) / depthScale;
    // 仅受环境波轻柔牵动（外加极微弱自波律动），避免被自身强浪撕裂，1:1 紧锁于水脊浮雕
    vec2 raw = rawBase + vec2(patternWarpGrad.x * 0.12, -patternWarpGrad.y * 0.16);

    float tNorm = age / 2.65;
    float expand = 1.0 - exp(-age * 2.85);
    float outerR = mix(0.036, 0.182, expand);
    float r = length(raw);
    float rBase = length(rawBase);

    vec3 outCol = col;
    float aa = 0.0020 / depthScale;
    float ang = atan(raw.y, raw.x + 0.00001) + u_grimoire.w;
    float angCw = ang - age * 0.24;

    // 昼夜自适应淡金星辉（法阵与掠水光斩专用，绝不与假白色泡沫混淆）
    vec3 goldDeep = u_dark > 0.5 ? vec3(0.95, 0.82, 0.48) : vec3(0.86, 0.66, 0.26);
    vec3 goldBright = u_dark > 0.5 ? vec3(0.98, 0.91, 0.68) : vec3(0.96, 0.86, 0.54);
    vec3 domeMid = texture2D(u_skyDomeTex, vec2(0.5, 0.62)).rgb;

    // === A. 湖面法阵 + 起手淡金月牙光斩（Light-Slash，移除虚假白色海浪泡沫圈，保持静水镜湖清澈感）===
    if (age < 2.70 && r < outerR * 1.48) {
        float innerR = outerR * 0.785;
        float midR = outerR * 0.892;
        float coreR = outerR * 0.34;

        // 1. 外主环 + 细伴环 + 内核心微环
        float ringOut = smoothstep(aa * 1.70, aa * 0.24, abs(r - outerR));
        float ringIn = smoothstep(aa * 1.42, aa * 0.22, abs(r - innerR)) * 0.88;
        float ringCore = smoothstep(aa * 1.25, aa * 0.20, abs(r - coreR)) * 0.54;

        // 2. 外环 24 等分精密索引刻度（顺时针极缓旋转）
        float tickPhase = abs(fract((angCw / (2.0 * PI)) * 24.0 + 0.5) - 0.5) * (2.0 * PI / 24.0) * r;
        float tickRadMask = smoothstep(aa, 0.0, abs(r - mix(innerR, outerR, 0.84)) - outerR * 0.048);
        float ticks = smoothstep(aa * 1.15, aa * 0.18, tickPhase) * tickRadMask * 0.78;

        // 3. 双环间 12 枚目录微符文点阵（带温和呼吸光波）
        float angRune = ang + age * 0.16;
        float runeSector = (angRune / (2.0 * PI)) * 12.0;
        float runeArc = abs(fract(runeSector + 0.5) - 0.5) * (2.0 * PI / 12.0) * midR;
        float runeDist = length(vec2(r - midR, runeArc));
        float runePulse = 0.55 + 0.45 * sin(floor(runeSector) * 1.7 + age * 4.2);
        float runes = smoothstep(aa * 2.15, aa * 0.42, runeDist) * runePulse * 0.90;

        // 4. 内接旋转六芒几何细弦（与上方水脊浮雕严格同角度、同尺寸）
        float hexLine = 0.0;
        if (r < innerR + aa * 2.0) {
            float triR = innerR * 0.50;
            float a1 = mod(angCw + PI / 3.0, 2.0 * PI / 3.0) - PI / 3.0;
            float dTri1 = abs(r * cos(a1) - triR);
            float a2 = mod(-ang - age * 0.20 + PI / 3.0, 2.0 * PI / 3.0) - PI / 3.0;
            float dTri2 = abs(r * cos(a2) - triR);
            float triMask = smoothstep(innerR + aa, innerR - aa, r);
            hexLine = max(
                smoothstep(aa * 1.38, aa * 0.22, dTri1),
                smoothstep(aa * 1.38, aa * 0.22, dTri2)
            ) * triMask * 0.66;
        }

        // 5. 对称月牙掠水光斩（Light-Slash，0.0 ~ 0.62s 沿外环高速疾掠，纯正淡金星辉不发死白）
        float slashCore = 0.0;
        float slashGlow = 0.0;
        if (age < 0.64) {
            float sT = age / 0.62;
            float sEnv = smoothstep(0.0, 0.06, sT) * smoothstep(1.0, 0.26, sT);
            float slashR = outerR * (1.02 + sT * 0.16);
            float headAng = u_grimoire.w + 0.65 + sT * 2.85;
            float dA1 = mod(headAng - ang + 2.0 * PI, 2.0 * PI);
            float dA2 = mod(headAng + PI - ang + 2.0 * PI, 2.0 * PI);
            float dArc = min(dA1, dA2);
            float arcLen = mix(1.10, 2.20, sT);
            if (dArc < arcLen) {
                float tail = 1.0 - dArc / arcLen;
                float crescentProfile = sin(pow(max(tail, 0.0001), 0.60) * PI);
                float halfW = (0.0022 + 0.0076 * crescentProfile) * (1.0 - sT * 0.32);
                float dRad = abs(r - slashR - (1.0 - tail) * 0.010);
                slashCore = smoothstep(halfW + aa, halfW * 0.14, dRad) * pow(max(tail, 0.0001), 0.42) * sEnv;
                slashGlow = exp(-dRad / max(0.0035, halfW * 2.6)) * crescentProfile * sEnv * 0.52;
            }
        }

        // 6. 起手瞬闪 4 芒星刃（0.0 ~ 0.36s）
        float starFlash = 0.0;
        if (age < 0.38) {
            float fEnv = smoothstep(0.0, 0.03, age) * exp(-age * 7.8);
            float c4 = cos(u_grimoire.w * 0.5);
            float s4 = sin(u_grimoire.w * 0.5);
            vec2 sp = vec2(raw.x * c4 - raw.y * s4, raw.x * s4 + raw.y * c4);
            float beamH = exp(-abs(sp.y) / 0.0026) * exp(-abs(sp.x) / (0.068 + age * 0.14));
            float beamV = exp(-abs(sp.x) / 0.0026) * exp(-abs(sp.y) / (0.068 + age * 0.14));
            float corePt = exp(-r / 0.018);
            starFlash = clamp((beamH + beamV) * 0.66 + corePt * 0.80, 0.0, 1.0) * fEnv;
        }

        // 生命周期包络：优雅浮现 → 舒展停留 → 从内向外柔光消融进水
        float fadeIn = smoothstep(0.0, 0.18, age);
        float dissolveWave = smoothstep(tNorm * 1.18 - 0.34, tNorm * 1.18 + 0.18, r / max(outerR, 0.001));
        float fadeOut = smoothstep(2.65, 1.55, age) * mix(1.0, dissolveWave, smoothstep(0.45, 0.95, tNorm));
        float env = fadeIn * fadeOut;

        float glyph = clamp(max(max(ringOut, ringIn), max(max(ringCore, ticks), max(runes, hexLine))), 0.0, 1.0);
        float halo = exp(-abs(r - outerR) / max(0.004, outerR * 0.095)) * 0.20 * env;
        float alpha = clamp(glyph * env * (u_dark > 0.5 ? 0.70 : 0.60) + halo * (u_dark > 0.5 ? 0.55 : 0.38), 0.0, 0.78);

        vec3 goldCol = mix(goldDeep, goldBright, clamp(ringOut + runes, 0.0, 1.0));
        goldCol = mix(goldCol, vec3(0.96, 0.92, 0.76), nightVis * 0.25);

        if (alpha > 0.002) {
            outCol = mix(outCol, goldCol, alpha * (u_dark > 0.5 ? 0.76 : 0.84));
            outCol += goldCol * (glyph * env * (u_dark > 0.5 ? 0.30 : 0.16) + halo * (u_dark > 0.5 ? 0.24 : 0.11));
        }

        if (slashCore > 0.002 || slashGlow > 0.002) {
            vec3 slashCol = mix(goldBright, domeMid * 1.15 + vec3(0.14, 0.12, 0.06), 0.22);
            outCol = mix(outCol, slashCol, clamp(slashCore * (u_dark > 0.5 ? 0.76 : 0.66), 0.0, 0.80));
            outCol += goldBright * (slashCore * (u_dark > 0.5 ? 0.26 : 0.14) + slashGlow * (u_dark > 0.5 ? 0.22 : 0.10));
        }
        if (starFlash > 0.002) {
            outCol += goldBright * starFlash * (u_dark > 0.5 ? 0.42 : 0.24);
        }
    }

    // === B. 自然有机水滴群 + 细碎微珠（24 颗幂律分级：1 颗中心细柱珠 + 7 颗有机泪滴 + 16 颗细碎飞沫微珠）：
    //     彻底告别“大号正圆玻璃弹珠”感：
    //     - 速度方向前圆后尖的真实泪滴轮廓 + 表面张力高频微颤形变；
    //     - 保留已验收通过的凸透镜上暗下亮折射配色，同时收柔外描边黑圈，搭配大量细碎微珠营造轻盈真实水花！===
    if (age >= 0.012 && age < 1.12 && rBase < 0.48) {
        vec2 scrD = vec2((uv.x - cx) * aspect, -(uv.y - cy));
        float gAcc = 0.62;
        vec3 Ldrop = normalize(vec3(u_domLightDir.x, max(0.38, u_domLightDir.y), 0.68));
        vec3 Hdrop = normalize(Ldrop + vec3(0.0, 0.0, 1.0));
        vec3 specTint = mix(mix(domeMid * 1.32, vec3(1.0), 0.62), u_sunTint, 0.38 * dayVis);

        for (int k = 0; k < 24; k++) {
            float fk = float(k);
            bool isMain = k < 8;
            vec2 rnd = hash22(vec2(fk * 3.17 + u_grimoire.w * 11.3, fk * 5.71 + cx * 19.0));
            vec2 rnd2 = hash22(vec2(fk * 7.43 + cy * 13.7, fk * 2.19 + u_grimoire.w * 5.1));

            float t0 = k == 0 ? 0.015 : (isMain ? rnd.x * 0.075 : 0.010 + rnd.x * 0.13);
            float tDrop = age - t0;
            if (tDrop <= 0.0) continue;

            // 前 8 颗沿波冠飞溅，后 16 颗作为细碎小水珠成簇向四周轻快散开
            float phi = k == 0
                ? u_grimoire.w
                : isMain
                    ? ((fk - 1.0) / 7.0) * 2.0 * PI + u_grimoire.w + (rnd.y - 0.5) * 0.46
                    : (rnd2.x * 2.0 * PI + u_grimoire.w + sin(fk * 1.9) * 0.25);
            float speedR = k == 0
                ? 0.006 * depthScale
                : isMain
                    ? (0.095 + rnd.x * 0.125) * depthScale
                    : (0.070 + rnd2.y * 0.175) * depthScale;
            float vUp = k == 0
                ? 0.255 * depthScale
                : isMain
                    ? (0.145 + rnd.y * 0.135) * depthScale
                    : (0.105 + rnd.y * 0.175) * depthScale;

            float zUp = vUp * tDrop - 0.5 * gAcc * tDrop * tDrop;
            if (zUp < 0.0) continue;

            float startR = k == 0 ? 0.0 : (isMain ? 0.020 : (0.018 + rnd2.x * 0.036)) * depthScale;
            float radXY = startR + speedR * tDrop;
            vec2 posGround = vec2(cos(phi), sin(phi) * squash) * radXY;
            vec2 posAir = posGround + vec2(0.0, zUp);

            // 强幂律尺寸分级：主滴纤巧（~0.0026..0.0044），16 颗细碎小水珠仅 ~0.0011..0.0023！
            float dropR = k == 0
                ? 0.0044 * depthScale
                : isMain
                    ? (0.0024 + rnd.y * 0.0018) * depthScale
                    : (0.0011 + pow(rnd2.y, 1.8) * 0.0014) * depthScale;

            vec2 vel2D = vec2(cos(phi) * speedR, sin(phi) * squash * speedR + (vUp - gAcc * tDrop));
            float velMag = length(vel2D);
            vec2 vDir = velMag > 0.001 ? vel2D / velMag : vec2(0.0, 1.0);
            vec2 vPerp = vec2(-vDir.y, vDir.x);

            // 飞溅初段轻拉丝，最高点变柔圆，下落再拉成水滴形
            float stretch = 1.12 + clamp(velMag * 3.8, 0.0, 1.25);
            vec2 dAir = scrD - posAir;
            float maxBound = dropR * (stretch + 0.55);

            // 主滴才投射极柔的湖面微影（细碎小水珠不画黑点影，保持干净）
            if (isMain) {
                vec2 dSh = (scrD - posGround) / vec2(dropR * 1.45, dropR * 0.85);
                float shD2 = dot(dSh, dSh);
                if (shD2 < 1.7) {
                    float hAtten = exp(-zUp * 8.5);
                    float shA = smoothstep(1.7, 0.18, shD2) * hAtten * smoothstep(0.0, 0.03, tDrop) * 0.16;
                    outCol = mix(outCol, u_deepWater * 0.68, shA);
                }
            }

            if (abs(dAir.x) > maxBound || abs(dAir.y) > maxBound) continue;

            // 有机泪滴坐标变换：前端圆润（along > 0）、尾端随飞行速度自然收尖（along < 0），再叠加轻微表面张力微颤！
            float along = dot(dAir, vDir) / (dropR * stretch);
            float acrossRaw = dot(dAir, vPerp) / dropR;
            float taper = clamp(1.0 + along * (0.28 + clamp(velMag * 1.4, 0.0, 0.24)), 0.48, 1.18);
            float wobble = 1.0 + (isMain ? 0.14 : 0.10) * sin(tDrop * 26.0 + fk * 3.7) * (along * along - 0.5);
            float across = acrossRaw / max(0.35, taper * wobble);
            float d2 = along * along + across * across;
            if (d2 >= 1.0) continue;

            float lifeD = smoothstep(0.0, 0.028, tDrop) * smoothstep(0.0, 0.010, zUp);
            float rNorm = sqrt(d2);

            // 细碎微珠（k >= 8）走极简通透折射路径，既省算力又呈现自然灵动的晶莹水点
            if (!isMain) {
                vec2 lpS = clamp(dAir / max(0.0005, dropR * 1.2), vec2(-1.0), vec2(1.0));
                vec3 snS = normalize(vec3(lpS.x, lpS.y, sqrt(max(0.04, 1.0 - d2))));
                float fresS = 0.08 + 0.92 * pow(max(0.0, 1.0 - snS.z), 3.0);
                float upperS = smoothstep(-0.05, 0.72, lpS.y);
                float lowerS = smoothstep(0.12, -0.70, lpS.y);
                vec3 colS = mix(outCol * 0.94, u_deepWater * (u_dark > 0.5 ? 0.58 : 0.70), upperS * 0.45);
                colS = mix(colS, domeMid * (u_dark > 0.5 ? 1.32 : 1.14), lowerS * 0.68 + fresS * 0.45);
                float specS = pow(max(dot(snS, Hdrop), 0.0), 36.0);
                colS += specTint * specS * (u_dark > 0.5 ? 0.95 : 0.80);
                colS += goldBright * lowerS * exp(-zUp * 8.0) * 0.18;
                float aaS = smoothstep(1.0, 0.48, rNorm) * lifeD;
                outCol = mix(outCol, clamp(colS, 0.0, 1.0), aaS * 0.78);
                continue;
            }

            // 8 颗主水滴：完整有机泪滴凸透镜折射（大幅柔化生硬黑描边，保留通透上暗下亮透镜质感）
            vec2 lp = clamp(dAir / max(0.0005, dropR * mix(1.0, stretch, 0.45)), vec2(-1.0), vec2(1.0));
            vec3 sn = normalize(vec3(lp.x, lp.y, sqrt(max(0.03, 1.0 - d2))));

            float fres = 0.05 + 0.95 * pow(max(0.0, 1.0 - sn.z), 3.4);
            vec2 refrDomeUv = clamp(vec2(0.5 - sn.x * 0.34, 0.56 - sn.y * 0.42), vec2(0.02), vec2(0.98));
            vec3 refrSky = texture2D(u_skyDomeTex, refrDomeUv).rgb;
            vec2 reflDomeUv = clamp(vec2(0.5 + sn.x * 0.30, 0.50 + sn.y * 0.36), vec2(0.02), vec2(0.98));
            vec3 reflSky = texture2D(u_skyDomeTex, reflDomeUv).rgb;

            float upperDark = smoothstep(-0.08, 0.78, lp.y);
            float lowerCaustic = smoothstep(0.10, -0.76, lp.y) * smoothstep(1.0, 0.22, rNorm);
            vec3 interior = mix(outCol * 0.94, u_deepWater * (u_dark > 0.5 ? 0.58 : 0.68), upperDark * 0.58);
            interior = mix(interior, refrSky * (u_dark > 0.5 ? 1.36 : 1.16), lowerCaustic * 0.76);

            // 极克制的液面边缘折射（去掉生硬黑轮廓描边，让液滴轻盈柔软）
            float glassRimDark = smoothstep(0.70, 0.96, rNorm) * (1.0 - smoothstep(0.93, 1.0, rNorm));
            vec3 dropCol = mix(interior, u_deepWater * 0.56, glassRimDark * (u_dark > 0.5 ? 0.22 : 0.28));
            dropCol = mix(dropCol, reflSky * (u_dark > 0.5 ? 1.24 : 1.08), fres * 0.58);

            float spec = pow(max(dot(sn, Hdrop), 0.0), 48.0);
            dropCol += specTint * spec * (u_dark > 0.5 ? 1.05 : 0.88);
            dropCol += goldBright * lowerCaustic * exp(-zUp * 9.0) * 0.24;

            float edgeAA = smoothstep(1.0, 0.62, rNorm) * lifeD;
            outCol = mix(outCol, clamp(dropCol, 0.0, 1.0), edgeAA * 0.84);
        }
    }

    return outCol;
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

    // 真实水体矢量叠加（所有水波一律只经由统一表面法线 N 与高度 hTotal 驱动，含落叶触水微涟漪、彩蛋共振波与浮冰冰封止波）
    vec2 leafWaveGrad;
    float leafWaveH;
    evalLeafLandingRipples(v_uv, aspect, leafWaveGrad, leafWaveH);
    vec2 grimWaveGrad;
    float grimWaveH;
    float grimWaveEnergy;
    evalGrimoireWave(v_uv, aspect, grimWaveGrad, grimWaveH, grimWaveEnergy);
    vec2 bgWaveGrad = windGrad + rainGrad + leafWaveGrad;
    vec2 clickAndGrimGrad = dropGrad + grimWaveGrad;
    float alignBoost = 1.0 + clamp(dot(clickAndGrimGrad, bgWaveGrad) * 32.0, -0.22, 0.28);
    float iceDamp = u_iceActive > 0.5 ? evalIceWaveDamping(v_uv, aspect) : 0.0;
    float waveKeep = 1.0 - iceDamp * 0.88;
    vec2 nTotal = (clickAndGrimGrad + bgWaveGrad) * alignBoost * waveKeep;
    float hTotal = (windHeight + rainHeight + leafWaveH + hC + grimWaveH) * waveKeep;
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

    // 3. 物理镜面反射 R = reflect(I, N)：从 512×256 SkyDome FBO 1-tap 采样体积云天穹并按需实时叠星月
    vec3 R = reflect(I, N);
    float topScreenMist = smoothstep(0.11, 0.0, v_uv.y) * 0.45;
    vec3 reflected = sampleSkyDome(R, I, windGrad + rainGrad * 0.55, dropGrad + grimWaveGrad * 0.68, totalSlope, topScreenMist, moonShade);

    // 4. 左上角四季双树倒影 + 双投影空中落叶/春樱水中镜像合成
    float combinedEnergy = clamp(superposedEnergy * 0.85 + gust * 0.26, 0.0, 1.0);
    reflected = compositeTreeReflection(reflected, v_uv, aspect, nTotal, combinedEnergy, sunShade, moonShade);
    if (u_surfLeafActive > 0.5) {
        reflected = compositeSurfaceLeafReflections(reflected, v_uv, aspect, nTotal, combinedEnergy, sunShade, moonShade);
    }

    // 5. 真·线性物理菲涅尔波面明暗 + 湖面流云投影带（日间/月夜流云掠过湖面留下移动云荫，云遮日/月时全湖同步沉入清凉阴影）
    float cosCalm = clamp(dot(V, N0), 0.0, 1.0);
    float cosWave = clamp(dot(V, N), 0.0, 1.0);
    float slopeDelta = cosWave - cosCalm;
    float bodyShade = max(sunShade, moonShade);

    float revealCap = mix(0.33, 0.56, grimWaveEnergy);
    float liftCap = mix(0.12, 0.20, grimWaveEnergy);
    float waterReveal = clamp(slopeDelta * mix(1.30, 1.92, grimWaveEnergy) + max(0.0, -hTotal) * 0.28, 0.0, revealCap);
    vec3 col = mix(reflected, u_deepWater, waterReveal * (u_dark > 0.5 ? 0.72 : 0.50));
    float crestLift = clamp(-slopeDelta * mix(0.84, 1.15, grimWaveEnergy), 0.0, liftCap) * mix(1.0, 0.58, bodyShade);
    col += mix(u_midSky, u_horizon, 0.38) * crestLift * (u_dark > 0.5 ? 0.52 : 0.32);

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

    // 7.2. 隐藏彩蛋：连点 5 次浮现的「十万三千册」淡金魔道书目录双环 + 掠水光斩 + 抛物线水花
    if (u_grimoire.z >= 0.0) {
        col = applyGrimoireRipple(col, v_uv, aspect, bgWaveGrad + dropGrad + grimWaveGrad * 0.06, grimWaveEnergy, dayVis, nightVis);
    }

    // 7.5. 水面物理浮冰（冰封止波 + 低眩光立体冰壁）与双投影解析 SDF 落叶/春樱（严格位于水波高光之上、前景雾雨雪之下）
    if (u_iceActive > 0.5) {
        col = compositeFloatingIce(col, v_uv, aspect, V, nTotal, dayVis, nightVis, fireWeight, sunShade, moonShade);
    }
    if (u_surfLeafActive > 0.5) {
        col = compositeFloatingLeaves(col, v_uv, aspect, V, nTotal, dayVis, nightVis, fireWeight, sunShade, moonShade);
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
