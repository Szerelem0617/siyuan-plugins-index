/**
 * water/shaders.ts
 *
 * WebGL1（ESSL 1.0）物理统一镜湖映天着色器：
 * - 单一物理波面法线 N 统一驱动一切光学：静水呈柔和镜面、猫爪阵风区掀起可见的各向异性横向细浪（菲涅尔波谷暗影 +
 *   倒影真实弯折），所有月光与夕阳波光 100% 由同一法线 N 反射 R = reflect(I, N) 物理产生，绝无“平水凭空发光”；
 * - 6 层高度剖面雕塑体积云（晴空积云 / 腹底仰照火烧云 / 蓝调双层霞云 / 月夜银边流云）+ 云遮日/月华光；
 * - 左上角四季临水悬枝树影（春樱嫩绿 / 夏苍翠浓荫 / 秋红枫鎏金 / 冬疏枝微霜），完全融入水面反射并随微风摇曳、随水波折断。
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
uniform sampler2D u_waveTex;
uniform sampler2D u_noiseTex;
uniform sampler2D u_treeTex;
uniform vec2 u_resolution;
uniform vec2 u_texel;
uniform float u_dark;
uniform float u_waveActive;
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
// xy = 云层平滑漂移（已周期包裹）, zw = 高空卷云漂移（已周期包裹）
uniform vec4 u_windDrift;
// xy = 阵风团偏移（已周期包裹）, z = 阵风波相位（0..2PI）, w = 连续时间（已周期包裹）
uniform vec4 u_breezeTime;
// 四季动态系数：x = 高空卷云浓度增益, y = 夜间星辉亮度增益, z = 湖面微风强度增益, w = 寒冬微霜/极光强度
uniform vec4 u_seasonFx;

const float PI = 3.14159265;

vec2 decodeWaveSlope(vec2 enc) {
    vec2 s = (enc * 255.0 - 128.0) / 127.0;
    return (0.65 * s) / max(vec2(0.05), 1.65 - abs(s));
}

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

// 3D 雕塑感积云场
vec2 sampleCumulusField(vec2 skyXZ, float hFrac, float coverage) {
    vec2 wind = u_windDrift.xy;

    vec2 macroUv = skyXZ * 0.26 + wind + vec2(hFrac * 0.018, -hFrac * 0.008);
    vec4 nMacro = texture2D(u_noiseTex, macroUv);
    vec2 flowWarp = vec2(nMacro.a - 0.5, nMacro.r - 0.5) * 0.32;

    vec2 billowUv = (skyXZ + flowWarp) * 0.62 + wind * 1.35 + vec2(hFrac * 0.030, -hFrac * 0.016);
    vec4 nBillow = texture2D(u_noiseTex, billowUv);

    float island = nMacro.a * 0.52 + nMacro.r * 0.25 + nBillow.g * 0.23;
    float baseCut = 1.0 - coverage + hFrac * 0.16;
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
 * 物理统一的真实湖面微风波浪场（猫爪阵风区 + 极柔和湖面微呼吸）：
 * - 返回真实 3D 表面坡度 windGrad = (∂h/∂x, ∂h/∂y)，直接进入水面法线 N = normalize(nTotal.x, 1, -nTotal.y)；
 * - 阵风区（gust 高）掀起清晰可见的各向异性横向细浪（纵向坡度 ~3°..7°），不仅在波谷透出深水暗纹让波纹本身肉眼可见，
 *   更直接通过 R = reflect(I, N) 把天穹月光/夕阳光物理折入观察者视线，杜绝“平水无波却莫名发光”。
 */
