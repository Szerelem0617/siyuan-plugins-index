/**
 * water-canvas.ts
 *
 * IndexOS 主页 3A 级实时镜湖映天水面引擎（纯 WebGL1 + 预烘焙无缝 Perlin-Worley 噪声图集 + 8 邻域波动 PDE，零外部依赖）：
 * - 3A 雕塑感体积云：模块级一次性预烘焙 256×256 无缝 RGBA Perlin-Worley 噪声图集（0KB 磁盘体积，~6ms 内存构建），
 *   片元着色器基于 3D 镜面反射射线对云层厚板进行 4 层体积步进 + Perlin 气流扭曲 + 细绒边缘侵蚀 + 单步太阳自阴影 +
 *   Beer-Powder 褶皱立体感 + Henyey-Greenstein 银/金亮边，呈现独立蓬松的积云群落与高空丝状卷云；
 * - 真实 3D 光学水波扰动：以反射定律 R = reflect(I, N) 直接偏折倒影射线投影至 3D 云穹，
 *   叠加波面倾角驱动的物理菲涅尔透射（波谷透出深湖水色、波峰澄澈镜面）与日/月液面碎光；
 * - 极致低功耗架构：全部像素不变的天空调色/天体轨道/风速相位均在 CPU 计算为 Uniform（杜绝长时运行浮点漂移），
 *   平静态跳过全部 9 次水波纹理采样并降频至 ~30fps，波纹态以 texSubImage2D 零分配热更，完整支持 webglcontextlost 恢复；
 * - 左下角 24 小时时间滑块：支持 00:00–24:00 实时拖拽预览与一键恢复系统实时时间。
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
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 v_uv;
uniform sampler2D u_waveTex;
uniform sampler2D u_noiseTex;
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
// xy = 云层平滑漂移（已 fract 包裹）, zw = 高空卷云漂移（已 fract 包裹）
uniform vec4 u_windDrift;
// xy = 阵风团偏移（已 fract 包裹）, z = 阵风波相位（0..2PI）, w = 星光闪烁时间（已周期包裹）
uniform vec4 u_breezeTime;

const float PI = 3.14159265;

vec2 decodeWaveSlope(vec2 enc) {
    vec2 s = enc * 2.0 - 1.0;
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

// Henyey-Greenstein 前向散射相函数（无 pow(x,1.5)，用 denom * sqrt(denom) 提速且无 NaN 风险）
float hgPhase(float cosTheta, float g) {
    float g2 = g * g;
    float denom = max(0.001, 1.0 + g2 - 2.0 * g * cosTheta);
    return (1.0 - g2) / (4.0 * PI * denom * sqrt(denom));
}

// 稀疏清晰的夜间星河倒影（位于 3D 云层之后，随波纹折断并被流云真实遮挡）
float starLayer(vec2 dir, float scale, float cut, float t) {
    vec2 gv = dir * scale;
    vec2 id = floor(gv);
    vec2 f = fract(gv) - 0.5;
    vec2 rnd = hash22(id + u_seed.xy * 19.0);
    float exist = step(cut, rnd.x);
    vec2 pos = (rnd - 0.5) * 0.68;
    float dist = length(f - pos);
    float core = smoothstep(0.085, 0.010, dist);
    float twinkle = 0.60 + 0.40 * sin(t * (1.4 + rnd.y * 2.6) + rnd.x * 47.0);
    return exist * core * twinkle;
}

// 3D 雕塑感积云场（Perlin 气流领域扭曲 + 平滑 Worley 菜花蓬松团块 + 羽状细绒侵蚀）
// 返回 x = 清晰云体密度, y = 内部蓬松立体起伏
vec2 sampleCumulusField(vec2 skyXZ, float hFrac, float coverage) {
    vec2 wind = u_windDrift.xy;

    // 1. 宏观连续 Perlin 云区 + 柔和气流扭曲（彻底打碎任何周期性细胞感，呈现自然散落的独立云团）
    vec2 macroUv = skyXZ * 0.27 + wind + vec2(hFrac * 0.014, 0.0);
    vec4 nMacro = texture2D(u_noiseTex, macroUv);
    vec2 flowWarp = vec2(nMacro.a - 0.5, nMacro.r - 0.5) * 0.30;

    // 2. 经气流扭曲的平滑 Worley 蓬松云朵主体
    vec2 billowUv = (skyXZ + flowWarp) * 0.62 + wind * 1.35 + vec2(hFrac * 0.026, -hFrac * 0.014);
    vec4 nBillow = texture2D(u_noiseTex, billowUv);

    float island = nMacro.a * 0.54 + nMacro.r * 0.24 + nBillow.g * 0.22;
    float baseCut = 1.0 - coverage + hFrac * 0.14;
    float baseShape = remap01(island, baseCut - 0.06, baseCut + 0.23);
    if (baseShape <= 0.002) return vec2(0.0);

    // 3. 高频细绒侵蚀云朵边缘（雕出蓬松棉花绒边，清晰利落）
    vec2 erodeUv = (skyXZ + flowWarp * 0.65) * 1.62 + wind * 1.90 + vec2(-hFrac * 0.035, hFrac * 0.025);
    vec4 nErode = texture2D(u_noiseTex, erodeUv);
    float finePuff = nErode.b * 0.55 + nErode.a * 0.45;

    float edgeErode = (1.0 - finePuff) * mix(0.40, 0.20, hFrac) * (1.0 - baseShape * 0.62);
    float sculpted = remap01(baseShape - edgeErode, 0.05, 0.52);
    float relief = clamp(nBillow.g * 0.45 + nBillow.a * 0.25 + finePuff * 0.30, 0.0, 1.0);
    return vec2(sculpted, relief);
}

// 1-tap 粗粒度太阳方向云体自阴影（比完整 3-tap 省 8 次纹理读取，且云影过渡更柔和自然）
float sampleCumulusShadow(vec2 skyXZ, float hFrac, float coverage) {
    vec2 macroUv = skyXZ * 0.27 + u_windDrift.xy + vec2(hFrac * 0.014, 0.0);
    vec4 nMacro = texture2D(u_noiseTex, macroUv);
    float island = nMacro.a * 0.62 + nMacro.r * 0.38;
    float baseCut = 1.0 - coverage + hFrac * 0.14;
    return remap01(island, baseCut - 0.04, baseCut + 0.26);
}

// 自然“猫爪阵风”（Cat's-paw）毛细微风法线：无风处呈澄澈镜湖，阵风区掀起柔和横向湖面微漪
void evalCatPawBreeze(vec2 uv, float aspect, out vec2 breezeGrad, out float gust) {
    vec2 wp = vec2(uv.x * aspect, uv.y);
    vec2 gustUv = wp * 0.34 - u_breezeTime.xy + u_seed.xy * 1.9;
    float gustWarp = texture2D(u_noiseTex, gustUv * 0.60 + u_breezeTime.xy * 0.25).a;
    float gustField = texture2D(u_noiseTex, gustUv + vec2(gustWarp * 0.22, -gustWarp * 0.12)).a;
    gust = smoothstep(0.48, 0.80, gustField) * smoothstep(0.14, 0.52, uv.y);

    float ph = u_breezeTime.z;
    // 偏向湖面横向传播的微风波，掠过云影时漾出自然的水平丝纹轻颤
    float w1 = sin(dot(wp, vec2(16.0, 38.0)) - ph * 1.0 + u_seed.x * 6.28);
    float w2 = sin(dot(wp, vec2(-12.0, 48.0)) - ph * 1.0 + u_seed.y * 6.28);
    float w3 = sin(dot(wp, vec2(28.0, 62.0)) - ph * 2.0 + u_seed.z * 6.28);
    float w4 = sin(dot(wp, vec2(-22.0, -34.0)) - ph * 1.0 + u_seed.w * 6.28);

    float amp = 0.00125 * (0.04 + 0.96 * gust);
    breezeGrad = (
        vec2(16.0, 38.0) * w1 * 0.36 +
        vec2(-12.0, 48.0) * w2 * 0.30 +
        vec2(28.0, 62.0) * w3 * 0.20 +
        vec2(-22.0, -34.0) * w4 * 0.14
    ) * amp;
}

// 给定 3D 反射射线 R，渲染完整 3D 天穹 + 精致克制天体 + 云隙星河 + 高空卷云 + 4 层雕塑积云
vec3 traceSkyDome(vec3 R, float topScreenMist) {
    float sunGlow = u_skyParams.x;
    float cloudCover = u_skyParams.y;
    float dayVis = u_skyParams.z;
    float nightVis = u_skyParams.w;

    float belowHorizon = smoothstep(0.05, -0.08, R.y);
    vec3 dir = normalize(vec3(R.x, max(R.y, 0.040), R.z));
    float elev = clamp(dir.y, 0.0, 1.0);

    // 1. 清澈瑞利大气纵深渐变（近地平通透微亮 → 天顶湛蓝深邃）
    vec3 sky = mix(u_horizon, u_midSky, smoothstep(0.04, 0.38, elev));
    sky = mix(sky, u_zenith, smoothstep(0.28, 0.88, elev));

    // 精致克制的太阳/月亮大气散射与微小日/月轮（Uniform 门控，绝无大白斑与 pow(0) NaN 风险）
    float sunCos = max(dot(dir, u_sunDir), 0.0);
    float moonCos = max(dot(dir, u_moonDir), 0.0);

    if (dayVis > 0.001) {
        float sc2 = sunCos * sunCos;
        float sc4 = sc2 * sc2;
        float sunScatter = (sc4 * sunCos * 0.44 + pow(max(sunCos, 0.0001), 24.0) * 0.28) * dayVis;
        if (u_dark > 0.5) {
            sky += u_sunTint * sunScatter * (0.32 + 0.44 * sunGlow);
        } else {
            sky = mix(sky, u_sunTint, clamp(sunScatter * sunGlow * 0.78, 0.0, 0.56));
        }
    }
    if (nightVis > 0.001) {
        float mc2 = moonCos * moonCos;
        float mc4 = mc2 * mc2;
        float mc8 = mc4 * mc4;
        float moonScatter = (mc8 * 0.30 + pow(max(moonCos, 0.0001), 44.0) * 0.24) * nightVis;
        if (u_dark > 0.5) {
            sky += u_sunTint * moonScatter * (0.30 + 0.36 * sunGlow);
        } else {
            sky = mix(sky, u_sunTint, clamp(moonScatter * sunGlow * 0.52, 0.0, 0.38));
        }
    }

    // 2. 高空丝状卷云（精致拉长云丝，风速稍快，丰富高空层次）
    vec2 cirrusXZ = dir.xz / (dir.y + 0.16);
    vec2 cirrusUv = cirrusXZ * vec2(0.16, 0.46) + u_windDrift.zw + u_seed.zw * 2.9;
    float cWarp = texture2D(u_noiseTex, cirrusUv * 0.55).a;
    float cirrusRaw = texture2D(u_noiseTex, cirrusUv + vec2(cWarp * 0.22, -cWarp * 0.07)).a;
    float cirrusFine = texture2D(u_noiseTex, cirrusUv * 2.5 + vec2(0.4, -0.2)).b;
    float cirrusMask = smoothstep(0.60, 0.84, cirrusRaw * 0.70 + cirrusFine * 0.30) * smoothstep(0.06, 0.24, elev);
    sky = mix(sky, mix(u_cloudLit, u_sunTint, 0.20 * sunGlow), cirrusMask * (u_dark > 0.5 ? 0.24 : 0.34));

    // 3. 3D 雕塑感立体积云（4 层紧密步进 + 循环不变量外提）
    float domCos = dayVis >= 0.5 ? sunCos : moonCos;
    float phaseFwd = hgPhase(domCos, 0.62);
    float phaseBack = hgPhase(domCos, -0.22);
    float phaseTerm = clamp(mix(phaseBack, phaseFwd, 0.78) * 1.40, 0.20, 2.0);
    float phaseMul = 0.72 + 0.28 * phaseTerm;

    vec3 shadeCol = mix(u_cloudShadow, u_midSky, 0.14);
    vec3 brightCol = mix(u_cloudLit, u_sunTint, clamp(sunGlow * 0.36, 0.0, 0.45));
    vec3 rimCol = mix(u_sunTint, vec3(1.0), 0.42);
    float dc2 = domCos * domCos;
    float dc7 = dc2 * dc2 * dc2 * domCos;
    float sunEdgeGain = dc7 * (0.48 + 0.62 * sunGlow) * (u_dark > 0.5 ? 0.80 : 0.52);

    float invRy = 1.0 / (dir.y + 0.14);
    vec2 pBot = dir.xz * invRy * 1.00;
    vec2 pTop = dir.xz * invRy * 1.18;
    vec2 sunStepXZ = normalize(u_domLightDir.xz + vec2(0.0001, 0.0001)) * 0.14;

    float transmittance = 1.0;
    vec3 cloudAccum = vec3(0.0);
    float distFade = smoothstep(0.04, 0.22, elev);

    if (distFade > 0.005) {
        const int STEPS = 4;
        for (int i = 0; i < STEPS; i++) {
            float fi = (float(i) + 0.5) / float(STEPS);
            vec2 sliceXZ = mix(pBot, pTop, fi);
            vec2 cVal = sampleCumulusField(sliceXZ, fi, cloudCover);
            float dens = cVal.x;
            if (dens > 0.005) {
                float relief = cVal.y;
                float sunDens = sampleCumulusShadow(sliceXZ + sunStepXZ, min(0.95, fi + 0.24), cloudCover);
                float directShadow = exp(-sunDens * 2.25);
                float selfDiff = clamp((dens - sunDens) * 1.55 + 0.50, 0.0, 1.0);
                float powder = 1.0 - exp(-dens * 4.2);
                float lit = clamp((directShadow * 0.58 + selfDiff * 0.42) * mix(0.68, 1.20, powder) * phaseMul * (0.48 + 0.62 * fi), 0.0, 1.0);

                vec3 stepCol = mix(shadeCol, brightCol, smoothstep(0.08, 0.86, lit * 0.80 + relief * 0.28));

                float thinEdge = smoothstep(0.02, 0.32, dens) * (1.0 - smoothstep(0.32, 0.78, dens));
                stepCol += rimCol * (sunEdgeGain * thinEdge);

                float stepAlpha = (1.0 - exp(-dens * 1.80)) * distFade;
                cloudAccum += transmittance * stepCol * stepAlpha;
                transmittance *= (1.0 - stepAlpha);
                if (transmittance < 0.03) break;
            }
        }
    }

    // 4. 夜间星河倒影（严格位于云层之后，飘过的云按 transmittance 真实遮挡星光）
    if (nightVis > 0.02) {
        vec2 starProj = dir.xz / (dir.y + 0.36);
        float s1 = starLayer(starProj, 11.5, 0.908, u_breezeTime.w);
        float s2 = starLayer(starProj + vec2(3.7, 1.9), 22.0, 0.938, u_breezeTime.w * 1.25);
        float starVal = (s1 * 0.95 + s2 * 0.55) * nightVis * transmittance * smoothstep(0.08, 0.32, elev);
        vec3 starTint = mix(vec3(0.80, 0.90, 1.00), vec3(1.00, 0.92, 0.76), s2);
        sky += starTint * starVal * (u_dark > 0.5 ? 0.92 : 0.42);
    }

    vec3 combined = sky * transmittance + cloudAccum;
    float horizonMist = smoothstep(0.14, 0.04, elev) * 0.36;
    combined = mix(combined, u_horizon, horizonMist);
    combined = mix(combined, u_deepWater, belowHorizon * 0.42);

    if (u_dark < 0.5) {
        combined = mix(combined, mix(u_horizon, vec3(0.985, 0.992, 1.0), 0.62), topScreenMist);
    }
    return combined;
}

void main() {
    float aspect = u_resolution.x / max(1.0, u_resolution.y);
    float dayVis = u_skyParams.z;
    float nightVis = u_skyParams.w;

    // 仅在水波活跃时读取 9 点波面法线（平静态零分支跳过全部 9 次 u_waveTex 读取，节省 ~35% GPU 开销）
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
        hC = sC.b * 2.0 - 1.0;
        waveEnergy = clamp(length(nWave) * 3.0 + abs(hC) * 1.1, 0.0, 1.0);
    }

    // 叠加克制优雅的猫爪阵风毛细波法线
    vec2 breezeGrad;
    float gust;
    evalCatPawBreeze(v_uv, aspect, breezeGrad, gust);

    vec2 capRipple = vec2(0.0);
    if (waveEnergy > 0.03) {
        vec2 capUv = vec2(v_uv.x * aspect, v_uv.y) * 2.0 - u_breezeTime.xy;
        float c1 = texture2D(u_noiseTex, capUv).a - 0.5;
        float c2 = texture2D(u_noiseTex, capUv * 1.7 + vec2(0.31, 0.17)).a - 0.5;
        capRipple = vec2(c1, c2) * 0.020 * waveEnergy;
    }

    vec2 nTotal = nWave + breezeGrad + capRipple;

    // 真实 3D 观察射线 I（50mm 自然摄影镜头视野，杜绝边缘广角畸变）
    float camY = mix(-0.24, -0.82, pow(max(v_uv.y, 0.0001), 0.95));
    vec3 I = normalize(vec3((v_uv.x - 0.5) * aspect * 0.68, camY, 1.0));
    vec3 N0 = vec3(0.0, 1.0, 0.0);
    vec3 N = normalize(vec3(nTotal.x * 0.96, 1.0, -nTotal.y * 0.96));

    // 1. 物理镜面反射定律 R = reflect(I, N)：波峰与波谷剧烈弯折、拉伸并打碎水中雕塑云朵倒影
    vec3 R = reflect(I, N);
    float topScreenMist = smoothstep(0.11, 0.0, v_uv.y) * 0.45;
    vec3 reflected = traceSkyDome(R, topScreenMist);

    // 2. 波面倾角驱动的物理菲涅尔透射（波谷透出深湖水色、波峰澄澈镜面）
    float cosCalm = clamp(dot(-I, N0), 0.0, 1.0);
    float cosWave = clamp(dot(-I, N), 0.0, 1.0);
    float slopeDelta = cosWave - cosCalm;

    float waterReveal = clamp(slopeDelta * 1.55 + max(0.0, -hC) * 0.14, 0.0, 0.40) * clamp(waveEnergy + gust * 0.25, 0.0, 1.0);
    vec3 col = mix(reflected, u_deepWater, waterReveal * (u_dark > 0.5 ? 0.65 : 0.42));

    // 3. 太阳/月亮液面碎光（仅在波纹或猫爪阵风扰动处炸裂出晶莹水光）
    vec3 V = -I;
    float disturbed = clamp(waveEnergy * 1.4 + gust * 0.72, 0.0, 1.0);
    if (disturbed > 0.01) {
        if (dayVis > 0.001) {
            vec3 Hsun = normalize(u_sunDir + V);
            float sunGlint = pow(max(dot(N, Hsun), 0.0001), 240.0) * dayVis * disturbed;
            vec3 sunGlintCol = mix(u_sunTint, vec3(1.0, 0.99, 0.95), 0.62);
            col += sunGlintCol * sunGlint * (u_dark > 0.5 ? 1.05 : 0.76);
        }
        if (nightVis > 0.001) {
            vec3 Hmoon = normalize(u_moonDir + V);
            float moonGlint = pow(max(dot(N, Hmoon), 0.0001), 260.0) * nightVis * disturbed;
            col += vec3(0.90, 0.95, 1.00) * moonGlint * (u_dark > 0.5 ? 1.00 : 0.68);
        }
    }

    // 4. 极克制的清透液脊高光（只勾勒最陡波锋边缘，让扭曲的云影唱绝对主角）
    if (waveEnergy > 0.01) {
        vec3 Hsky = normalize(vec3(-0.348, 0.816, 0.458) + V);
        float ridgeSpec = pow(max(dot(N, Hsky), 0.0001), 140.0) * waveEnergy;
        float troughLift = clamp(max(0.0, -slopeDelta) * 0.22, 0.0, 0.14) * waveEnergy;
        col += vec3(1.0, 0.996, 0.99) * ridgeSpec * (u_dark > 0.5 ? 0.34 : 0.24);
        col += mix(u_cloudLit, vec3(1.0), 0.30) * troughLift;
    }

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

const NOISE_ATLAS_SIZE = 256;
const SIM_BASE_W = 256;
const WAVE_DAMPING = 0.974;
// Robin 阻尼边界：约保留 48% 反射振幅，1~2 次清晰反弹后优雅收束
const WALL_REFLECT = 0.76;
const BOUNDARY_DAMPING = 0.85;
const FIXED_DT = 1 / 60;
const SLEEP_ENERGY_THRESHOLD = 0.00032;
// 29ms 阈值避开 60Hz VSync 32.8ms 抖动拍频，稳定流畅 ~30fps
const CALM_FRAME_MS = 29;
const SCROLL_REBUILD_DEBOUNCE_MS = 120;

const SKY_BAR_CLASS = "indexos-home-sky-bar";

type Vec3 = readonly [number, number, number];

interface SkyKey {
    hour: number;
    horizon: Vec3;
    midSky: Vec3;
    zenith: Vec3;
    sunTint: Vec3;
    cloudLit: Vec3;
    cloudShadow: Vec3;
    deepWater: Vec3;
    sunGlow: number;
    cloudCover: number;
}

// 6 锚点 24 小时浅色通透镜湖调色盘（0:00 月宵 → 5:45 破晓 → 9:00 清晨 → 13:00 晴空 → 17:45 暮金 → 20:15 蓝调）
const LIGHT_SKY_KEYS: readonly SkyKey[] = [
    {
        hour: 0.0,
        horizon: [0.845, 0.900, 0.972], midSky: [0.585, 0.718, 0.896], zenith: [0.300, 0.460, 0.735],
        sunTint: [0.910, 0.945, 1.000], cloudLit: [0.970, 0.984, 1.000], cloudShadow: [0.495, 0.618, 0.810],
        deepWater: [0.145, 0.255, 0.475], sunGlow: 0.24, cloudCover: 0.41
    },
    {
        hour: 5.75,
        horizon: [0.996, 0.862, 0.778], midSky: [0.768, 0.805, 0.922], zenith: [0.388, 0.568, 0.828],
        sunTint: [1.000, 0.735, 0.485], cloudLit: [1.000, 0.940, 0.870], cloudShadow: [0.605, 0.635, 0.802],
        deepWater: [0.205, 0.335, 0.555], sunGlow: 0.46, cloudCover: 0.43
    },
    {
        hour: 9.0,
        horizon: [0.885, 0.950, 0.996], midSky: [0.580, 0.800, 0.968], zenith: [0.275, 0.568, 0.880],
        sunTint: [1.000, 0.955, 0.855], cloudLit: [1.000, 0.996, 0.985], cloudShadow: [0.585, 0.730, 0.885],
        deepWater: [0.135, 0.345, 0.595], sunGlow: 0.24, cloudCover: 0.42
    },
    {
        hour: 13.0,
        horizon: [0.870, 0.942, 0.996], midSky: [0.525, 0.768, 0.958], zenith: [0.228, 0.525, 0.858],
        sunTint: [0.965, 0.985, 1.000], cloudLit: [1.000, 1.000, 1.000], cloudShadow: [0.565, 0.720, 0.880],
        deepWater: [0.115, 0.315, 0.575], sunGlow: 0.18, cloudCover: 0.43
    },
    {
        hour: 17.75,
        horizon: [0.996, 0.825, 0.680], midSky: [0.785, 0.758, 0.852], zenith: [0.348, 0.518, 0.782],
        sunTint: [1.000, 0.625, 0.325], cloudLit: [1.000, 0.885, 0.695], cloudShadow: [0.535, 0.555, 0.742],
        deepWater: [0.175, 0.285, 0.495], sunGlow: 0.52, cloudCover: 0.44
    },
    {
        hour: 20.25,
        horizon: [0.835, 0.855, 0.954], midSky: [0.545, 0.662, 0.874], zenith: [0.265, 0.422, 0.722],
        sunTint: [0.925, 0.705, 0.835], cloudLit: [0.950, 0.875, 0.935], cloudShadow: [0.455, 0.535, 0.752],
        deepWater: [0.125, 0.225, 0.455], sunGlow: 0.30, cloudCover: 0.42
    }
];

// 6 锚点 24 小时深色电影感天穹调色盘
const DARK_SKY_KEYS: readonly SkyKey[] = [
    {
        hour: 0.0,
        horizon: [0.025, 0.048, 0.112], midSky: [0.042, 0.088, 0.195], zenith: [0.014, 0.032, 0.082],
        sunTint: [0.480, 0.620, 0.880], cloudLit: [0.360, 0.505, 0.730], cloudShadow: [0.056, 0.106, 0.215],
        deepWater: [0.008, 0.022, 0.056], sunGlow: 0.34, cloudCover: 0.41
    },
    {
        hour: 5.75,
        horizon: [0.165, 0.118, 0.162], midSky: [0.098, 0.112, 0.220], zenith: [0.032, 0.052, 0.125],
        sunTint: [0.880, 0.495, 0.275], cloudLit: [0.685, 0.485, 0.485], cloudShadow: [0.086, 0.110, 0.220],
        deepWater: [0.018, 0.032, 0.072], sunGlow: 0.52, cloudCover: 0.43
    },
    {
        hour: 9.0,
        horizon: [0.078, 0.162, 0.295], midSky: [0.068, 0.155, 0.305], zenith: [0.028, 0.074, 0.168],
        sunTint: [0.540, 0.720, 0.900], cloudLit: [0.435, 0.615, 0.815], cloudShadow: [0.072, 0.148, 0.280],
        deepWater: [0.012, 0.040, 0.092], sunGlow: 0.32, cloudCover: 0.42
    },
    {
        hour: 13.0,
        horizon: [0.072, 0.168, 0.315], midSky: [0.058, 0.158, 0.322], zenith: [0.022, 0.072, 0.175],
        sunTint: [0.500, 0.735, 0.945], cloudLit: [0.440, 0.645, 0.865], cloudShadow: [0.065, 0.148, 0.290],
        deepWater: [0.010, 0.038, 0.096], sunGlow: 0.28, cloudCover: 0.43
    },
    {
        hour: 17.75,
        horizon: [0.215, 0.118, 0.135], midSky: [0.118, 0.105, 0.215], zenith: [0.036, 0.050, 0.122],
        sunTint: [0.955, 0.445, 0.205], cloudLit: [0.775, 0.465, 0.375], cloudShadow: [0.096, 0.102, 0.210],
        deepWater: [0.020, 0.028, 0.068], sunGlow: 0.56, cloudCover: 0.44
    },
    {
        hour: 20.25,
        horizon: [0.098, 0.095, 0.205], midSky: [0.062, 0.088, 0.208], zenith: [0.020, 0.036, 0.102],
        sunTint: [0.615, 0.405, 0.625], cloudLit: [0.445, 0.415, 0.650], cloudShadow: [0.062, 0.086, 0.200],
        deepWater: [0.012, 0.024, 0.064], sunGlow: 0.38, cloudCover: 0.42
    }
];

function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
}

function mix3(a: Vec3, b: Vec3, k: number): [number, number, number] {
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function norm3(x: number, y: number, z: number): [number, number, number] {
    const inv = 1 / Math.hypot(x, y, z);
    return [x * inv, y * inv, z * inv];
}

function evaluateSkyUniforms(hour: number, dark: boolean) {
    const h = ((hour % 24) + 24) % 24;
    const keys = dark ? DARK_SKY_KEYS : LIGHT_SKY_KEYS;
    let idx = keys.length - 1;
    for (let i = 0; i < keys.length - 1; i++) {
        if (h < keys[i + 1].hour) {
            idx = i;
            break;
        }
    }
    const a = keys[idx];
    const b = keys[(idx + 1) % keys.length];
    const span = idx === keys.length - 1 ? 24 - a.hour : b.hour - a.hour;
    const k = smoothstep(0, 1, (h - a.hour) / span);

    const dayVis = smoothstep(5.2, 6.8, h) * (1 - smoothstep(18.0, 19.6, h));
    const nightVis = 1 - dayVis;

    const sunPhase = Math.max(0, Math.min(1, (h - 5.4) / 13.6));
    const sunArc = Math.sin(sunPhase * Math.PI);
    const sunDir = norm3(-0.82 + 1.64 * sunPhase, 0.11 + 0.31 * sunArc, 1.0);

    const nightPhase = Math.max(0, Math.min(1, (((h - 19.0) % 24) + 24) % 24 / 11.0));
    const moonArc = Math.sin(nightPhase * Math.PI);
    const moonDir = norm3(-0.74 + 1.48 * nightPhase, 0.14 + 0.26 * moonArc, 1.0);

    return {
        horizon: mix3(a.horizon, b.horizon, k),
        midSky: mix3(a.midSky, b.midSky, k),
        zenith: mix3(a.zenith, b.zenith, k),
        sunTint: mix3(a.sunTint, b.sunTint, k),
        cloudLit: mix3(a.cloudLit, b.cloudLit, k),
        cloudShadow: mix3(a.cloudShadow, b.cloudShadow, k),
        deepWater: mix3(a.deepWater, b.deepWater, k),
        sunGlow: a.sunGlow + (b.sunGlow - a.sunGlow) * k,
        cloudCover: a.cloudCover + (b.cloudCover - a.cloudCover) * k,
        dayVis,
        nightVis,
        sunDir,
        moonDir,
        domLightDir: dayVis >= 0.5 ? sunDir : moonDir
    };
}

let cachedCloudAtlas: Uint8Array | null = null;

function hash2Int(x: number, y: number, seed: number): number {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function fade5(t: number): number {
    return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * 预计算一行周期无缝 2D Value-Perlin 噪声（行不变分量外提，显著降低初始化耗时）。
 */
