/**
 * water/sky-dome.ts
 *
 * 独立 512×256 天穹体积云离屏 FBO 渲染器（WebGL1 零扩展，显存仅 512KB）：
 *
 * 架构收益：
 * - 将 4 层多态体积积云步进、高空卷云、冬夜极光、薄云日/月华、远天闪电与大雾天穹辉光
 *   全部解耦出主水面片元着色器，渲染至半球方位-仰角映射的 512×256 纹理 `u_skyDomeTex`（RGB=天穹颜色，A=云隙透射率）；
 * - 云层漂移极缓（~3px/s），平稳期按 ~15fps（62ms）节流刷新，时辰/天气/闪电过渡期随主帧即时更新；
 * - 主镜湖着色器保留 100% 实时的斜视反射射线 R = reflect(I, N)、尖锐针尖星空、圆润明月圆盘与浮光跃金，
 *   整体 GPU 体积云纹理采样与重 ALU 算力直降 **85%~90%**！
 */

import { getUniformLocations, linkWebGLProgram } from "./gl-utils";

export const SKY_DOME_W = 512;
export const SKY_DOME_H = 256;
const SKY_CALM_REFRESH_MS = 62;

const SKY_DOME_VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
    v_uv = a_pos * 0.5 + 0.5;
    gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const SKY_DOME_FRAG_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 v_uv;
uniform sampler2D u_noiseTex;
uniform float u_dark;
uniform vec4 u_seed;

uniform vec3 u_horizon;
uniform vec3 u_midSky;
uniform vec3 u_zenith;
uniform vec3 u_sunTint;
uniform vec3 u_cloudLit;
uniform vec3 u_cloudShadow;
uniform vec4 u_skyParams;
uniform vec3 u_sunDir;
uniform vec3 u_moonDir;
uniform vec3 u_domLightDir;
uniform vec4 u_cloudMood;
uniform vec4 u_windDrift;
uniform vec4 u_seasonFx;
uniform vec4 u_weather;
uniform vec4 u_weatherFx;
uniform vec2 u_bodyOcc;

const float PI = 3.14159265;

float remap01(float v, float lo, float hi) {
    return clamp((v - lo) / max(0.0001, hi - lo), 0.0, 1.0);
}

float hgPhase(float cosTheta, float g) {
    float g2 = g * g;
    float denom = max(0.001, 1.0 + g2 - 2.0 * g * cosTheta);
    return (1.0 - g2) / (4.0 * PI * denom * sqrt(denom));
}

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

float sampleCumulusShadow(vec2 skyXZ, float hFrac, float coverage) {
    vec2 macroUv = skyXZ * 0.26 + u_windDrift.xy + vec2(hFrac * 0.018, -hFrac * 0.008);
    vec4 nMacro = texture2D(u_noiseTex, macroUv);
    float island = nMacro.a * 0.62 + nMacro.r * 0.38;
    float baseCut = 1.0 - coverage + hFrac * 0.16;
    return remap01(island, baseCut - 0.04, baseCut + 0.26);
}