void evalLakeWindWaves(vec2 uv, float aspect, out vec2 windGrad, out float gust, out float rippleSlopeMag) {
    vec2 wp = vec2(uv.x * aspect, uv.y);

    // 1. 缓慢漂移的“猫爪阵风”斑块（既有宁静澄澈的镜湖区，也有微风拂过漾起细浪的阵风区）
    vec2 gustUv = wp * 0.32 - vec2(u_breezeTime.x * 0.5, u_breezeTime.y * 0.25) + u_seed.xy * 1.9;
    float gustWarp = texture2D(u_noiseTex, gustUv * 0.55 + u_breezeTime.xy * 0.25).a;
    float gustRaw = texture2D(u_noiseTex, gustUv + vec2(gustWarp * 0.26, -gustWarp * 0.14)).a;
    // 透视前景自然更易察觉湖面微漪，远景天际线柔和收束
    float perspFade = smoothstep(0.04, 0.28, uv.y);
    gust = smoothstep(0.38, 0.78, gustRaw) * perspFade;

    // 2. 域扭曲的多频各向异性横向水波（短碎有机波峰，绝非呆板无限平行条纹）
    // 所有漂移乘数均与 u_breezeTime.xy 的周期 4 构成精确整数倍，杜绝任何周期跳变
    vec2 domUv = vec2(wp.x * 1.35 - u_breezeTime.x * 0.25, wp.y * 3.2 - u_breezeTime.y * 0.5) + u_seed.zw;
    vec4 domN = texture2D(u_noiseTex, domUv);
    float phWarp = (domN.a - 0.5) * 4.2 + (domN.g - 0.5) * 2.0;

    // 3. 透视频率调制：远景（uv.y 小）波纹更细密，近景（uv.y 大）波纹更舒展自然
    float py = pow(max(uv.y, 0.02), 0.76);
    float ph = u_breezeTime.z;

    // 极轻静水长波微呼吸（即使无风处也有细腻液态生机，令静水月影柔和失焦）
    float swell1 = cos(wp.x * 7.5 + py * 26.0 + phWarp * 0.6 - ph * 1.0);
    float swell2 = cos(-wp.x * 6.0 + py * 34.0 - phWarp * 0.5 + ph * 1.0);
    vec2 baseSwell = (vec2(0.18, 1.0) * swell1 + vec2(-0.16, 1.0) * swell2) * 0.0065 * perspFade;

    // 阵风微漪 + 细密毛细波（偏向清丽细碎的湖面横纹，避免过大幅度把云影折成厚重油斑）
    float w1 = cos(wp.x * 11.0 + py * 74.0 + phWarp * 1.15 - ph * 1.0 + u_seed.x * 6.28);
    float w2 = cos(-wp.x * 15.0 + py * 108.0 - phWarp * 0.95 - ph * 2.0 + u_seed.y * 6.28);
    float w3 = cos(wp.x * 22.0 + py * 164.0 + phWarp * 1.45 - ph * 2.0 + u_seed.z * 6.28);
    float w4 = cos(-wp.x * 19.0 + py * 228.0 - phWarp * 1.25 - ph * 3.0 + u_seed.w * 6.28);

    // 高频短波碎浪包络：利用无周期噪声把长波峰自然打碎为鳞次栉比的短水纹
    vec2 chopUv = vec2(wp.x * 2.8 + u_breezeTime.x * 0.5, py * 16.0 - u_breezeTime.y * 1.0);
    float chop = 0.45 + 0.55 * texture2D(u_noiseTex, chopUv).b;

    // 阵风区呈优雅细腻的 3.5° 微浪倾角（波纹本身清晰可见并自然反射月光/夕阳，同时保持湖面清透宁静）
    float windAmp = (0.010 + 0.056 * gust) * u_seasonFx.z * perspFade * chop;
    vec2 gustGrad = vec2(
        (w1 * 0.20 - w2 * 0.24 + w3 * 0.22 - w4 * 0.18) * 0.30,
        (w1 * 0.26 + w2 * 0.32 + w3 * 0.26 + w4 * 0.20)
    ) * windAmp;

    windGrad = baseSwell + gustGrad;
    rippleSlopeMag = length(gustGrad);
}