function buildTileablePerlinGrid(size: number, period: number, seed: number): Float32Array {
    const out = new Float32Array(size * size);
    const scale = period / size;
    const xiArr = new Int32Array(size);
    const x1Arr = new Int32Array(size);
    const xfArr = new Float32Array(size);
    for (let x = 0; x < size; x++) {
        const fx = x * scale;
        const xi = Math.floor(fx);
        const x0 = xi % period;
        xiArr[x] = x0;
        x1Arr[x] = x0 + 1 === period ? 0 : x0 + 1;
        xfArr[x] = fade5(fx - xi);
    }

    for (let y = 0; y < size; y++) {
        const fy = y * scale;
        const yi = Math.floor(fy);
        const y0 = yi % period;
        const y1 = y0 + 1 === period ? 0 : y0 + 1;
        const yf = fade5(fy - yi);
        const rowOff = y * size;
        for (let x = 0; x < size; x++) {
            const x0 = xiArr[x];
            const x1 = x1Arr[x];
            const xf = xfArr[x];
            const n00 = hash2Int(x0, y0, seed);
            const n10 = hash2Int(x1, y0, seed);
            const n01 = hash2Int(x0, y1, seed);
            const n11 = hash2Int(x1, y1, seed);
            const nx0 = n00 + (n10 - n00) * xf;
            const nx1 = n01 + (n11 - n01) * xf;
            out[rowOff + x] = nx0 + (nx1 - nx0) * yf;
        }
    }
    return out;
}