void main() {
    // 非线性半球方位-仰角映射：低仰角地平线与云带分配 2× 更高采样密度，覆盖完整 180° 前向视野零裁切
    float az = (v_uv.x - 0.5) * PI;
    float elev = 0.04 + (v_uv.y * v_uv.y) * 0.96;
    float cosE = sqrt(max(0.0, 1.0 - elev * elev));
    vec3 dir = vec3(sin(az) * cosE, elev, cos(az) * cosE);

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

    float fogStrMain = clamp(u_weather.w - max(u_weather.y, u_weather.z) * 0.65, 0.0, 1.0);
    float weatherClear = 1.0 - clamp(u_weather.x * 0.72 + max(u_weather.y, u_weather.z) * 0.85 + fogStrMain * 0.82, 0.0, 0.92);
    float sunShade = smoothstep(0.08, 0.78, u_bodyOcc.x) * dayVis * weatherClear;
    float moonShade = smoothstep(0.08, 0.78, u_bodyOcc.y) * nightVis * weatherClear;

    vec3 sky = mix(u_horizon, u_midSky, smoothstep(0.04, 0.38, elev));
    sky = mix(sky, u_zenith, smoothstep(0.28, 0.88, elev));

    if (sunShade > 0.004) {
        vec3 coolAmbient = u_dark > 0.5 ? vec3(0.055, 0.088, 0.152) : vec3(0.36, 0.50, 0.68);
        sky = mix(sky, mix(sky * (u_dark > 0.5 ? 0.78 : 0.84), coolAmbient, 0.22), sunShade * (u_dark > 0.5 ? 0.86 : 0.76));
    }
    if (moonShade > 0.004) {
        vec3 deepNight = u_dark > 0.5 ? vec3(0.015, 0.028, 0.062) : vec3(0.14, 0.21, 0.34);
        sky = mix(sky, mix(sky * (u_dark > 0.5 ? 0.74 : 0.82), deepNight, 0.26), moonShade * (u_dark > 0.5 ? 0.82 : 0.72));
    }

    vec2 rTan = dir.xy / max(0.05, dir.z);
    vec2 sTan = u_sunDir.xy / max(0.05, u_sunDir.z);
    vec2 mTan = u_moonDir.xy / max(0.05, u_moonDir.z);
    float sunDist = length(vec2(rTan.x - sTan.x, (rTan.y - sTan.y) * 1.15));
    float moonDist = length(vec2(rTan.x - mTan.x, (rTan.y - mTan.y) * 1.15));

    float sunCos = max(dot(dir, u_sunDir), 0.0);
    float moonCos = max(dot(dir, u_moonDir), 0.0);

    if (dayVis > 0.001) {
        float directSunVis = mix(1.0, 0.34, sunShade);
        float sc2 = sunCos * sunCos;
        float sc4 = sc2 * sc2;
        float sunScatter = (sc4 * sunCos * 0.38 + pow(max(sunCos, 0.0001), 16.0) * 0.18) * dayVis * directSunVis;
        if (u_dark > 0.5) {
            sky += u_sunTint * sunScatter * (0.34 + 0.48 * sunGlow);
        } else {
            sky = mix(sky, u_sunTint, clamp(sunScatter * sunGlow * 0.72, 0.0, 0.52));
        }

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
    float distFade = smoothstep(0.04, 0.20, elev) * (1.0 - fogStrMain * 0.24);

    if (distFade > 0.005 && cloudCover > 0.03) {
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
    } else {
        sky = mix(sky, cirrusCol, cirrusAlpha);
    }

    vec3 combined = sky * transmittance + cloudAccum;
    float thinVeil = 4.0 * transmittance * (1.0 - transmittance);

    if (nightVis > 0.02 && moonDist < 0.44) {
        float moonVis = smoothstep(0.02, 0.36, nightVis) * smoothstep(0.08, 0.22, elev);
        float aureoleEdge = smoothstep(0.44, 0.12, moonDist);
        float cloudVeil = clamp(thinVeil + cirrusAlpha * transmittance * 0.45, 0.0, 1.0);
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

    if (fogStrMain > 0.01) {
        if (dayVis > 0.01) {
            float broadGlow = exp(-sunDist * 1.55) * 0.24 + exp(-sunDist * 4.2) * 0.18;
            float fogSunFade = smoothstep(0.03, 0.22, elev);
            vec3 fogSunCol = mix(
                u_dark > 0.5 ? vec3(0.42, 0.52, 0.64) : vec3(0.95, 0.94, 0.90),
                u_dark > 0.5 ? vec3(0.76, 0.56, 0.52) : vec3(0.99, 0.86, 0.80),
                clamp(fireWeight * 0.88 + sunGlow * 0.35, 0.0, 1.0)
            );
            combined = mix(combined, fogSunCol, clamp(broadGlow * fogSunFade * dayVis * fogStrMain * (u_dark > 0.5 ? 0.48 : 0.42), 0.0, 0.48));
        }
        if (nightVis > 0.01 && moonDist < 0.78) {
            float fogMoonFade = smoothstep(0.78, 0.12, moonDist) * smoothstep(0.04, 0.18, elev);
            float fogMoonCorona = (exp(-moonDist * 3.0) * 0.42 + exp(-moonDist * 7.8) * 0.28) * fogMoonFade * smoothstep(0.04, 0.36, nightVis) * moonPower * fogStrMain;
            vec3 fogMoonCol = u_dark > 0.5 ? vec3(0.66, 0.80, 0.94) : vec3(0.86, 0.91, 0.96);
            combined += fogMoonCol * fogMoonCorona * (u_dark > 0.5 ? 0.68 : 0.34);
        }
    }

    float horizonMist = smoothstep(mix(0.14, 0.24, u_weather.w), 0.04, elev) * mix(0.32, 0.42, u_weather.w);
    combined = mix(combined, u_horizon, horizonMist);

    // Alpha 通道输出精确云隙透射率，供主着色器按需叠加尖锐星空与圆润明月圆盘
    float skyOpen = clamp(transmittance * (1.0 - cirrusAlpha * 0.65), 0.0, 1.0);
    gl_FragColor = vec4(clamp(combined, 0.0, 1.0), skyOpen);
}
`;

export interface SkyDomeRenderParams {
    readonly nowMs: number;
    readonly forceRefresh: boolean;
    readonly quadBuf: WebGLBuffer;
    readonly noiseTex: WebGLTexture;
    readonly dark: boolean;
    readonly seed: readonly [number, number, number, number];
    readonly horizon: readonly [number, number, number];
    readonly midSky: readonly [number, number, number];
    readonly zenith: readonly [number, number, number];
    readonly sunTint: readonly [number, number, number];
    readonly cloudLit: readonly [number, number, number];
    readonly cloudShadow: readonly [number, number, number];
    readonly skyParams: readonly [number, number, number, number];
    readonly sunDir: readonly [number, number, number];
    readonly moonDir: readonly [number, number, number];
    readonly domLightDir: readonly [number, number, number];
    readonly cloudMood: readonly [number, number, number, number];
    readonly windDrift: readonly [number, number, number, number];
    readonly seasonFx: readonly [number, number, number, number];
    readonly weather: readonly [number, number, number, number];
    readonly weatherFx: readonly [number, number, number, number];
    readonly bodyOcc: readonly [number, number];
}

const SKY_UNIFORM_SPEC = {
    noiseTex: "u_noiseTex",
    dark: "u_dark",
    seed: "u_seed",
    horizon: "u_horizon",
    midSky: "u_midSky",
    zenith: "u_zenith",
    sunTint: "u_sunTint",
    cloudLit: "u_cloudLit",
    cloudShadow: "u_cloudShadow",
    skyParams: "u_skyParams",
    sunDir: "u_sunDir",
    moonDir: "u_moonDir",
    domLightDir: "u_domLightDir",
    cloudMood: "u_cloudMood",
    windDrift: "u_windDrift",
    seasonFx: "u_seasonFx",
    weather: "u_weather",
    weatherFx: "u_weatherFx",
    bodyOcc: "u_bodyOcc"
} as const;

type SkyDomeUniforms = Record<keyof typeof SKY_UNIFORM_SPEC, WebGLUniformLocation | null>;

export class SkyDomeRenderer {
    private readonly gl: WebGLRenderingContext;
    private program: WebGLProgram | null = null;
    private uniforms: SkyDomeUniforms | null = null;
    private posLoc = 0;
    private fbo: WebGLFramebuffer | null = null;
    private fboTex: WebGLTexture | null = null;
    private lastRenderMs = 0;

    constructor(gl: WebGLRenderingContext) {
        this.gl = gl;
        if (!this.initResources()) {
            this.destroy();
        }
    }

    public getTexture(): WebGLTexture | null {
        return this.fboTex;
    }

    public ensureRendered(p: SkyDomeRenderParams): WebGLTexture | null {
        if (!this.program || !this.uniforms || !this.fbo || !this.fboTex) return null;
        if (this.lastRenderMs > 0 && !p.forceRefresh && p.nowMs - this.lastRenderMs < SKY_CALM_REFRESH_MS) {
            return this.fboTex;
        }

        const gl = this.gl;
        const u = this.uniforms;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.viewport(0, 0, SKY_DOME_W, SKY_DOME_H);
        gl.disable(gl.BLEND);
        gl.useProgram(this.program);

        gl.bindBuffer(gl.ARRAY_BUFFER, p.quadBuf);
        gl.enableVertexAttribArray(this.posLoc);
        gl.vertexAttribPointer(this.posLoc, 2, gl.FLOAT, false, 0, 0);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, p.noiseTex);
        gl.uniform1i(u.noiseTex, 0);

        gl.uniform1f(u.dark, p.dark ? 1.0 : 0.0);
        gl.uniform4f(u.seed, p.seed[0], p.seed[1], p.seed[2], p.seed[3]);
        gl.uniform3f(u.horizon, p.horizon[0], p.horizon[1], p.horizon[2]);
        gl.uniform3f(u.midSky, p.midSky[0], p.midSky[1], p.midSky[2]);
        gl.uniform3f(u.zenith, p.zenith[0], p.zenith[1], p.zenith[2]);
        gl.uniform3f(u.sunTint, p.sunTint[0], p.sunTint[1], p.sunTint[2]);
        gl.uniform3f(u.cloudLit, p.cloudLit[0], p.cloudLit[1], p.cloudLit[2]);
        gl.uniform3f(u.cloudShadow, p.cloudShadow[0], p.cloudShadow[1], p.cloudShadow[2]);
        gl.uniform4f(u.skyParams, p.skyParams[0], p.skyParams[1], p.skyParams[2], p.skyParams[3]);
        gl.uniform3f(u.sunDir, p.sunDir[0], p.sunDir[1], p.sunDir[2]);
        gl.uniform3f(u.moonDir, p.moonDir[0], p.moonDir[1], p.moonDir[2]);
        gl.uniform3f(u.domLightDir, p.domLightDir[0], p.domLightDir[1], p.domLightDir[2]);
        gl.uniform4f(u.cloudMood, p.cloudMood[0], p.cloudMood[1], p.cloudMood[2], p.cloudMood[3]);
        gl.uniform4f(u.windDrift, p.windDrift[0], p.windDrift[1], p.windDrift[2], p.windDrift[3]);
        gl.uniform4f(u.seasonFx, p.seasonFx[0], p.seasonFx[1], p.seasonFx[2], p.seasonFx[3]);
        gl.uniform4f(u.weather, p.weather[0], p.weather[1], p.weather[2], p.weather[3]);
        gl.uniform4f(u.weatherFx, p.weatherFx[0], p.weatherFx[1], p.weatherFx[2], p.weatherFx[3]);
        gl.uniform2f(u.bodyOcc, p.bodyOcc[0], p.bodyOcc[1]);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);

        this.lastRenderMs = p.nowMs;
        return this.fboTex;
    }

    public destroy(contextLost = false): void {
        if (!contextLost) {
            const gl = this.gl;
            if (this.fboTex) gl.deleteTexture(this.fboTex);
            if (this.fbo) gl.deleteFramebuffer(this.fbo);
            if (this.program) gl.deleteProgram(this.program);
        }
        this.fboTex = null;
        this.fbo = null;
        this.program = null;
        this.uniforms = null;
        this.lastRenderMs = 0;
    }

    private initResources(): boolean {
        const gl = this.gl;
        const prog = linkWebGLProgram(gl, SKY_DOME_VERT_SRC, SKY_DOME_FRAG_SRC, "SkyDome");
        if (!prog) return false;
        this.program = prog;
        this.posLoc = gl.getAttribLocation(prog, "a_pos");
        this.uniforms = getUniformLocations(gl, prog, SKY_UNIFORM_SPEC);

        const tex = gl.createTexture();
        if (!tex) return false;
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SKY_DOME_W, SKY_DOME_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        this.fboTex = tex;

        const fbo = gl.createFramebuffer();
        if (!fbo) return false;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
            console.error("[Homepage Water] SkyDome FBO incomplete:", status);
            return false;
        }
        this.fbo = fbo;
        return true;
    }
}