// 给定 3D 反射射线 R，渲染完整 3D 天穹 + 6 层多态体积云 + 物理月/日天体辐射 + 星河与冬夜极光
vec3 traceSkyDome(vec3 R, float topScreenMist) {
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

    // 1. 清澈瑞利大气纵深渐变
    vec3 sky = mix(u_horizon, u_midSky, smoothstep(0.04, 0.38, elev));
    sky = mix(sky, u_zenith, smoothstep(0.28, 0.88, elev));

    vec2 rTan = dir.xy / max(0.05, dir.z);
    vec2 sTan = u_sunDir.xy / max(0.05, u_sunDir.z);
    vec2 mTan = u_moonDir.xy / max(0.05, u_moonDir.z);
    vec2 sPlane = vec2(rTan.x - sTan.x, (rTan.y - sTan.y) * 1.162);
    vec2 mPlane = vec2(rTan.x - mTan.x, (rTan.y - mTan.y) * 1.162);
    float sunDist = length(sPlane);
    float moonDist = length(mPlane);

    float sunCos = max(dot(dir, u_sunDir), 0.0);
    float moonCos = max(dot(dir, u_moonDir), 0.0);

    // 太阳大气散射 + 柔润太阳核心辐射（完全位于 R 反射空间：平水映出柔和日轮，波浪折入时自然在浪尖碎裂出流金波光）
    if (dayVis > 0.001) {
        float sc2 = sunCos * sunCos;
        float sc4 = sc2 * sc2;
        float sunScatter = (sc4 * sunCos * 0.42 + pow(max(sunCos, 0.0001), 22.0) * 0.26) * dayVis;
        if (u_dark > 0.5) {
            sky += u_sunTint * sunScatter * (0.34 + 0.48 * sunGlow);
        } else {
            sky = mix(sky, u_sunTint, clamp(sunScatter * sunGlow * 0.78, 0.0, 0.56));
        }

        float sunElevVis = dayVis * smoothstep(0.06, 0.16, elev);
        if (sunDist < 0.42 && sunElevVis > 0.002) {
            float sunEdgeFade = smoothstep(0.42, 0.10, sunDist);
            float sunCore = exp(-sunDist * mix(54.0, 38.0, fireWeight));
            float sunInner = exp(-sunDist * mix(18.0, 14.0, fireWeight));
            float sunOuter = exp(-sunDist * 6.0) * sunEdgeFade;
            vec3 sunCoreCol = mix(vec3(1.00, 0.995, 0.97), vec3(1.00, 0.94, 0.76), fireWeight);
            vec3 sunGlowCol = mix(u_sunTint, vec3(1.00, 0.72, 0.34), fireWeight * 0.72);
            if (u_dark > 0.5) {
                sky += sunGlowCol * (sunInner * mix(0.32, 0.56, fireWeight) + sunOuter * mix(0.12, 0.26, fireWeight)) * sunElevVis;
                sky += sunCoreCol * sunCore * sunElevVis * mix(0.62, 0.96, fireWeight);
            } else {
                sky += sunGlowCol * (sunInner * mix(0.16, 0.34, fireWeight) + sunOuter * mix(0.06, 0.16, fireWeight)) * sunElevVis;
                sky = mix(sky, sunCoreCol, clamp(sunCore * sunElevVis * mix(0.36, 0.72, fireWeight), 0.0, 0.76));
            }
        }
    }

    // 2. 高空丝状卷云 + 晚霞/蓝调高空彩带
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
        u_dark > 0.5 ? vec3(0.10, 0.16, 0.28) : vec3(0.54, 0.64, 0.80),
        u_dark > 0.5 ? vec3(0.48, 0.58, 0.74) : vec3(0.84, 0.89, 0.96),
        exp(-moonDist * 4.0) * moonPower
    );

    vec3 cirrusCol = mix(cirrusDayCol, cirrusNightCol, nightCloudDepth);
    cirrusCol = mix(cirrusCol, cirrusBlueCol, blueAfterglow * 0.82);
    cirrusCol = mix(cirrusCol, cirrusSunsetCol, fireWeight * 0.90);

    float cirrusGain = u_seasonFx.x * (1.0 + cirrusFire * 0.42) * mix(1.0, 0.58, nightCloudDepth * (1.0 - blueAfterglow));
    float cirrusAlpha = clamp(cirrusMask * cirrusGain * (u_dark > 0.5 ? 0.30 : 0.40), 0.0, 0.78);

    // 3. 3D 6层雕塑感多态体积云
    float domCos = mix(moonCos, sunCos, smoothstep(0.15, 0.85, dayVis));
    float phaseFwd = hgPhase(domCos, 0.70);
    float phaseBack = hgPhase(domCos, -0.24);
    float phaseTerm = clamp(mix(phaseBack, phaseFwd, 0.78) * 1.45, 0.18, 2.4);
    float phaseMul = 0.70 + 0.30 * phaseTerm;

    vec3 dayShadeCol = mix(u_cloudShadow * (u_dark > 0.5 ? 1.0 : 0.93), u_midSky, 0.22);
    vec3 dayBrightCol = mix(u_cloudLit, u_sunTint, clamp(sunGlow * 0.26, 0.0, 0.32));

    vec3 fireCoolShadow = u_dark > 0.5 ? vec3(0.10, 0.09, 0.21) : vec3(0.42, 0.40, 0.60);
    vec3 fireCrimson    = u_dark > 0.5 ? vec3(0.84, 0.25, 0.22) : vec3(0.95, 0.46, 0.38);
    vec3 fireGold       = u_dark > 0.5 ? vec3(1.00, 0.65, 0.26) : vec3(1.00, 0.80, 0.46);

    vec3 blueLowShadow  = u_dark > 0.5 ? vec3(0.045, 0.068, 0.155) : vec3(0.32, 0.40, 0.62);
    vec3 blueLowLit     = u_dark > 0.5 ? vec3(0.24, 0.22, 0.40) : vec3(0.74, 0.67, 0.83);
    vec3 blueLowFringe  = u_dark > 0.5 ? vec3(0.58, 0.32, 0.46) : vec3(0.92, 0.68, 0.74);

    vec3 nightCoreCol   = u_dark > 0.5 ? mix(u_zenith * 0.65, u_midSky * 0.48, 0.45) : mix(u_cloudShadow * 0.82, u_midSky * 0.90, 0.35);
    vec3 nightMoonLit   = u_dark > 0.5 ? vec3(0.30, 0.39, 0.56) : vec3(0.68, 0.76, 0.88);
    vec3 nightSilverRim = u_dark > 0.5 ? vec3(0.82, 0.89, 0.98) : vec3(0.92, 0.96, 1.00);

    float sunRimTight = exp(-sunDist * 6.5) * 0.85 + pow(max(sunCos, 0.0001), 10.0) * 0.55;
    float sunEdgeGain = sunRimTight * dayVis * mix(0.65, 1.25, fireWeight) * (u_dark > 0.5 ? 0.95 : 0.62);
    vec3 sunRimCol = mix(vec3(1.00, 0.99, 0.96), vec3(1.00, 0.74, 0.34), clamp(fireWeight * 0.90 + sunGlow * 0.35, 0.0, 1.0));

    float moonNearField = exp(-moonDist * 4.6);
    float moonRimTight = exp(-moonDist * 8.2) * 0.92 + pow(max(moonCos, 0.0001), 12.0) * 0.42;
    float moonEdgeGain = moonRimTight * nightVis * moonPower * (u_dark > 0.5 ? 0.86 : 0.46);

    float invRy = 1.0 / (dir.y + 0.14);
    vec2 pBot = dir.xz * invRy * 0.98;
    vec2 pTop = dir.xz * invRy * 1.22;
    vec2 sunStepXZ = normalize(u_domLightDir.xz + vec2(0.0001, 0.0001)) * 0.15;

    float transmittance = 1.0;
    vec3 cloudAccum = vec3(0.0);
    float distFade = smoothstep(0.04, 0.20, elev);

    if (distFade > 0.005) {
        const int STEPS = 6;
        for (int i = 0; i < STEPS; i++) {
            float fi = (float(i) + 0.5) / float(STEPS);
            vec2 sliceXZ = mix(pBot, pTop, fi);
            vec2 cVal = sampleCumulusField(sliceXZ, fi, cloudCover);
            float dens = cVal.x;
            if (dens > 0.004) {
                float relief = cVal.y;
                float sunDens = sampleCumulusShadow(sliceXZ + sunStepXZ, clamp(fi + mix(0.22, -0.18, fireWeight), 0.05, 0.95), cloudCover);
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
                    fireCol = mix(fireCol, fireGold, smoothstep(0.48, 0.96, underLit) * (0.55 + 0.45 * pow(max(sunCos, 0.0001), 1.6)));
                    stepCol = mix(stepCol, fireCol, fireWeight * (u_dark > 0.5 ? 0.94 : 0.82));
                }

                if (nightCloudDepth > 0.01) {
                    float moonFace = clamp((directShadow * 0.65 + relief * 0.35) * (0.14 + 0.86 * moonNearField) * moonPower, 0.0, 1.0);
                    vec3 nightCol = mix(nightCoreCol, nightMoonLit, smoothstep(0.08, 0.82, moonFace));
                    stepCol = mix(stepCol, nightCol, nightCloudDepth * (1.0 - blueAfterglow * 0.45));
                }

                float thinEdge = smoothstep(0.015, 0.28, dens) * (1.0 - smoothstep(0.30, 0.76, dens));
                float backSilhouette = exp(-sunDist * 9.0) * smoothstep(0.34, 0.82, dens) * dayVis;
                stepCol *= (1.0 - backSilhouette * (u_dark > 0.5 ? 0.28 : 0.16));
                stepCol += sunRimCol * (sunEdgeGain * thinEdge);
                stepCol += nightSilverRim * (moonEdgeGain * thinEdge * (0.45 + 0.55 * directShadow));

                float stepAlpha = (1.0 - exp(-dens * 1.48)) * distFade;
                cloudAccum += transmittance * stepCol * stepAlpha;
                transmittance *= (1.0 - stepAlpha);
                if (transmittance < 0.025) break;
            }
        }
    }

    // 4. 星空倒影、冬夜北极光与物理柔和月亮辐射（严格位于 3D 积云层之后：平水映出失焦朦胧光球，波纹折入时自动碎成液态波光）
    if (nightVis > 0.02) {
        vec2 starProj = dir.xz / (dir.y + 0.36);
        vec2 s1 = starLayer(starProj, 16.5, 0.918);
        vec2 s2 = starLayer(starProj + vec2(3.7, 1.9), 28.5, 0.922);
        float starOcc = transmittance * (1.0 - cirrusAlpha * 0.65);
        float starCore = (s1.x * 0.96 + s2.x * 0.62) * nightVis * starOcc * smoothstep(0.08, 0.30, elev);
        float starBloom = (s1.y * 0.55 + s2.y * 0.25) * nightVis * starOcc * smoothstep(0.10, 0.32, elev);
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

        // 真实柔和月亮光源（非高清环形山、无硬圆盘：平水映射成柔和微光球，水波掠过时 R 射线直接将它折碎、拉成波光）
        if (moonDist < 0.38) {
            float moonVis = smoothstep(0.02, 0.36, nightVis) * smoothstep(0.08, 0.22, elev);
            float haloEdgeFade = smoothstep(0.38, 0.10, moonDist);
            // 柔和失焦光核 + 轻盈月晕（直接参与 R = reflect(I, N) 光学折射！）
            float softOrb = smoothstep(0.036, 0.006, moonDist) * (0.58 + 0.42 * exp(-moonDist * 45.0));
            float innerGlow = exp(-moonDist * 19.0) * (u_dark > 0.5 ? 0.22 : 0.11);
            float outerHalo = exp(-moonDist * 7.2) * (u_dark > 0.5 ? 0.06 : 0.026) * haloEdgeFade;

            vec3 orbTint = u_dark > 0.5 ? vec3(0.98, 0.95, 0.86) : vec3(0.97, 0.98, 0.96);
            vec3 haloCol = u_dark > 0.5 ? vec3(0.76, 0.85, 0.96) : vec3(0.88, 0.93, 0.99);
            sky += haloCol * (innerGlow + outerHalo) * moonVis * moonPower;
            sky = mix(sky, orbTint, clamp(softOrb * moonVis * moonPower * (u_dark > 0.5 ? 0.88 : 0.62), 0.0, 0.90));
        }
    } else {
        sky = mix(sky, cirrusCol, cirrusAlpha);
    }

    // 5. 物理合成云层遮蔽 + 薄云穿光华光（云遮月华 / 云遮日金芒）
    vec3 combined = sky * transmittance + cloudAccum;
    float thinVeil = 4.0 * transmittance * (1.0 - transmittance);

    if (nightVis > 0.02 && moonDist < 0.44) {
        float moonVis = smoothstep(0.02, 0.36, nightVis) * smoothstep(0.08, 0.22, elev);
        float aureoleEdge = smoothstep(0.44, 0.12, moonDist);
        float cloudVeil = clamp(thinVeil + cirrusAlpha * transmittance * 0.55, 0.0, 1.0);
        float innerAureole = exp(-moonDist * 9.5) * 0.40 + exp(-moonDist * 4.2) * 0.14 * aureoleEdge;
        vec3 aureoleTint = mix(vec3(0.84, 0.91, 0.99), vec3(0.97, 0.94, 0.87), exp(-moonDist * 16.0));
        combined += aureoleTint * innerAureole * cloudVeil * moonVis * moonPower * (u_dark > 0.5 ? 0.90 : 0.50);
    }
    if (dayVis > 0.01 && sunDist < 0.44) {
        float sunElevVis = dayVis * smoothstep(0.06, 0.18, elev);
        float sunAurEdge = smoothstep(0.44, 0.12, sunDist);
        float sunVeil = clamp(thinVeil + cirrusAlpha * transmittance * 0.45, 0.0, 1.0);
        float solarAureole = exp(-sunDist * 7.8) * 0.48 + exp(-sunDist * 3.6) * 0.16 * sunAurEdge;
        vec3 solarAurCol = mix(vec3(1.00, 0.98, 0.93), vec3(1.00, 0.72, 0.34), clamp(fireWeight * 0.85 + sunGlow * 0.30, 0.0, 1.0));
        combined += solarAurCol * solarAureole * sunVeil * sunElevVis * (u_dark > 0.5 ? 0.86 : 0.46);
    }

    float horizonMist = smoothstep(0.14, 0.04, elev) * 0.34;
    combined = mix(combined, u_horizon, horizonMist);
    combined = mix(combined, u_deepWater, belowHorizon * 0.42);

    if (u_dark < 0.5) {
        float mistAtten = 1.0 - max(nightVis * 0.74, fireWeight * 0.42);
        combined = mix(combined, mix(u_horizon, vec3(0.985, 0.992, 1.0), 0.62), topScreenMist * mistAtten);
    }
    return combined;
}