/**
 * 周期无缝 2D 平滑反向 Worley 噪声（三次圆顶衰减，保留蓬松云丘且彻底消除蜂窝棱线）。
 */
function buildTileableInvWorleyGrid(size: number, cells: number, seed: number): Float32Array {
    const ptsX = new Float32Array(cells * cells);
    const ptsY = new Float32Array(cells * cells);
    for (let cy = 0; cy < cells; cy++) {
        for (let cx = 0; cx < cells; cx++) {
            const idx = cy * cells + cx;
            ptsX[idx] = 0.14 + hash2Int(cx, cy, seed) * 0.72;
            ptsY[idx] = 0.14 + hash2Int(cx, cy, seed + 101) * 0.72;
        }
    }

    const out = new Float32Array(size * size);
    const invSize = cells / size;
    for (let y = 0; y < size; y++) {
        const fy = y * invSize;
        const gy = Math.floor(fy);
        const rowOff = y * size;
        for (let x = 0; x < size; x++) {
            const fx = x * invSize;
            const gx = Math.floor(fx);
            let minD2 = 9.0;
            for (let oy = -1; oy <= 1; oy++) {
                const ny = gy + oy;
                const wy = ny < 0 ? ny + cells : ny >= cells ? ny - cells : ny;
                const wyRow = wy * cells;
                for (let ox = -1; ox <= 1; ox++) {
                    const nx = gx + ox;
                    const wx = nx < 0 ? nx + cells : nx >= cells ? nx - cells : nx;
                    const pIdx = wyRow + wx;
                    const dx = (nx + ptsX[pIdx]) - fx;
                    const dy = (ny + ptsY[pIdx]) - fy;
                    const d2 = dx * dx + dy * dy;
                    if (d2 < minD2) minD2 = d2;
                }
            }
            const d = Math.min(1.0, Math.sqrt(minD2));
            out[rowOff + x] = 1.0 - d * d * (3.0 - 2.0 * d);
        }
    }
    return out;
}

/**
 * 模块级一次性预烘焙 256×256 无缝 RGBA 云层/阵风噪声图集（仅首次挂载耗时 ~8ms，0KB 磁盘体积）：
 * - R: Horizon 式 Perlin-Worley 宏观蓬松积云团块
 * - G: 中频平滑反向 Worley FBM（6 / 12 / 24 蓬松鼓包）
 * - B: 高频反向 Worley 细绒侵蚀（12 / 24 羽毛边缘雕刻）
 * - A: 平滑无缝 Perlin FBM（3 / 6 / 12 气流扭曲、高空卷云与猫爪阵风场）
 */
function getOrBuildCloudAtlas(): Uint8Array {
    if (cachedCloudAtlas) return cachedCloudAtlas;
    const size = NOISE_ATLAS_SIZE;
    const total = size * size;

    const w4 = buildTileableInvWorleyGrid(size, 4, 11);
    const w6 = buildTileableInvWorleyGrid(size, 6, 23);
    const w8 = buildTileableInvWorleyGrid(size, 8, 37);
    const w12 = buildTileableInvWorleyGrid(size, 12, 53);
    const w24 = buildTileableInvWorleyGrid(size, 24, 71);

    const p3 = buildTileablePerlinGrid(size, 3, 257);
    const p4 = buildTileablePerlinGrid(size, 4, 131);
    const p6 = buildTileablePerlinGrid(size, 6, 307);
    const p8 = buildTileablePerlinGrid(size, 8, 173);
    const p12 = buildTileablePerlinGrid(size, 12, 353);
    const p16 = buildTileablePerlinGrid(size, 16, 211);

    const data = new Uint8Array(total * 4);
    for (let i = 0; i < total; i++) {
        const off = i * 4;
        const pMacro = p4[i] * 0.56 + p8[i] * 0.29 + p16[i] * 0.15;
        const pSmooth = p3[i] * 0.58 + p6[i] * 0.28 + p12[i] * 0.14;

        const worleyMacro = w4[i] * 0.62 + w8[i] * 0.26 + w12[i] * 0.12;
        const worleyMed = w6[i] * 0.62 + w12[i] * 0.26 + w24[i] * 0.12;
        const worleyFine = w12[i] * 0.64 + w24[i] * 0.36;

        const lo = -(1.0 - worleyMacro) * 0.72;
        const pw = Math.max(0, Math.min(1, (pMacro - lo) / (1.0 - lo)));

        data[off] = Math.round(pw * 255);
        data[off + 1] = Math.round(Math.max(0, Math.min(1, worleyMed)) * 255);
        data[off + 2] = Math.round(Math.max(0, Math.min(1, worleyFine)) * 255);
        data[off + 3] = Math.round(Math.max(0, Math.min(1, pSmooth)) * 255);
    }

    cachedCloudAtlas = data;
    return data;
}