/**
 * 左上角四季临水悬枝树影（完全位于湖面反射光学内）：
 * - 共享统一水波法线 nTotal 偏折采样坐标，故微风涟漪与点击水波会真实折断树枝与枫叶倒影；
 * - 随 u_seasonWeights = [春, 夏, 秋, 冬] 365 天平滑切换：
 *   春：樱粉花簇 + 嫩芽青绿；夏：苍翠浓荫；秋：京都绯红枫叶 + 银杏鎏金；冬：枯枝书法剪影 + 枝头薄雪微霜。
 */
vec3 compositeTreeReflection(vec3 baseWater, vec2 uv, float aspect, vec2 nTotal, float waveEnergy) {
    // 宽高比无关构图锚定于左上角（绝不在超宽屏拉伸，严格避开中央 Index 主标与 Bento 卡片）
    vec2 baseUv = vec2(uv.x * aspect / 0.62, uv.y / 0.58);
    if (baseUv.x > 1.08 || baseUv.y > 1.08) return baseWater;

    // 外梢随湖风轻柔摇曳（近岸主干稳固，远梢轻摆）
    float tipReach = clamp(length(baseUv), 0.0, 1.35);
    vec2 sway = vec2(
        sin(u_breezeTime.w * 0.66 + baseUv.y * 2.6 + u_seed.x * 6.28),
        cos(u_breezeTime.w * 0.52 + baseUv.x * 2.2 + u_seed.y * 6.28)
    ) * (0.0055 * tipReach * tipReach * u_seasonFx.z);

    // 真实水面反射折射：水波梯度直接扭曲、切碎倒影中的枝条与叶片
    vec2 treeUv = baseUv + sway + vec2(nTotal.x * 0.24, -nTotal.y * 0.30);
    if (treeUv.x <= 0.002 || treeUv.y <= 0.002 || treeUv.x >= 0.996 || treeUv.y >= 0.996) {
        return baseWater;
    }

    vec4 tr = texture2D(u_treeTex, treeUv);
    float woodA = tr.r;
    float leafRaw = tr.g;
    float leafHue = tr.b;
    float dropThresh = tr.a;

    if (woodA <= 0.01 && leafRaw <= 0.01) return baseWater;

    float sp = u_seasonWeights.x;
    float su = u_seasonWeights.y;
    float au = u_seasonWeights.z;
    float wi = u_seasonWeights.w;

    float dayVis = u_skyParams.z;
    float nightVis = u_skyParams.w;
    float fireWeight = u_cloudMood.x;

    // 季节丰满度：夏浓荫 1.02 → 秋红枫 0.93 → 春樱烂漫 0.88 → 冬落尽露出疏枝 0.0
    float fullness = sp * 0.88 + su * 1.02 + au * 0.93;
    float leafA = leafRaw * smoothstep(dropThresh - 0.14, dropThresh + 0.06, fullness) * (1.0 - smoothstep(0.55, 0.96, wi));

    // 1. 树干/枯枝水墨质感 + 寒冬枝头微雪薄霜（通过向上偏置 1-tap 精确检测水平枝条上缘）
    vec3 barkDay = mix(u_dark > 0.5 ? vec3(0.11, 0.09, 0.11) : vec3(0.24, 0.20, 0.19), vec3(0.19, 0.23, 0.30), wi);
    vec3 barkNight = u_dark > 0.5 ? vec3(0.035, 0.050, 0.088) : vec3(0.15, 0.20, 0.31);
    vec3 barkCol = mix(barkDay, barkNight, nightVis);
    if (wi > 0.08 && woodA > 0.05) {
        float woodBelow = texture2D(u_treeTex, treeUv + vec2(0.0, 0.008)).r;
        float frostTop = clamp((woodBelow - woodA) * 2.6, 0.0, 1.0) * wi;
        vec3 snowCol = mix(vec3(0.97, 0.99, 1.00), vec3(0.62, 0.74, 0.92), nightVis * (u_dark > 0.5 ? 0.68 : 0.35));
        barkCol = mix(barkCol, snowCol, frostTop * 0.90);
    }

    // 2. 四季叶片诗意配色（基于逐叶簇 leafHue 呈现丰富自然过渡）
    // 春：柔樱绯粉 ↔ 透白花瓣 ↔ 枝间嫩芽青绿
    vec3 springCol = mix(vec3(0.42, 0.70, 0.48), vec3(0.94, 0.64, 0.76), smoothstep(0.12, 0.52, leafHue));
    springCol = mix(springCol, vec3(0.99, 0.89, 0.93), smoothstep(0.68, 0.96, leafHue));

    // 夏：深邃翠荫 ↔ 蓬勃叶绿 ↔ 透光青金叶梢
    vec3 summerCol = mix(vec3(0.13, 0.36, 0.26), vec3(0.28, 0.60, 0.36), smoothstep(0.15, 0.62, leafHue));
    summerCol = mix(summerCol, vec3(0.54, 0.78, 0.44), smoothstep(0.64, 0.96, leafHue));

    // 秋：京都深绯枫红 → 炽烈朱丹 → 温暖琥珀银杏鎏金（红黄交织）
    vec3 autumnCol = mix(vec3(0.60, 0.11, 0.14), vec3(0.86, 0.26, 0.15), smoothstep(0.12, 0.48, leafHue));
    autumnCol = mix(autumnCol, vec3(0.95, 0.56, 0.18), smoothstep(0.46, 0.74, leafHue));
    autumnCol = mix(autumnCol, vec3(0.97, 0.77, 0.24), smoothstep(0.72, 0.96, leafHue));

    vec3 winterStub = vec3(0.76, 0.84, 0.94);

    vec3 leafCol = springCol * sp + summerCol * su + autumnCol * au + winterStub * wi;

    // 3. 24 小时真实天光响应（火烧云逆光染金、夜间沉入静谧月色剪影、绝不在暗夜里刺眼荧光）
    if (fireWeight > 0.01) {
        vec3 sunsetLeaf = mix(leafCol * vec3(0.92, 0.72, 0.68), vec3(1.00, 0.64, 0.26), 0.36 * leafHue);
        leafCol = mix(leafCol, sunsetLeaf, fireWeight * 0.75);
    }
    if (nightVis > 0.01) {
        // 夜间树影保留极淡本色记忆，整体沉入深蓝夜色剪影，外梢受微弱月光轻抚
        vec3 nightTint = u_dark > 0.5 ? vec3(0.06, 0.10, 0.19) : vec3(0.20, 0.28, 0.44);
        vec3 nocturnalLeaf = mix(nightTint, leafCol * (u_dark > 0.5 ? 0.24 : 0.46) + nightTint * 0.65, 0.45 + 0.35 * leafHue);
        leafCol = mix(leafCol, nocturnalLeaf, smoothstep(0.05, 0.85, nightVis));
    }
    if (u_dark > 0.5 && dayVis > 0.01) {
        // 深色模式白昼略微收敛明度，保证主页暗色玻璃层次克制优雅
        leafCol *= mix(0.68, 0.82, fireWeight);
    }

    // 4. 枝叶前后层次合成（叶片轻覆于枝干前，但保留枝条穿插可见）
    float coverA = clamp(woodA + leafA * (1.0 - woodA * 0.25), 0.0, 1.0);
    float leafFront = leafA / max(0.001, leafA + woodA * 0.65);
    vec3 treeCol = mix(barkCol, leafCol, leafFront);

    // 5. 镜湖水面倒影融合（融入轻微水面反射透射与波纹柔和虚化，而非贴纸硬盖）
    float edgeFade = smoothstep(0.99, 0.82, max(treeUv.x, treeUv.y));
    float reflOpacity = mix(0.80, 0.65, clamp(waveEnergy * 0.9, 0.0, 1.0)) * (u_dark > 0.5 ? 0.88 : 0.80);
    // 树影与湖水微融（带一点深湖水底色，极具临水照影通透感）
    vec3 reflectedTree = mix(treeCol, mix(baseWater, u_deepWater, 0.35), 0.16);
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

    // 1. 交互式点击二维波动法线（仅波纹活跃时采样）
    vec2 nWave = vec2(0.0);
    float hC = 0.0;
    float waveEnergy = 0.0;

    if (u_waveActive > 0.5) {
        vec2 tx = vec2(u_texel.x, 0.0);
        vec2 ty = vec2(0.0, u_texel.y);
        vec4 sC = texture2D(u_waveTex, v_uv);
        nWave = (
            decodeWaveSlope(sC.rg) * 0.26 +
            decodeWaveSlope(texture2D(u_waveTex, v_uv - tx).rg) * 0.125 +
            decodeWaveSlope(texture2D(u_waveTex, v_uv + tx).rg) * 0.125 +
            decodeWaveSlope(texture2D(u_waveTex, v_uv - ty).rg) * 0.125 +
            decodeWaveSlope(texture2D(u_waveTex, v_uv + ty).rg) * 0.125 +
            decodeWaveSlope(texture2D(u_waveTex, v_uv - tx - ty).rg) * 0.06 +
            decodeWaveSlope(texture2D(u_waveTex, v_uv + tx - ty).rg) * 0.06 +
            decodeWaveSlope(texture2D(u_waveTex, v_uv - tx + ty).rg) * 0.06 +
            decodeWaveSlope(texture2D(u_waveTex, v_uv + tx + ty).rg) * 0.06
        );
        hC = (sC.b * 255.0 - 128.0) / 127.0;
        waveEnergy = clamp(length(nWave) * 3.0 + abs(hC) * 1.1, 0.0, 1.0);
    }

    // 2. 物理统一的自然湖风微浪场（猫爪阵风区真实倾斜水面法线，既是可见水波也是反光来源）
    vec2 windGrad;
    float gust;
    float windSlopeMag;
    evalLakeWindWaves(v_uv, aspect, windGrad, gust, windSlopeMag);

    vec2 capRipple = vec2(0.0);
    if (waveEnergy > 0.03) {
        vec2 capUv = vec2(v_uv.x * aspect, v_uv.y) * 2.0 - u_breezeTime.xy;
        float c1 = texture2D(u_noiseTex, capUv).a - 0.5;
        float c2 = texture2D(u_noiseTex, capUv * 1.7 + vec2(0.31, 0.17)).a - 0.5;
        capRipple = vec2(c1, c2) * 0.022 * waveEnergy;
    }

    // 唯一统一的物理水面梯度与三维法线 N
    vec2 nTotal = nWave + windGrad + capRipple;
    float totalSlope = length(nTotal);

    float camY = mix(-0.24, -0.82, pow(max(v_uv.y, 0.0001), 0.95));
    vec3 I = normalize(vec3((v_uv.x - 0.5) * aspect * 0.68, camY, 1.0));
    vec3 V = -I;
    vec3 N0 = vec3(0.0, 1.0, 0.0);
    vec3 N = normalize(vec3(nTotal.x * 0.96, 1.0, -nTotal.y * 0.96));

    // 3. 物理镜面反射定律 R = reflect(I, N)：天穹、体积云、柔光月轮/日轮全部经由同一真实水面法线反射！
    vec3 R = reflect(I, N);
    float topScreenMist = smoothstep(0.11, 0.0, v_uv.y) * 0.45;
    vec3 reflected = traceSkyDome(R, topScreenMist);

    // 4. 左上角四季临水悬枝树影（同样受统一法线 nTotal 物理折断与荡漾）
    reflected = compositeTreeReflection(reflected, v_uv, aspect, nTotal, clamp(waveEnergy + gust * 0.35, 0.0, 1.0));

    // 5. 物理菲涅尔波面明暗（让阵风微浪与点击水波的每一道小波谷/波峰肉眼真实可见，绝不“无波却有光”）
    float cosCalm = clamp(dot(V, N0), 0.0, 1.0);
    float cosWave = clamp(dot(V, N), 0.0, 1.0);
    float slopeDelta = cosWave - cosCalm;

    // 迎视波面（slopeDelta > 0）透出深湖水色；背视波面（slopeDelta < 0）掠射天空略亮，清晰勾勒出细密水波立体感
    float waterReveal = clamp(slopeDelta * 2.10 + max(0.0, -hC) * 0.14, 0.0, 0.44) * clamp(waveEnergy + gust * 0.72 + windSlopeMag * 3.5, 0.0, 1.0);
    vec3 col = mix(reflected, u_deepWater, waterReveal * (u_dark > 0.5 ? 0.68 : 0.40));
    float crestLift = clamp(-slopeDelta * 1.15, 0.0, 0.14) * clamp(waveEnergy + gust * 0.65, 0.0, 1.0);
    col += mix(u_midSky, u_horizon, 0.55) * crestLift * (u_dark > 0.5 ? 0.55 : 0.32);

    // 6. 严格与波面法线 N 物理耦合的镜面波光高光（仅在真实存在水波倾角的浪尖上触发！平水区严格为 0，并做柔光压缩防过曝）
    float rippleActive = smoothstep(0.010, 0.044, totalSlope);
    if (rippleActive > 0.004) {
        if (nightVis > 0.01) {
            vec2 mSkyXZ = u_moonDir.xz / (u_moonDir.y + 0.14) * 1.08;
            float moonSkyOpen = mix(0.22, 1.0, exp(-sampleCumulusShadow(mSkyXZ, 0.42, cloudCover) * 2.15));

            vec3 Hmoon = normalize(u_moonDir + V);
            float ndh = max(dot(N, Hmoon), 0.0);
            float specTight = pow(max(ndh, 0.0001), 460.0);
            float specBroad = pow(max(ndh, 0.0001), 105.0);
            float rawGlint = (specTight * 1.05 + specBroad * 0.30) * rippleActive * smoothstep(0.04, 0.42, nightVis) * moonPower * moonSkyOpen;
            float moonGlint = rawGlint / (1.0 + rawGlint * 0.60);

            vec3 moonCol = mix(vec3(0.78, 0.88, 0.99), vec3(1.00, 0.96, 0.86), clamp(specTight * 2.2, 0.0, 1.0));
            col += moonCol * moonGlint * (u_dark > 0.5 ? 0.95 : 0.56);
        }

        if (dayVis > 0.01) {
            vec2 sSkyXZ = u_sunDir.xz / (u_sunDir.y + 0.14) * 1.08;
            float sunSkyOpen = mix(0.25, 1.0, exp(-sampleCumulusShadow(sSkyXZ, 0.42, cloudCover) * 2.0));
            float goldenStr = clamp((sunGlow - 0.14) * 1.35 + fireWeight * 0.55, 0.0, 1.0) * dayVis;

            if (goldenStr > 0.01) {
                vec3 Hsun = normalize(u_sunDir + V);
                float ndh = max(dot(N, Hsun), 0.0);
                float specTight = pow(max(ndh, 0.0001), 380.0);
                float specBroad = pow(max(ndh, 0.0001), 84.0);
                float rawGlint = (specTight * 1.15 + specBroad * 0.32) * rippleActive * goldenStr * sunSkyOpen;
                float sunGlint = rawGlint / (1.0 + rawGlint * 0.58);

                vec3 sunCol = mix(u_sunTint, vec3(1.00, 0.94, 0.72), clamp(specTight * 2.0 + 0.25, 0.0, 1.0));
                col += sunCol * sunGlint * (u_dark > 0.5 ? 1.02 : 0.62);
            }
        }
    }

    // 7. 点击激起陡波锋时的清透天空高光
    if (waveEnergy > 0.01) {
        vec3 Hsky = normalize(vec3(-0.348, 0.816, 0.458) + V);
        float ridgeSpec = pow(max(dot(N, Hsky), 0.0001), 140.0) * waveEnergy;
        col += vec3(1.0, 0.996, 0.99) * ridgeSpec * (u_dark > 0.5 ? 0.32 : 0.22);
    }

    // 8. 寒冬四角极轻霜镜晕
    if (u_seasonFx.w > 0.01) {
        vec2 edgeD = (v_uv - 0.5) * vec2(1.9, 1.9);
        float cornerFrost = smoothstep(0.62, 1.28, length(edgeD)) * u_seasonFx.w;
        vec3 frostCol = u_dark > 0.5 ? vec3(0.46, 0.70, 0.96) : vec3(0.95, 0.985, 1.00);
        col = mix(col, frostCol, cornerFrost * (u_dark > 0.5 ? 0.14 : 0.24));
    }

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;