function isDarkTheme(): boolean {
    return document.documentElement.getAttribute("data-theme-mode") === "dark";
}

function encodeWaveSlopeByte(val: number): number {
    const c = Math.max(-1, Math.min(1, val));
    const s = (1.65 * c) / (0.65 + Math.abs(c));
    return Math.round((s * 0.5 + 0.5) * 255);
}

/**
 * 兼容 CSS Color 3 逗号写法与 CSS Color 4 空格/斜杠写法（rgb / oklch / color(srgb ...)）。
 */
function isBgStyleOpaque(bg: string): boolean {
    if (!bg || bg === "transparent") return false;
    const slashAlpha = bg.match(/\/\s*([\d.]+)(%?)\s*\)$/);
    if (slashAlpha) {
        const raw = Number(slashAlpha[1]);
        const alpha = slashAlpha[2] === "%" ? raw / 100 : raw;
        return Number.isFinite(alpha) && alpha >= 0.92;
    }
    const commaRgba = bg.match(/^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/);
    if (commaRgba) {
        const alpha = Number(commaRgba[1]);
        return Number.isFinite(alpha) && alpha >= 0.92;
    }
    return bg.startsWith("rgb(") || bg.startsWith("oklch(") || bg.startsWith("color(");
}

function getLocalDayHour(): number {
    const now = new Date();
    return now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
}

function formatHourClock(hour: number): string {
    const wrapped = ((hour % 24) + 24) % 24;
    const totalMin = Math.round(wrapped * 60) % (24 * 60);
    const hh = String(Math.floor(totalMin / 60)).padStart(2, "0");
    const mm = String(totalMin % 60).padStart(2, "0");
    return `${hh}:${mm}`;
}

function describeSkyPhase(hour: number): { icon: string; name: string } {
    const h = ((hour % 24) + 24) % 24;
    if (h >= 4.75 && h < 7.25) return { icon: "🌅", name: "破晓" };
    if (h >= 7.25 && h < 11.0) return { icon: "🌤️", name: "清晨" };
    if (h >= 11.0 && h < 16.0) return { icon: "☀️", name: "晴空" };
    if (h >= 16.0 && h < 19.0) return { icon: "🌇", name: "暮金" };
    if (h >= 19.0 && h < 21.5) return { icon: "🌆", name: "蓝调" };
    return { icon: "🌙", name: "月宵" };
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
    private noiseTex: WebGLTexture | null = null;
    private quadBuf: WebGLBuffer | null = null;
    private waveTexAllocatedW = 0;
    private waveTexAllocatedH = 0;
    private contextLost = false;

    private uResolution: WebGLUniformLocation | null = null;
    private uTexel: WebGLUniformLocation | null = null;
    private uDark: WebGLUniformLocation | null = null;
    private uWaveActive: WebGLUniformLocation | null = null;
    private uSeed: WebGLUniformLocation | null = null;
    private uHorizon: WebGLUniformLocation | null = null;
    private uMidSky: WebGLUniformLocation | null = null;
    private uZenith: WebGLUniformLocation | null = null;
    private uSunTint: WebGLUniformLocation | null = null;
    private uCloudLit: WebGLUniformLocation | null = null;
    private uCloudShadow: WebGLUniformLocation | null = null;
    private uDeepWater: WebGLUniformLocation | null = null;
    private uSkyParams: WebGLUniformLocation | null = null;
    private uSunDir: WebGLUniformLocation | null = null;
    private uMoonDir: WebGLUniformLocation | null = null;
    private uDomLightDir: WebGLUniformLocation | null = null;
    private uWindDrift: WebGLUniformLocation | null = null;
    private uBreezeTime: WebGLUniformLocation | null = null;

    // 左下角 24 小时昼夜时间滑块 DOM
    private skyBar: HTMLDivElement | null = null;
    private skyLabelEl: HTMLSpanElement | null = null;
    private skyRangeEl: HTMLInputElement | null = null;
    private skyResetBtn: HTMLButtonElement | null = null;
    private previewHour: number | null = null;
    private lastSkyLabelMin = -1;

    private readonly seed: [number, number, number, number];
    private readonly ambientOriginMs = performance.now();
    private readonly ambientPhaseSec = Math.random() * 120;
    private simW = 0;
    private simH = 0;
    private h1 = new Float32Array(0);
    private h2 = new Float32Array(0);
    private obstacleMask = new Uint8Array(0);
    private obstaclesDirty = true;
    private texPixels = new Uint8Array(0);
    private waveTexDirty = true;

    private width = 0;
    private height = 0;
    private dpr = 1;
    private rafId: number | null = null;
    private waveActive = false;
    private lastFrameMs = 0;
    private lastPaintMs = 0;
    private simAccum = 0;
    private pendingRebounds: ReturnType<typeof setTimeout>[] = [];
    private breezeTimer: ReturnType<typeof setTimeout> | null = null;
    private scrollDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    private activeGlassCard: HTMLElement | null = null;
    private glassMoveRaf: number | null = null;
    private pendingGlassEvt: { card: HTMLElement; clientX: number; clientY: number } | null = null;
    private scrollEl: HTMLElement | null = null;

    private readonly reducedMotionQuery: MediaQueryList;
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

        if (!this.gl) {
            console.error("[Homepage Water] WebGL context unavailable.");
            this.canvas.style.display = "none";
            return;
        }
        if (!this.initWebGL(this.gl)) {
            this.canvas.style.display = "none";
            return;
        }

        this.canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
        this.canvas.addEventListener("webglcontextrestored", this.handleContextRestored, false);
        this.reducedMotionQuery.addEventListener("change", this.handleReducedMotionChange);

        this.mountSkyPreviewBar();
        this.updateSize();
        this.renderOnce();
        this.ensureLoop();
        this.scheduleAmbientBreeze();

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
            if (this.isVisibleActive()) {
                this.renderOnce();
            }
        });
        this.themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-theme-mode"]
        });
    }

    private handleReducedMotionChange = (ev: MediaQueryListEvent): void => {
        this.reducedMotion = ev.matches;
        if (this.reducedMotion) {
            this.clearPendingRebounds();
            this.stopAmbientBreeze();
            this.stopLoop();
            this.waveActive = false;
            this.h1.fill(0);
            this.h2.fill(0);
            this.packNeutralTexture();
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
        this.stopAmbientBreeze();
        this.stopLoop();
        this.program = null;
        this.waveTex = null;
        this.noiseTex = null;
        this.quadBuf = null;
        this.waveTexAllocatedW = 0;
        this.waveTexAllocatedH = 0;
    };

    private handleContextRestored = (): void => {
        this.contextLost = false;
        if (this.destroyed || !this.gl) return;
        if (!this.initWebGL(this.gl)) return;
        this.waveTexDirty = true;
        this.syncRunState();
    };

    private mountSkyPreviewBar(): void {
        this.host.querySelector(`:scope > .${SKY_BAR_CLASS}`)?.remove();

        const bar = document.createElement("div");
        bar.className = SKY_BAR_CLASS;
        bar.setAttribute("role", "group");
        bar.setAttribute("aria-label", "昼夜天色实时预览");

        const label = document.createElement("span");
        label.className = "indexos-home-sky-bar__label";

        const range = document.createElement("input");
        range.type = "range";
        range.className = "indexos-home-sky-bar__range";
        range.min = "0";
        range.max = "24";
        range.step = "0.05";
        range.setAttribute("aria-label", "拖动预览 24 小时天空与水面变化");
        range.addEventListener("input", () => {
            const val = parseFloat(range.value);
            if (!Number.isFinite(val)) return;
            this.previewHour = val >= 24 ? 0 : val;
            this.syncSkyBarReadout(true);
            this.renderOnce();
        });

        const resetBtn = document.createElement("button");
        resetBtn.type = "button";
        resetBtn.className = "indexos-home-sky-bar__reset";
        resetBtn.textContent = "实时";
        resetBtn.title = "恢复跟随当前系统时间";
        resetBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            this.previewHour = null;
            this.syncSkyBarReadout(true);
            this.renderOnce();
        });

        bar.append(label, range, resetBtn);
        this.host.appendChild(bar);

        this.skyBar = bar;
        this.skyLabelEl = label;
        this.skyRangeEl = range;
        this.skyResetBtn = resetBtn;
        this.syncSkyBarReadout(true);
    }

    private syncSkyBarReadout(force = false): void {
        if (!this.skyBar || !this.skyLabelEl || !this.skyRangeEl || !this.skyResetBtn) return;
        const h = this.previewHour ?? getLocalDayHour();
        const minuteBucket = Math.floor(h * 60);
        if (!force && minuteBucket === this.lastSkyLabelMin) return;
        this.lastSkyLabelMin = minuteBucket;

        const phase = describeSkyPhase(h);
        this.skyLabelEl.textContent = `${phase.icon} ${formatHourClock(h)} ${phase.name}`;
        if (this.previewHour === null) {
            this.skyRangeEl.value = h.toFixed(2);
            this.skyResetBtn.classList.remove("is-override");
            this.skyResetBtn.disabled = true;
        } else {
            this.skyResetBtn.classList.add("is-override");
            this.skyResetBtn.disabled = false;
        }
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

        // 纹理单元 1：256×256（2 的幂次）无缝 Perlin-Worley 噪声图集（使用 LINEAR 过滤：在条件分支循环中零隐式导数风险且带宽减半）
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

        this.uResolution = gl.getUniformLocation(prog, "u_resolution");
        this.uTexel = gl.getUniformLocation(prog, "u_texel");
        this.uDark = gl.getUniformLocation(prog, "u_dark");
        this.uWaveActive = gl.getUniformLocation(prog, "u_waveActive");
        this.uSeed = gl.getUniformLocation(prog, "u_seed");
        this.uHorizon = gl.getUniformLocation(prog, "u_horizon");
        this.uMidSky = gl.getUniformLocation(prog, "u_midSky");
        this.uZenith = gl.getUniformLocation(prog, "u_zenith");
        this.uSunTint = gl.getUniformLocation(prog, "u_sunTint");
        this.uCloudLit = gl.getUniformLocation(prog, "u_cloudLit");
        this.uCloudShadow = gl.getUniformLocation(prog, "u_cloudShadow");
        this.uDeepWater = gl.getUniformLocation(prog, "u_deepWater");
        this.uSkyParams = gl.getUniformLocation(prog, "u_skyParams");
        this.uSunDir = gl.getUniformLocation(prog, "u_sunDir");
        this.uMoonDir = gl.getUniformLocation(prog, "u_moonDir");
        this.uDomLightDir = gl.getUniformLocation(prog, "u_domLightDir");
        this.uWindDrift = gl.getUniformLocation(prog, "u_windDrift");
        this.uBreezeTime = gl.getUniformLocation(prog, "u_breezeTime");
        gl.uniform1i(gl.getUniformLocation(prog, "u_waveTex"), 0);
        gl.uniform1i(gl.getUniformLocation(prog, "u_noiseTex"), 1);
        return true;
    }

    public setEnabled(next: boolean): void {
        if (this.enabled === next) return;
        this.enabled = next;
        const visible = next && Boolean(this.program) && !this.contextLost;
        this.canvas.style.display = visible ? "" : "none";
        if (this.skyBar) this.skyBar.style.display = visible ? "" : "none";
        if (!next) {
            this.clearPendingRebounds();
            this.stopAmbientBreeze();
            this.stopLoop();
            if (this.glassMoveRaf !== null) {
                cancelAnimationFrame(this.glassMoveRaf);
                this.glassMoveRaf = null;
            }
            this.pendingGlassEvt = null;
            this.waveActive = false;
            this.h1.fill(0);
            this.h2.fill(0);
            this.packNeutralTexture();
            this.clearGlassCard();
        } else if (this.isVisibleActive()) {
            this.updateSize();
            this.renderOnce();
            this.ensureLoop();
            this.scheduleAmbientBreeze();
        }
    }

    public syncRunState(): void {
        if (!this.isVisibleActive()) {
            this.stopLoop();
            this.stopAmbientBreeze();
            return;
        }
        this.updateSize();
        this.renderOnce();
        this.ensureLoop();
        this.scheduleAmbientBreeze();
    }

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.clearPendingRebounds();
        this.stopAmbientBreeze();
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
        this.skyBar?.remove();
        this.skyBar = null;
        this.skyLabelEl = null;
        this.skyRangeEl = null;
        this.skyResetBtn = null;

        if (this.gl && !this.contextLost) {
            if (this.waveTex) this.gl.deleteTexture(this.waveTex);
            if (this.noiseTex) this.gl.deleteTexture(this.noiseTex);
            if (this.quadBuf) this.gl.deleteBuffer(this.quadBuf);
            if (this.program) this.gl.deleteProgram(this.program);
        }
        this.waveTex = null;
        this.noiseTex = null;
        this.quadBuf = null;
        this.program = null;
        this.canvas.width = 0;
        this.canvas.height = 0;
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

    private stopAmbientBreeze(): void {
        if (this.breezeTimer !== null) {
            clearTimeout(this.breezeTimer);
            this.breezeTimer = null;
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
        if (!this.isVisibleActive() || this.reducedMotion) return;
        if (this.rafId !== null) return;
        this.lastFrameMs = performance.now();
        this.lastPaintMs = 0;
        this.simAccum = 0;
        this.rafId = requestAnimationFrame(this.tick);
    }

    private scheduleAmbientBreeze(): void {
        if (!this.isVisibleActive() || this.reducedMotion || this.breezeTimer !== null) return;
        const delayMs = 7600 + Math.random() * 5400;
        this.breezeTimer = setTimeout(() => {
            this.breezeTimer = null;
            if (!this.isVisibleActive() || this.reducedMotion) return;
            if (!this.waveActive && this.simW > 12 && this.simH > 12) {
                this.triggerGentleBreezeRipple();
            }
            this.scheduleAmbientBreeze();
        }, delayMs);
    }

    private triggerGentleBreezeRipple(): void {
        if (this.obstaclesDirty) this.refreshObstacleMask();
        const sw = this.simW;
        const sh = this.simH;
        for (let attempt = 0; attempt < 8; attempt++) {
            const gx = sw * (0.10 + Math.random() * 0.80);
            const gy = sh * (0.20 + Math.random() * 0.72);
            const ci = Math.round(gy) * sw + Math.round(gx);
            if (this.obstacleMask[ci] === 1) continue;
            this.dropImpulse(gx, gy, -(0.17 + Math.random() * 0.08), 3.6 + Math.random() * 0.8);
            this.waveActive = true;
            this.ensureLoop();
            return;
        }
    }

    private updateSize(): void {
        const rect = this.host.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        // 锁定 1.0 DPR 渲染柔和光学云水（大幅削减 Retina GPU 填充率 2.25x~4x，视觉依旧丝滑锐利）
        const dpr = Math.min(window.devicePixelRatio, 1.0);
        if (w === this.width && h === this.height && dpr === this.dpr && this.simW > 0) return;

        this.width = w;
        this.height = h;
        this.dpr = dpr;
        this.canvas.width = Math.max(1, Math.round(w * dpr));
        this.canvas.height = Math.max(1, Math.round(h * dpr));

        // 保持模拟网格单元严格正方形（宽屏/窄分屏均确保水波呈绝对正圆）
        let nextSimW = SIM_BASE_W;
        let nextSimH = Math.round((SIM_BASE_W * h) / w);
        if (nextSimH > 240) {
            nextSimH = 240;
            nextSimW = Math.max(96, Math.round((240 * w) / h));
        } else if (nextSimH < 96) {
            nextSimH = 96;
        }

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
        if (this.scrollDebounceTimer !== null) {
            clearTimeout(this.scrollDebounceTimer);
        }
        this.scrollDebounceTimer = setTimeout(() => {
            this.scrollDebounceTimer = null;
            this.obstaclesDirty = true;
        }, SCROLL_REBUILD_DEBOUNCE_MS);
    };

    /**
     * 扫描主页内实体组件，按真实圆角矩形轮廓栅格化到 obstacleMask，供波动方程做 Robin 阻尼反射。
     */
    private refreshObstacleMask(): void {
        if (this.simW <= 0 || this.simH <= 0) return;
        this.obstaclesDirty = false;
        const mask = this.obstacleMask;
        mask.fill(0);

        const hostRect = this.host.getBoundingClientRect();
        if (hostRect.width <= 0 || hostRect.height <= 0) return;

        const targets = new Map<HTMLElement, CSSStyleDeclaration | null>();
        this.host.querySelectorAll<HTMLElement>(SOLID_OBSTACLE_SELECTOR).forEach(el => targets.set(el, null));
        this.host.querySelectorAll<HTMLElement>('.protyle-wysiwyg [data-type="NodeCustomBlock"] > .custom-block__content > *').forEach((el) => {
            if (el.classList.contains("hero-stage") || targets.has(el)) return;
            const cs = window.getComputedStyle(el);
            if (isBgStyleOpaque(cs.backgroundColor)) targets.set(el, cs);
        });
        this.host.querySelectorAll<HTMLElement>(".protyle-wysiwyg > [data-node-id], .protyle-wysiwyg .sb > [data-node-id]").forEach((el) => {
            if (el.getAttribute("data-type") === "NodeCustomBlock" || el.getAttribute("data-type") === "NodeSuperBlock") return;
            const cs = window.getComputedStyle(el);
            if (isBgStyleOpaque(cs.backgroundColor)) targets.set(el, cs);
        });

        const sw = this.simW;
        const sh = this.simH;
        const scaleX = sw / hostRect.width;
        const scaleY = sh / hostRect.height;
        const invScaleX = hostRect.width / sw;
        const invScaleY = hostRect.height / sh;

        for (const [el, cachedStyle] of targets) {
            const r = el.getBoundingClientRect();
            if (r.width < 32 || r.height < 24) continue;
            if (r.bottom <= hostRect.top || r.top >= hostRect.bottom || r.right <= hostRect.left || r.left >= hostRect.right) continue;

            const cs = cachedStyle ?? window.getComputedStyle(el);
            const rawRadius = parseFloat(cs.borderTopLeftRadius);
            const rad = Number.isFinite(rawRadius) ? Math.min(rawRadius, r.width * 0.5, r.height * 0.5) : 0;
            const rad2 = rad * rad;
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
                    if (qx > rad || qy > rad) continue;
                    if (qx > 0 && qy > 0 && qx * qx + qy * qy > rad2) continue;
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
        this.waveTexDirty = true;
    }

    private handleVisibilityChange = (): void => {
        if (document.hidden) {
            this.stopLoop();
            this.stopAmbientBreeze();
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
        // 点击落在主页实体卡片、搜索框、控制条内部时立即短路（零 DOM 扫描，保障极速 INP）
        if (target?.closest(`.${SKY_BAR_CLASS}, .indexos-home-corner-bar, ${SOLID_OBSTACLE_SELECTOR}`)) return;

        const rect = this.host.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = (ev.clientX - rect.left) / rect.width;
        const ny = (ev.clientY - rect.top) / rect.height;
        if (nx < 0 || ny < 0 || nx > 1 || ny > 1) return;

        if (this.obstaclesDirty) {
            this.refreshObstacleMask();
        }

        const gx = nx * (this.simW - 1);
        const gy = ny * (this.simH - 1);
        const ci = Math.round(gy) * this.simW + Math.round(gx);
        if (this.obstacleMask[ci] === 1) return;

        const mainStr = -(0.52 + Math.random() * 0.16);
        const mainRad = 4.4 + Math.random() * 0.7;

        this.dropImpulse(gx, gy, mainStr, mainRad);
        this.waveActive = true;
        this.ensureLoop();

        const timer = setTimeout(() => {
            this.pendingRebounds = this.pendingRebounds.filter(t => t !== timer);
            if (!this.isVisibleActive() || this.reducedMotion) return;
            this.dropImpulse(gx, gy, mainStr * 0.32, mainRad * 0.62);
            this.waveActive = true;
            this.ensureLoop();
        }, 88);
        this.pendingRebounds.push(timer);
    };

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
                    profile = -0.24 * Math.sin(Math.PI * t);
                }
                const next = this.h1[idx] + strength * profile;
                this.h1[idx] = Math.max(-1.25, Math.min(1.25, next));
            }
        }
    }

    /**
     * 8 邻域各向同性二维波动方程 + Robin 阻尼反射边界（内点零分支快路径）。
     */
    private stepWavePDE(): number {
        const sw = this.simW;
        const sh = this.simH;
        const h1 = this.h1;
        const h2 = this.h2;
        const mask = this.obstacleMask;
        let energy = 0;

        // 1. 内部区域快路径（占 98% 网格）
        for (let y = 1; y < sh - 1; y++) {
            const row = y * sw;
            const rowUp = row - sw;
            const rowDn = row + sw;
            for (let x = 1; x < sw - 1; x++) {
                const i = row + x;
                if (mask[i] === 1) {
                    h2[i] = 0;
                    continue;
                }
                const iL = i - 1;
                const iR = i + 1;
                const iU = rowUp + x;
                const iD = rowDn + x;
                const iUL = iU - 1;
                const iUR = iU + 1;
                const iDL = iD - 1;
                const iDR = iD + 1;

                if (
                    (mask[iL] | mask[iR] | mask[iU] | mask[iD] | mask[iUL] | mask[iUR] | mask[iDL] | mask[iDR]) === 0
                ) {
                    const avg = 0.20 * (h1[iL] + h1[iR] + h1[iU] + h1[iD]) + 0.05 * (h1[iUL] + h1[iUR] + h1[iDL] + h1[iDR]);
                    const val = (avg * 2.0 - h2[i]) * WAVE_DAMPING;
                    h2[i] = val;
                    energy += Math.abs(val);
                } else {
                    const wallVal = h1[i] * WALL_REFLECT;
                    const avg =
                        0.20 * (
                            (mask[iL] ? wallVal : h1[iL]) +
                            (mask[iR] ? wallVal : h1[iR]) +
                            (mask[iU] ? wallVal : h1[iU]) +
                            (mask[iD] ? wallVal : h1[iD])
                        ) +
                        0.05 * (
                            (mask[iUL] ? wallVal : h1[iUL]) +
                            (mask[iUR] ? wallVal : h1[iUR]) +
                            (mask[iDL] ? wallVal : h1[iDL]) +
                            (mask[iDR] ? wallVal : h1[iDR])
                        );
                    const val = (avg * 2.0 - h2[i]) * BOUNDARY_DAMPING;
                    h2[i] = val;
                    energy += Math.abs(val);
                }
            }
        }

        // 2. 四周边框（Robin 阻尼反射）
        for (let y = 0; y < sh; y++) {
            const row = y * sw;
            const yUp = y > 0 ? y - 1 : 0;
            const yDn = y < sh - 1 ? y + 1 : sh - 1;
            const rowUp = yUp * sw;
            const rowDn = yDn * sw;
            const stepX = (y === 0 || y === sh - 1) ? 1 : sw - 1;
            for (let x = 0; x < sw; x += stepX) {
                const i = row + x;
                if (mask[i] === 1) {
                    h2[i] = 0;
                    continue;
                }
                const wallVal = h1[i] * WALL_REFLECT;
                const xL = x > 0 ? x - 1 : 0;
                const xR = x < sw - 1 ? x + 1 : sw - 1;
                const wL = x === 0 || mask[row + xL] === 1;
                const wR = x === sw - 1 || mask[row + xR] === 1;
                const wU = y === 0 || mask[rowUp + x] === 1;
                const wD = y === sh - 1 || mask[rowDn + x] === 1;
                const avg =
                    0.20 * (
                        (wL ? wallVal : h1[row + xL]) +
                        (wR ? wallVal : h1[row + xR]) +
                        (wU ? wallVal : h1[rowUp + x]) +
                        (wD ? wallVal : h1[rowDn + x])
                    ) +
                    0.05 * (
                        (x === 0 || y === 0 || mask[rowUp + xL] === 1 ? wallVal : h1[rowUp + xL]) +
                        (x === sw - 1 || y === 0 || mask[rowUp + xR] === 1 ? wallVal : h1[rowUp + xR]) +
                        (x === 0 || y === sh - 1 || mask[rowDn + xL] === 1 ? wallVal : h1[rowDn + xL]) +
                        (x === sw - 1 || y === sh - 1 || mask[rowDn + xR] === 1 ? wallVal : h1[rowDn + xR])
                    );
                const val = (avg * 2.0 - h2[i]) * BOUNDARY_DAMPING;
                h2[i] = val;
                energy += Math.abs(val);
            }
        }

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
        const normalGain = 2.20;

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
                    continue;
                }
                const hc = h[i];
                const xl = x > 0 ? x - 1 : 0;
                const xr = x < sw - 1 ? x + 1 : sw - 1;
                const hL = mask[row + xl] ? hc : h[row + xl];
                const hR = mask[row + xr] ? hc : h[row + xr];
                const hU = mask[rowU + x] ? hc : h[rowU + x];
                const hD = mask[rowD + x] ? hc : h[rowD + x];
                if (hc === 0 && hL === 0 && hR === 0 && hU === 0 && hD === 0) {
                    px[off] = 128;
                    px[off + 1] = 128;
                    px[off + 2] = 128;
                    continue;
                }
                const nx = (hL - hR) * normalGain;
                const ny = (hU - hD) * normalGain;
                const hv = Math.max(-1, Math.min(1, hc));

                px[off] = encodeWaveSlopeByte(nx);
                px[off + 1] = encodeWaveSlopeByte(ny);
                px[off + 2] = Math.round((hv * 0.5 + 0.5) * 255);
            }
        }
        this.waveTexDirty = true;
    }

    private renderOnce(): void {
        const gl = this.gl;
        if (!gl || this.contextLost || !this.program || !this.waveTex || !this.noiseTex || this.simW <= 0 || this.simH <= 0) return;

        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.useProgram(this.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.waveTex);
        if (this.waveTexDirty) {
            if (this.waveTexAllocatedW !== this.simW || this.waveTexAllocatedH !== this.simH) {
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.simW, this.simH, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.texPixels);
                this.waveTexAllocatedW = this.simW;
                this.waveTexAllocatedH = this.simH;
            } else {
                gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.simW, this.simH, gl.RGBA, gl.UNSIGNED_BYTE, this.texPixels);
            }
            this.waveTexDirty = false;
        }
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);

        const dayHour = this.previewHour ?? getLocalDayHour();
        const dark = isDarkTheme();
        const sky = evaluateSkyUniforms(dayHour, dark);
        const t = this.ambientPhaseSec + (performance.now() - this.ambientOriginMs) / 1000;

        // 精确整周期包裹漂移与相位（20*1.0=20, 20*1.35=27, 20*1.90=38 与 4*0.25=1 均为精确整数，零跳变且永无浮点精度漂移）
        const cloudDriftX = ((t * 0.011 + this.seed[0] * 2.3) % 20 + 20) % 20;
        const cloudDriftY = ((-t * 0.002 + this.seed[1] * 2.3) % 20 + 20) % 20;
        const cirrusDriftX = ((t * 0.018) % 20 + 20) % 20;
        const cirrusDriftY = ((t * 0.002) % 20 + 20) % 20;
        const gustX = ((t * 0.024) % 4 + 4) % 4;
        const gustY = ((t * 0.008) % 4 + 4) % 4;
        const breezePhase = (t * 1.95) % (Math.PI * 2);
        const twinkleTime = t % 3600;

        gl.uniform2f(this.uResolution, this.canvas.width, this.canvas.height);
        gl.uniform2f(this.uTexel, 1 / this.simW, 1 / this.simH);
        gl.uniform1f(this.uDark, dark ? 1.0 : 0.0);
        gl.uniform1f(this.uWaveActive, this.waveActive ? 1.0 : 0.0);
        gl.uniform4f(this.uSeed, this.seed[0], this.seed[1], this.seed[2], this.seed[3]);

        gl.uniform3f(this.uHorizon, sky.horizon[0], sky.horizon[1], sky.horizon[2]);
        gl.uniform3f(this.uMidSky, sky.midSky[0], sky.midSky[1], sky.midSky[2]);
        gl.uniform3f(this.uZenith, sky.zenith[0], sky.zenith[1], sky.zenith[2]);
        gl.uniform3f(this.uSunTint, sky.sunTint[0], sky.sunTint[1], sky.sunTint[2]);
        gl.uniform3f(this.uCloudLit, sky.cloudLit[0], sky.cloudLit[1], sky.cloudLit[2]);
        gl.uniform3f(this.uCloudShadow, sky.cloudShadow[0], sky.cloudShadow[1], sky.cloudShadow[2]);
        gl.uniform3f(this.uDeepWater, sky.deepWater[0], sky.deepWater[1], sky.deepWater[2]);
        gl.uniform4f(this.uSkyParams, sky.sunGlow, sky.cloudCover, sky.dayVis, sky.nightVis);
        gl.uniform3f(this.uSunDir, sky.sunDir[0], sky.sunDir[1], sky.sunDir[2]);
        gl.uniform3f(this.uMoonDir, sky.moonDir[0], sky.moonDir[1], sky.moonDir[2]);
        gl.uniform3f(this.uDomLightDir, sky.domLightDir[0], sky.domLightDir[1], sky.domLightDir[2]);
        gl.uniform4f(this.uWindDrift, cloudDriftX, cloudDriftY, cirrusDriftX, cirrusDriftY);
        gl.uniform4f(this.uBreezeTime, gustX, gustY, breezePhase, twinkleTime);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        if (this.previewHour === null) {
            this.syncSkyBarReadout(false);
        }
    }

    private tick = (now: number): void => {
        this.rafId = null;
        if (!this.isVisibleActive() || this.reducedMotion) return;

        if (this.waveActive) {
            if (this.obstaclesDirty) {
                this.refreshObstacleMask();
            }
            const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameMs) / 1000));
            this.lastFrameMs = now;
            this.simAccum += dt;

            let energy = 1;
            let steps = 0;
            while (this.simAccum >= FIXED_DT - 0.001 && steps < 2) {
                energy = this.stepWavePDE();
                this.simAccum = Math.max(0, this.simAccum - FIXED_DT);
                steps++;
            }

            if (steps > 0) {
                if (energy < SLEEP_ENERGY_THRESHOLD && this.pendingRebounds.length === 0) {
                    this.waveActive = false;
                    this.h1.fill(0);
                    this.h2.fill(0);
                    this.packNeutralTexture();
                    this.renderOnce();
                    this.lastPaintMs = now;
                } else {
                    this.packNormalsToTexture();
                    this.renderOnce();
                    this.lastPaintMs = now;
                }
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
