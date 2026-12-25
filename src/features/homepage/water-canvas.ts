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
// 四季动态系数：x = 高空卷云浓度增益, y = 夜间星辉亮度增益, z = 湖面微风强度增益, w = 寒冬微霜边缘强度
uniform vec4 u_seasonFx;

const float PI = 3.14159265;

vec2 decodeWaveSlope(vec2 enc) {
    // 精确以 128/255 为零点解码（杜绝 128/255*2-1 = +0.00392 全局残余偏移导致的收尾瞬跳）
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

// Henyey-Greenstein 前向散射相函数（无 pow(x,1.5)，用 denom * sqrt(denom) 提速且无 NaN 风险）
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
    // 真实星等分布：极少数 1 等亮星略大，绝大多数为清细针尖微星，绝不闪烁、绝非大白斑
    float mag = pow(rnd.y, 2.2);
    float rCore = mix(0.018, 0.036, mag);
    float core = smoothstep(rCore, 0.004, dist) * mix(0.45, 1.0, mag);
    float halo = smoothstep(0.095, 0.010, dist) * smoothstep(0.72, 0.98, rnd.y);
    return vec2(exist * core, exist * halo);
}

// 冬夜高空体积北极光（4 层电离层垂幔步进 + 磁力射线细纹 + 翠绿→冰青→星紫光谱渐变，位于云层之后并随水波真实折碎）
vec3 evalWinterAurora(vec3 dir, float elev, float auroraVis) {
    if (auroraVis <= 0.004) return vec3(0.0);
    float horizonMask = smoothstep(0.08, 0.24, elev) * (1.0 - smoothstep(0.76, 0.96, elev));
    if (horizonMask <= 0.004) return vec3(0.0);

    // 精确整周期包裹相位（u_windDrift.z 周期 20 → 20 * 0.05 * 2PI = 2PI，零跳变）
    float phase = u_windDrift.z * (PI * 0.10);
    vec3 accum = vec3(0.0);

    const int AURORA_LAYERS = 4;
    for (int k = 0; k < AURORA_LAYERS; k++) {
        float fk = float(k) / float(AURORA_LAYERS - 1);
        vec2 p = dir.xz / (dir.y + 0.15 + fk * 0.13);

        // 缓慢涌动的磁层绸带扭曲（u_windDrift.z * 0.15 与 w * 0.10 均为周期 20 的精确整数倍）
        vec2 warpUv = vec2(p.x * 0.15 + u_windDrift.z * 0.15, p.y * 0.10 - u_windDrift.w * 0.10);
        float nWarp = texture2D(u_noiseTex, warpUv).a - 0.5;

        float fold1 = sin(p.x * 1.38 + phase + u_seed.x * 6.28) * 0.34 + cos(p.x * 2.45 - phase + u_seed.z * 6.28) * 0.11;
        float fold2 = -sin(p.x * 1.12 - phase + u_seed.y * 6.28) * 0.28 + nWarp * 0.36;

        float d1 = p.y - (1.92 + fold1 + nWarp * 0.48);
        float d2 = p.y - (1.40 + fold2);

        // 下缘清锐、上缘羽化拉升的真实极光垂幔轮廓
        float b1 = exp(-abs(d1) * (d1 < 0.0 ? 8.8 : 3.9));
        float b2 = exp(-abs(d2) * (d2 < 0.0 ? 7.2 : 3.6)) * 0.64;

        // 竖向磁力线丝状光幕纹理
        vec2 rayUv = vec2(p.x * 0.78 + nWarp * 0.32 + u_windDrift.z * 0.10, p.y * 0.08 + fk * 0.07);
        float rayNoise = texture2D(u_noiseTex, rayUv).g;
        float rays = 0.42 + 0.58 * smoothstep(0.22, 0.84, rayNoise);

        float sheet = (b1 + b2) * rays * (1.0 - fk * 0.46);

        // 氧/氮电离真实光谱：底缘冰翠绿 → 中段极地天青 → 顶缘星穹紫罗兰
        vec3 col = mix(vec3(0.14, 0.90, 0.68), vec3(0.22, 0.72, 0.98), smoothstep(0.0, 0.52, fk));
        col = mix(col, vec3(0.56, 0.36, 0.92), smoothstep(0.42, 1.0, fk));

        accum += col * sheet * 0.25;
    }

    // 柔和控制水平两侧淡出，保持中央视野舒展通透
    float sideBalance = 0.72 + 0.28 * smoothstep(0.0, 0.35, abs(dir.x));
    return accum * auroraVis * horizonMask * sideBalance;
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

    float amp = 0.00125 * u_seasonFx.z * (0.04 + 0.96 * gust);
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

    // 精致克制的太阳大气散射（夜间月亮改为直接水中明月倒影 + 紧致月华微晕，绝不把夜空照得比蓝调还亮）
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

    // 2. 高空丝状卷云（精致拉长云丝，风速稍快，丰富高空层次）
    vec2 cirrusXZ = dir.xz / (dir.y + 0.16);
    vec2 cirrusUv = cirrusXZ * vec2(0.16, 0.46) + u_windDrift.zw + u_seed.zw * 2.9;
    float cWarp = texture2D(u_noiseTex, cirrusUv * 0.55).a;
    float cirrusRaw = texture2D(u_noiseTex, cirrusUv + vec2(cWarp * 0.22, -cWarp * 0.07)).a;
    float cirrusFine = texture2D(u_noiseTex, cirrusUv * 2.5 + vec2(0.4, -0.2)).b;
    float cirrusMask = smoothstep(0.60, 0.84, cirrusRaw * 0.70 + cirrusFine * 0.30) * smoothstep(0.06, 0.24, elev);
    sky = mix(sky, mix(u_cloudLit, u_sunTint, 0.24 * sunGlow), clamp(cirrusMask * u_seasonFx.x * (u_dark > 0.5 ? 0.24 : 0.34), 0.0, 0.72));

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

    // 4. 冬夜高空北极光与夜间星河倒影（严格位于 3D 云层之后，流云按 transmittance 真实遮挡极光与星辉）
    if (nightVis > 0.02) {
        vec2 starProj = dir.xz / (dir.y + 0.36);
        vec2 s1 = starLayer(starProj, 16.5, 0.918);
        vec2 s2 = starLayer(starProj + vec2(3.7, 1.9), 28.5, 0.922);
        float starCore = (s1.x * 0.96 + s2.x * 0.62) * nightVis * transmittance * smoothstep(0.08, 0.30, elev);
        float starBloom = (s1.y * 0.55 + s2.y * 0.25) * nightVis * transmittance * smoothstep(0.10, 0.32, elev);
        vec3 starTint = mix(vec3(0.84, 0.92, 1.00), vec3(1.00, 0.94, 0.80), s2.x);
        sky += starTint * (starCore + starBloom * 0.16) * u_seasonFx.y * (u_dark > 0.5 ? 0.96 : 0.48);

        // 冬季夜晚极光（经由 R = reflect(I, N) 自然映入湖面并随水波折碎）
        float auroraVis = u_seasonFx.w * smoothstep(0.05, 0.48, nightVis);
        if (auroraVis > 0.004) {
            vec3 aurora = evalWinterAurora(dir, elev, auroraVis);
            if (u_dark > 0.5) {
                sky += aurora * transmittance * 0.92;
            } else {
                // 浅色冬夜模式：柔和叠加冰翠与星紫极光帷幕，保持视觉清晰又不压暗中央墨蓝主标
                sky = mix(sky, mix(sky, aurora * 1.45 + vec3(0.10, 0.42, 0.52), 0.44), clamp(length(aurora) * transmittance * 1.15, 0.0, 0.46));
            }
        }

        // 水中皎洁明月倒影（在切平面 dir.xy/dir.z 精确校正纵横比 → 任意宽屏/分屏均呈绝对正圆；
        // 洁白盈亮月面 + 经典不对称月海暗纹（静海/雨海/风暴洋层次）+ 柔和月晕，流云可轻掩，点击水波真实折碎月影）
        vec2 rTan = dir.xy / max(0.05, dir.z);
        vec2 mTan = u_moonDir.xy / max(0.05, u_moonDir.z);
        // 水平与垂直投影角速度比精确为 0.68 / 0.585 ≈ 1.162，与屏幕宽高比无关，保证绝对无倾斜正圆
        vec2 mPlane = vec2(rTan.x - mTan.x, (rTan.y - mTan.y) * 1.162);
        float moonDist = length(mPlane);
        float moonR = 0.029;
        if (moonDist < 0.36) {
            float moonVis = smoothstep(0.02, 0.36, nightVis) * smoothstep(0.08, 0.22, elev);
            // 平滑归零包络，彻底杜绝 moonDist = 0.36 处出现任何硬截断圆环
            float haloEdgeFade = smoothstep(0.36, 0.12, moonDist);

            // 柔润克制的月华：低饱和清冷微光，绝不刺眼抢戏
            float tightGlow = exp(-max(0.0, moonDist - moonR) * 32.0) * (u_dark > 0.5 ? 0.16 : 0.09);
            float softHalo = (exp(-moonDist * 13.0) * (u_dark > 0.5 ? 0.10 : 0.05) + exp(-moonDist * 6.0) * (u_dark > 0.5 ? 0.03 : 0.015)) * haloEdgeFade;
            vec3 haloCol = u_dark > 0.5 ? vec3(0.76, 0.85, 0.96) : vec3(0.88, 0.93, 0.98);
            sky += haloCol * (tightGlow + softHalo) * moonVis * mix(transmittance, 1.0, 0.16);

            float moonDisk = smoothstep(moonR + 0.0020, moonR - 0.0016, moonDist);
            if (moonDisk > 0.001) {
                vec2 u = mPlane / moonR;
                float r2 = dot(u, u);
                float nz = sqrt(clamp(1.0 - r2, 0.0, 1.0));

                // 经典可辨识的月球月海分布（左上雨海/风暴洋 + 右中静海/澄海 + 底部高亮高地）+ 平滑 Perlin 细部起伏
                float mareNW = exp(-dot(u - vec2(-0.30, 0.22), u - vec2(-0.30, 0.22)) * 4.8) * 0.62;
                float mareNE = exp(-dot(u - vec2(0.28, 0.14), u - vec2(0.28, 0.14)) * 6.2) * 0.58;
                float mareE  = exp(-dot(u - vec2(0.40, -0.16), u - vec2(0.40, -0.16)) * 9.5) * 0.44;
                float mareW  = exp(-dot(u - vec2(-0.44, -0.12), u - vec2(-0.44, -0.12)) * 7.8) * 0.40;
                float fbmA = texture2D(u_noiseTex, u * 0.28 + vec2(0.31, 0.57)).a;
                float fbmB = texture2D(u_noiseTex, u * 0.64 + vec2(0.73, 0.19)).a;
                float mareNoise = smoothstep(0.28, 0.74, fbmA * 0.62 + fbmB * 0.38);
                float mariaDepth = clamp((mareNW + mareNE + mareE + mareW) * (0.65 + 0.60 * mareNoise), 0.0, 0.80);

                // 温润柔亮的象牙银月（水中倒影应比直视夜空略柔和克制，不刺眼）
                vec3 highland = u_dark > 0.5 ? vec3(0.90, 0.89, 0.85) : vec3(0.92, 0.93, 0.94);
                vec3 mariaCol = u_dark > 0.5 ? vec3(0.58, 0.64, 0.72) : vec3(0.68, 0.75, 0.84);
                vec3 moonSurf = mix(highland, mariaCol, mariaDepth * 0.76);
                float sphereShade = 0.88 + 0.12 * clamp(dot(vec3(u.x, u.y, nz), normalize(vec3(0.30, 0.25, 0.92))), 0.0, 1.0);
                vec3 moonCol = clamp(moonSurf * sphereShade, 0.0, 1.0);

                // 水中倒影带轻微环境水色融合（90% 映月 + 10% 天光底色），更贴合真实镜湖反射感
                sky = mix(sky, moonCol, moonDisk * moonVis * (u_dark > 0.5 ? 0.92 : 0.86));
            }
        }
    }

    vec3 combined = sky * transmittance + cloudAccum;
    float horizonMist = smoothstep(0.14, 0.04, elev) * 0.36;
    combined = mix(combined, u_horizon, horizonMist);
    combined = mix(combined, u_deepWater, belowHorizon * 0.42);

    if (u_dark < 0.5) {
        // 夜间大幅收敛顶部泛白薄雾，确保月宵始终比蓝调更沉静深邃
        combined = mix(combined, mix(u_horizon, vec3(0.985, 0.992, 1.0), 0.62), topScreenMist * (1.0 - nightVis * 0.72));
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
        hC = (sC.b * 255.0 - 128.0) / 127.0;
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

    // 3. 浮光跃金（破晓/暮金液面流金碎光）与 静影沉璧（月夜银辉波光）
    // 采用各向异性 Cox-Munk 微小波面法线（横向拉长），让低角度日/月光在微风与涟漪上碎裂出跃动金银微芒
    vec3 V = -I;
    float sunGlow = u_skyParams.x;
    float disturbed = clamp(waveEnergy * 1.45 + gust * 0.78, 0.0, 1.0);
    // 透视前景权重：越靠近湖面近景，跃金碎光越灵动清晰；顶部天际线保持柔和不刺眼
    float lakeShimmerMask = smoothstep(0.16, 0.58, v_uv.y);
    // 有机风斑门控：让碎光自然聚散在微风掠过或水波涟漪处，无风处保留澄澈镜面质感
    float windPatch = clamp(0.32 + 0.68 * gust + 0.55 * waveEnergy, 0.0, 1.0);

    // 双频交叉微漪法线（u_breezeTime.xy 周期 4 → 4*0.5=2, 4*1.0=4, 4*0.25=1, 4*0.75=3 均为精确整数，零跳变）
    vec2 glUv1 = vec2(v_uv.x * aspect * 2.1, v_uv.y * 5.6) - vec2(u_breezeTime.x * 0.5, u_breezeTime.y * 1.0);
    vec2 glUv2 = vec2(v_uv.x * aspect * 3.5, v_uv.y * 8.8) + vec2(u_breezeTime.x * 0.25, -u_breezeTime.y * 0.75);
    vec2 m1 = texture2D(u_noiseTex, glUv1).ga - 0.5;
    vec2 m2 = texture2D(u_noiseTex, glUv2).ba - 0.5;
    vec2 microSlope = (m1 * 0.55 + m2 * 0.45) * (0.042 + 0.072 * gust + 0.115 * waveEnergy);
    vec3 Nspark = normalize(vec3((nTotal.x + microSlope.x) * 0.96, 1.0, -(nTotal.y + microSlope.y) * 0.96));

    if (dayVis > 0.001) {
        // 破晓与暮金“浮光跃金”：宽柔自然、随近景透视舒展并被微风打散为有机金波光斑（摒弃生硬笔直窄光柱）
        vec3 sunShimmerDir = normalize(vec3(u_sunDir.x * 0.62, max(u_sunDir.y, 0.12), u_sunDir.z));
        vec3 Hsun = normalize(sunShimmerDir + V);
        float goldenStrength = clamp((sunGlow - 0.18) * 1.40, 0.0, 1.0) * dayVis;

        // 透视渐宽与波浪打散：前景水域角度更开阔，结合猫爪阵风自然铺开，避免笔直单条光柱
        float wideExp = mix(11.0, 5.5, v_uv.y);
        float sunSpread = pow(max(dot(N, Hsun), 0.0001), wideExp) * lakeShimmerMask;
        float orgBreak = 0.45 + 0.55 * texture2D(u_noiseTex, vec2(v_uv.x * aspect * 0.55 - u_breezeTime.x * 0.25, v_uv.y * 1.35 + u_breezeTime.y * 0.25)).a;
        float sunSheet = sunSpread * orgBreak;

        float goldSpark = pow(max(dot(Nspark, Hsun), 0.0001), 72.0) * lakeShimmerMask * (0.28 + 0.72 * disturbed);
        float goldPin = pow(max(dot(Nspark, Hsun), 0.0001), 240.0) * (0.28 + 0.72 * disturbed);

        // 细碎横向跃金水鳞（仅在柔和宽光区与风斑波峰上散落跃动）
        vec2 fleckUv = vec2(v_uv.x * aspect * 3.4, v_uv.y * 12.0) + nTotal * 2.0 - vec2(u_breezeTime.x * 0.5, u_breezeTime.y * 1.0);
        float fleckA = texture2D(u_noiseTex, fleckUv).b;
        float fleckB = texture2D(u_noiseTex, fleckUv * vec2(1.4, 1.2) + vec2(u_breezeTime.x * 0.25, -u_breezeTime.y * 0.5)).g;
        float goldFleck = smoothstep(0.70, 0.94, fleckA * 0.58 + fleckB * 0.42) * sunSheet * goldenStrength * windPatch * (0.62 + 0.38 * sin(u_breezeTime.z * 2.0 + fleckA * 12.0));

        vec3 warmGold = mix(u_sunTint, vec3(1.0, 0.85, 0.50), 0.58);
        vec3 brightGold = mix(u_sunTint, vec3(1.0, 0.97, 0.82), 0.76);
        col += warmGold * sunSheet * goldenStrength * (u_dark > 0.5 ? 0.16 : 0.12);
        col += brightGold * goldFleck * (u_dark > 0.5 ? 0.78 : 0.60);
        col += warmGold * goldSpark * (0.16 + 0.84 * goldenStrength) * (u_dark > 0.5 ? 0.58 : 0.42);
        col += brightGold * goldPin * (0.30 + 0.70 * goldenStrength) * (u_dark > 0.5 ? 0.92 : 0.68);
    }
    if (nightVis > 0.001) {
        // 月夜“静影沉璧”：宽柔自然银辉随风斑隐现于月下近景水面，绝无生硬笔直光带
        float moonForeground = smoothstep(0.30, 0.58, v_uv.y);
        vec3 moonShimmerDir = normalize(vec3(u_moonDir.x, max(u_moonDir.y * 1.15, 0.42), u_moonDir.z));
        vec3 Hmoon = normalize(moonShimmerDir + V);
        float moonExp = mix(14.0, 7.0, v_uv.y);
        float moonBreak = 0.42 + 0.58 * texture2D(u_noiseTex, vec2(v_uv.x * aspect * 0.55 - u_breezeTime.x * 0.25, v_uv.y * 1.4 + u_breezeTime.y * 0.25)).a;
        float moonCorridor = pow(max(dot(N, Hmoon), 0.0001), moonExp) * moonForeground * moonBreak * nightVis;
        float moonSpark = pow(max(dot(Nspark, Hmoon), 0.0001), 110.0) * moonForeground * nightVis * (0.18 + 0.82 * disturbed);
        float moonPin = pow(max(dot(Nspark, Hmoon), 0.0001), 300.0) * moonForeground * nightVis * (0.16 + 0.84 * disturbed);

        vec2 mFleckUv = vec2(v_uv.x * aspect * 3.4, v_uv.y * 11.5) + nTotal * 1.8 - vec2(u_breezeTime.x * 0.5, u_breezeTime.y * 1.0);
        float mFleckNoise = texture2D(u_noiseTex, mFleckUv).b * 0.6 + texture2D(u_noiseTex, mFleckUv * 1.35 + vec2(0.25, -0.5) * u_breezeTime.xy).g * 0.4;
        float mFleck = smoothstep(0.76, 0.96, mFleckNoise) * moonCorridor * clamp(0.18 + 0.82 * gust + 0.65 * waveEnergy, 0.0, 1.0) * (0.65 + 0.35 * sin(u_breezeTime.z * 2.0 + v_uv.x * 16.0));

        vec3 silverBlue = vec3(0.82, 0.90, 0.98);
        col += silverBlue * moonCorridor * (u_dark > 0.5 ? 0.11 : 0.07);
        col += vec3(0.94, 0.97, 1.00) * mFleck * (u_dark > 0.5 ? 0.38 : 0.20);
        col += silverBlue * moonSpark * (u_dark > 0.5 ? 0.54 : 0.32);
        col += vec3(0.95, 0.98, 1.00) * moonPin * (u_dark > 0.5 ? 0.78 : 0.46);
    }

    // 4. 极克制的清透液脊高光（只勾勒最陡波锋边缘，让扭曲的云影唱绝对主角）
    if (waveEnergy > 0.01) {
        vec3 Hsky = normalize(vec3(-0.348, 0.816, 0.458) + V);
        float ridgeSpec = pow(max(dot(N, Hsky), 0.0001), 140.0) * waveEnergy;
        float troughLift = clamp(max(0.0, -slopeDelta) * 0.22, 0.0, 0.14) * waveEnergy;
        col += vec3(1.0, 0.996, 0.99) * ridgeSpec * (u_dark > 0.5 ? 0.34 : 0.24);
        col += mix(u_cloudLit, vec3(1.0), 0.30) * troughLift;
    }

    // 5. 寒冬四角极轻霜镜晕（仅在冬季柔和浮现，完全避开中央文字与卡片区）
    if (u_seasonFx.w > 0.01) {
        vec2 edgeD = (v_uv - 0.5) * vec2(1.9, 1.9);
        float cornerFrost = smoothstep(0.62, 1.28, length(edgeD)) * u_seasonFx.w;
        vec3 frostCol = u_dark > 0.5 ? vec3(0.46, 0.70, 0.96) : vec3(0.95, 0.985, 1.00);
        col = mix(col, frostCol, cornerFrost * (u_dark > 0.5 ? 0.14 : 0.24));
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
// 局部微弱波纹自然粘滞衰减阈值：低于该值的单个网格位置会就地平滑消融至 0，不影响屏幕其他位置的波纹
const LOCAL_VISCOUS_KNEE = 0.015;
const LOCAL_CELL_EPS = 0.00022;
// 仅当全屏所有网格均已就地耗散至肉眼绝对不可见（且已打包为全 128 零场）后才切回平静低功耗态
const SLEEP_PEAK_AMPLITUDE = 0.00038;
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

// 6 锚点 24 小时浅色通透镜湖调色盘（0:00 月宵最沉静深邃 → 5:45 破晓 → 9:00 清晨 → 13:00 晴空 → 17:45 暮金 → 20:15 蓝调）
const LIGHT_SKY_KEYS: readonly SkyKey[] = [
    {
        hour: 0.0,
        horizon: [0.645, 0.715, 0.848], midSky: [0.395, 0.510, 0.720], zenith: [0.180, 0.292, 0.525],
        sunTint: [0.850, 0.905, 0.985], cloudLit: [0.768, 0.825, 0.912], cloudShadow: [0.305, 0.405, 0.598],
        deepWater: [0.082, 0.155, 0.318], sunGlow: 0.14, cloudCover: 0.40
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
        horizon: [0.785, 0.808, 0.918], midSky: [0.515, 0.622, 0.838], zenith: [0.245, 0.390, 0.682],
        sunTint: [0.905, 0.700, 0.828], cloudLit: [0.912, 0.850, 0.912], cloudShadow: [0.435, 0.515, 0.728],
        deepWater: [0.118, 0.212, 0.432], sunGlow: 0.26, cloudCover: 0.42
    }
];

// 6 锚点 24 小时深色电影感天穹调色盘
const DARK_SKY_KEYS: readonly SkyKey[] = [
    {
        hour: 0.0,
        horizon: [0.020, 0.042, 0.098], midSky: [0.036, 0.076, 0.172], zenith: [0.012, 0.028, 0.072],
        sunTint: [0.440, 0.585, 0.840], cloudLit: [0.315, 0.455, 0.670], cloudShadow: [0.048, 0.092, 0.190],
        deepWater: [0.007, 0.018, 0.048], sunGlow: 0.20, cloudCover: 0.40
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

interface SeasonKey {
    dayOfYear: number;
    horizonShift: Vec3;
    midShift: Vec3;
    zenithShift: Vec3;
    sunShift: Vec3;
    cloudLitShift: Vec3;
    cloudShadowShift: Vec3;
    waterShift: Vec3;
    cloudCoverDelta: number;
    sunGlowDelta: number;
    sunriseHour: number;
    sunsetHour: number;
    sunElevBias: number;
    cirrusGain: number;
    starGain: number;
    breezeGain: number;
}

// 4 季节连续年度演化锚点（冬 1/15 → 春 4/15 → 夏 7/15 → 秋 10/15，365 天平滑闭合）
const SEASON_KEYS: readonly SeasonKey[] = [
    // 冬（冰蓝澄澈、低斜冷日、早暮星辉、静谧镜湖）
    {
        dayOfYear: 15,
        horizonShift: [-0.015, 0.004, 0.018],
        midShift: [-0.018, -0.008, 0.022],
        zenithShift: [-0.020, -0.014, 0.015],
        sunShift: [-0.030, -0.006, 0.028],
        cloudLitShift: [-0.010, -0.002, 0.012],
        cloudShadowShift: [-0.022, -0.010, 0.016],
        waterShift: [-0.018, 0.006, 0.022],
        cloudCoverDelta: -0.035,
        sunGlowDelta: -0.03,
        sunriseHour: 6.3,
        sunsetHour: 17.4,
        sunElevBias: -0.06,
        cirrusGain: 1.05,
        starGain: 1.32,
        breezeGain: 0.78
    },
    // 春（柔和粉晴暖雾、轻盈薄云、碧青晴水、和煦微风）
    {
        dayOfYear: 105,
        horizonShift: [0.032, 0.016, 0.006],
        midShift: [0.026, 0.034, 0.016],
        zenithShift: [0.016, 0.044, 0.026],
        sunShift: [0.028, 0.018, -0.010],
        cloudLitShift: [0.014, 0.008, 0.002],
        cloudShadowShift: [0.026, 0.024, 0.012],
        waterShift: [0.006, 0.042, 0.024],
        cloudCoverDelta: 0.018,
        sunGlowDelta: 0.03,
        sunriseHour: 5.5,
        sunsetHour: 18.5,
        sunElevBias: 0.01,
        cirrusGain: 1.15,
        starGain: 0.96,
        breezeGain: 1.04
    },
    // 夏（新海诚式饱和湛蓝高空、高悬艳阳、饱满耸立纯白积云、灵动夏风）
    {
        dayOfYear: 196,
        horizonShift: [-0.018, 0.012, 0.024],
        midShift: [-0.048, 0.010, 0.042],
        zenithShift: [-0.052, -0.010, 0.046],
        sunShift: [-0.008, 0.008, 0.014],
        cloudLitShift: [0.012, 0.012, 0.012],
        cloudShadowShift: [-0.028, 0.006, 0.034],
        waterShift: [-0.022, 0.026, 0.048],
        cloudCoverDelta: 0.055,
        sunGlowDelta: 0.02,
        sunriseHour: 4.9,
        sunsetHour: 19.3,
        sunElevBias: 0.08,
        cirrusGain: 0.85,
        starGain: 1.06,
        breezeGain: 1.24
    },
    // 秋（秋高气爽、高空漫卷云丝、琥珀香槟暖阳、清澈湛蓝天顶）
    {
        dayOfYear: 288,
        horizonShift: [0.048, 0.008, -0.048],
        midShift: [0.028, -0.008, -0.036],
        zenithShift: [-0.010, -0.006, 0.012],
        sunShift: [0.058, 0.006, -0.068],
        cloudLitShift: [0.028, 0.004, -0.032],
        cloudShadowShift: [0.020, -0.004, -0.016],
        waterShift: [0.022, 0.006, -0.018],
        cloudCoverDelta: -0.032,
        sunGlowDelta: 0.08,
        sunriseHour: 5.9,
        sunsetHour: 17.9,
        sunElevBias: -0.02,
        cirrusGain: 1.62,
        starGain: 1.18,
        breezeGain: 0.96
    }
];

const SEASON_PRESETS: readonly { dayOfYear: number; icon: string; name: string }[] = [
    { dayOfYear: 105, icon: "🌸", name: "春" },
    { dayOfYear: 196, icon: "☀️", name: "夏" },
    { dayOfYear: 288, icon: "🍁", name: "秋" },
    { dayOfYear: 15, icon: "❄️", name: "冬" }
];

function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mix3(a: Vec3, b: Vec3, k: number): [number, number, number] {
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function add3Clamped(base: Vec3, delta: Vec3, scale: number): [number, number, number] {
    return [
        clamp01(base[0] + delta[0] * scale),
        clamp01(base[1] + delta[1] * scale),
        clamp01(base[2] + delta[2] * scale)
    ];
}

function norm3(x: number, y: number, z: number): [number, number, number] {
    const inv = 1 / Math.hypot(x, y, z);
    return [x * inv, y * inv, z * inv];
}

function getLocalDayOfYear(): number {
    const now = new Date();
    const start = new Date(now.getFullYear(), 0, 1);
    return (now.getTime() - start.getTime()) / 86400000;
}

function describeSeason(dayOfYear: number): { index: number; icon: string; name: string } {
    const d = ((dayOfYear % 365) + 365) % 365;
    if (d >= 60 && d < 151) return { index: 0, icon: "🌸", name: "春" };
    if (d >= 151 && d < 243) return { index: 1, icon: "☀️", name: "夏" };
    if (d >= 243 && d < 334) return { index: 2, icon: "🍁", name: "秋" };
    return { index: 3, icon: "❄️", name: "冬" };
}

function getWinterWeight(dayOfYear: number): number {
    const d = ((dayOfYear % 365) + 365) % 365;
    // 以 1 月 15 日为冬日峰值，11 月中旬柔和淡入、3 月初柔和淡出
    const dist = Math.min(Math.abs(d - 15), 365 - Math.abs(d - 15));
    return 1 - smoothstep(18, 62, dist);
}

function evaluateSeason(dayOfYear: number) {
    const d = ((dayOfYear % 365) + 365) % 365;
    let idx = SEASON_KEYS.length - 1;
    for (let i = 0; i < SEASON_KEYS.length; i++) {
        const nextIdx = (i + 1) % SEASON_KEYS.length;
        const start = SEASON_KEYS[i].dayOfYear;
        const end = SEASON_KEYS[nextIdx].dayOfYear;
        if (start < end ? (d >= start && d < end) : (d >= start || d < end)) {
            idx = i;
            break;
        }
    }
    const a = SEASON_KEYS[idx];
    const b = SEASON_KEYS[(idx + 1) % SEASON_KEYS.length];
    const span = b.dayOfYear > a.dayOfYear ? b.dayOfYear - a.dayOfYear : 365 - a.dayOfYear + b.dayOfYear;
    const dist = d >= a.dayOfYear ? d - a.dayOfYear : 365 - a.dayOfYear + d;
    const k = smoothstep(0, 1, dist / span);

    return {
        horizonShift: mix3(a.horizonShift, b.horizonShift, k),
        midShift: mix3(a.midShift, b.midShift, k),
        zenithShift: mix3(a.zenithShift, b.zenithShift, k),
        sunShift: mix3(a.sunShift, b.sunShift, k),
        cloudLitShift: mix3(a.cloudLitShift, b.cloudLitShift, k),
        cloudShadowShift: mix3(a.cloudShadowShift, b.cloudShadowShift, k),
        waterShift: mix3(a.waterShift, b.waterShift, k),
        cloudCoverDelta: a.cloudCoverDelta + (b.cloudCoverDelta - a.cloudCoverDelta) * k,
        sunGlowDelta: a.sunGlowDelta + (b.sunGlowDelta - a.sunGlowDelta) * k,
        sunriseHour: a.sunriseHour + (b.sunriseHour - a.sunriseHour) * k,
        sunsetHour: a.sunsetHour + (b.sunsetHour - a.sunsetHour) * k,
        sunElevBias: a.sunElevBias + (b.sunElevBias - a.sunElevBias) * k,
        cirrusGain: a.cirrusGain + (b.cirrusGain - a.cirrusGain) * k,
        starGain: a.starGain + (b.starGain - a.starGain) * k,
        breezeGain: a.breezeGain + (b.breezeGain - a.breezeGain) * k
    };
}

function evaluateSkyUniforms(hour: number, dayOfYear: number, dark: boolean) {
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

    const season = evaluateSeason(dayOfYear);
    const dayVis = smoothstep(season.sunriseHour - 0.5, season.sunriseHour + 1.1, h)
        * (1 - smoothstep(season.sunsetHour - 0.4, season.sunsetHour + 1.2, h));
    const nightVis = 1 - dayVis;

    const daySpan = Math.max(8, season.sunsetHour - season.sunriseHour + 1.0);
    const sunPhase = Math.max(0, Math.min(1, (h - (season.sunriseHour - 0.4)) / daySpan));
    const sunArc = Math.sin(sunPhase * Math.PI);
    const sunElev = Math.max(0.08, 0.11 + (0.31 + season.sunElevBias) * sunArc);
    const sunDir = norm3(-0.82 + 1.64 * sunPhase, sunElev, 1.0);

    const nightStart = season.sunsetHour + 0.6;
    const nightSpan = Math.max(8, 24 - daySpan + 1.0);
    const nightPhase = Math.max(0, Math.min(1, (((h - nightStart) % 24) + 24) % 24 / nightSpan));
    const moonArc = Math.sin(nightPhase * Math.PI);
    // 月亮稳稳映在右上角澄澈开阔镜湖区（自然避开中央 Index 主标、搜索栏与 Bento 卡片）
    const moonDir = norm3(0.36 - 0.11 * nightPhase, 0.29 + 0.10 * moonArc, 1.0);

    // 深色模式下色温偏移略收敛（0.55x），保持暗夜高级感与文字对比度
    const colorScale = dark ? 0.55 : 1.0;

    return {
        horizon: add3Clamped(mix3(a.horizon, b.horizon, k), season.horizonShift, colorScale),
        midSky: add3Clamped(mix3(a.midSky, b.midSky, k), season.midShift, colorScale),
        zenith: add3Clamped(mix3(a.zenith, b.zenith, k), season.zenithShift, colorScale),
        sunTint: add3Clamped(mix3(a.sunTint, b.sunTint, k), season.sunShift, colorScale),
        cloudLit: add3Clamped(mix3(a.cloudLit, b.cloudLit, k), season.cloudLitShift, colorScale),
        cloudShadow: add3Clamped(mix3(a.cloudShadow, b.cloudShadow, k), season.cloudShadowShift, colorScale),
        deepWater: add3Clamped(mix3(a.deepWater, b.deepWater, k), season.waterShift, colorScale),
        sunGlow: clamp01(a.sunGlow + (b.sunGlow - a.sunGlow) * k + season.sunGlowDelta),
        cloudCover: Math.max(0.28, Math.min(0.54, a.cloudCover + (b.cloudCover - a.cloudCover) * k + season.cloudCoverDelta)),
        dayVis,
        nightVis,
        sunDir,
        moonDir,
        domLightDir: dayVis >= 0.5 ? sunDir : moonDir,
        cirrusGain: season.cirrusGain,
        starGain: season.starGain,
        breezeGain: season.breezeGain,
        winterFrost: getWinterWeight(dayOfYear)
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
    return 128 + Math.round(s * 127);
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

// 仅主页专属毛玻璃实体卡片（.indexos-glass-panel）与搜索胶囊（.omni-pill）纳入水波反弹边界；
// 思源原生块不再参与水波反弹，避免无明确边界时出现突兀的“空气墙”。
const SOLID_OBSTACLE_SELECTOR = ".protyle-wysiwyg .indexos-glass-panel, .protyle-wysiwyg .omni-pill";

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
    private uSeasonFx: WebGLUniformLocation | null = null;

    // 左下角 24 小时昼夜 + 四季预览胶囊 DOM
    private skyBar: HTMLDivElement | null = null;
    private skySeasonBtn: HTMLButtonElement | null = null;
    private skyLabelEl: HTMLSpanElement | null = null;
    private skyRangeEl: HTMLInputElement | null = null;
    private skyResetBtn: HTMLButtonElement | null = null;
    private previewHour: number | null = null;
    private previewDayOfYear: number | null = null;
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
        bar.setAttribute("aria-label", "昼夜与四季天色实时预览");

        const seasonBtn = document.createElement("button");
        seasonBtn.type = "button";
        seasonBtn.className = "indexos-home-sky-bar__season";
        seasonBtn.title = "点击切换预览四季（春 / 夏 / 秋 / 冬）";
        seasonBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const curDay = this.previewDayOfYear ?? getLocalDayOfYear();
            const curSeason = describeSeason(curDay);
            const nextPreset = SEASON_PRESETS[(curSeason.index + 1) % SEASON_PRESETS.length];
            this.previewDayOfYear = nextPreset.dayOfYear;
            this.syncSkyBarReadout(true);
            this.renderOnce();
        });

        const sep = document.createElement("span");
        sep.className = "indexos-home-sky-bar__sep";
        sep.setAttribute("aria-hidden", "true");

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
        resetBtn.title = "恢复跟随当前系统日期与时间";
        resetBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            this.previewHour = null;
            this.previewDayOfYear = null;
            this.syncSkyBarReadout(true);
            this.renderOnce();
        });

        bar.append(seasonBtn, sep, label, range, resetBtn);
        this.host.appendChild(bar);

        this.skyBar = bar;
        this.skySeasonBtn = seasonBtn;
        this.skyLabelEl = label;
        this.skyRangeEl = range;
        this.skyResetBtn = resetBtn;
        this.syncSkyBarReadout(true);
    }

    private syncSkyBarReadout(force = false): void {
        if (!this.skyBar || !this.skySeasonBtn || !this.skyLabelEl || !this.skyRangeEl || !this.skyResetBtn) return;
        const h = this.previewHour ?? getLocalDayHour();
        const d = this.previewDayOfYear ?? getLocalDayOfYear();
        const minuteBucket = Math.floor(h * 60);
        if (!force && minuteBucket === this.lastSkyLabelMin) return;
        this.lastSkyLabelMin = minuteBucket;

        const season = describeSeason(d);
        this.skySeasonBtn.textContent = `${season.icon} ${season.name}`;
        this.skySeasonBtn.classList.toggle("is-override", this.previewDayOfYear !== null);

        const phase = describeSkyPhase(h);
        this.skyLabelEl.textContent = `${phase.icon} ${formatHourClock(h)} ${phase.name}`;
        if (this.previewHour === null) {
            this.skyRangeEl.value = h.toFixed(2);
        }
        const isOverridden = this.previewHour !== null || this.previewDayOfYear !== null;
        this.skyResetBtn.classList.toggle("is-override", isOverridden);
        this.skyResetBtn.disabled = !isOverridden;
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
        this.uSeasonFx = gl.getUniformLocation(prog, "u_seasonFx");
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
        this.skyBar?.remove();
        this.skyBar = null;
        this.skySeasonBtn = null;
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
     * 扫描主页专属卡片与搜索框，按真实圆角矩形轮廓栅格化到 obstacleMask，供波动方程做 Robin 阻尼反射。
     */
    private refreshObstacleMask(): void {
        if (this.simW <= 0 || this.simH <= 0) return;
        this.obstaclesDirty = false;
        const mask = this.obstacleMask;
        mask.fill(0);

        const hostRect = this.host.getBoundingClientRect();
        if (hostRect.width <= 0 || hostRect.height <= 0) return;

        const targets = this.host.querySelectorAll<HTMLElement>(SOLID_OBSTACLE_SELECTOR);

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

            const cs = window.getComputedStyle(el);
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
        // 点击落在主页实体卡片、搜索框、AV 数据库或控制条内部时不触发水面点击涟漪
        if (target?.closest(`.${SKY_BAR_CLASS}, .indexos-home-corner-bar, ${SOLID_OBSTACLE_SELECTOR}, .protyle-wysiwyg .av`)) return;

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
     * 8 邻域各向同性二维波动方程 + Robin 阻尼反射边界（返回全屏最大局部振幅，避免提前截断）。
     */
    private stepWavePDE(): number {
        const sw = this.simW;
        const sh = this.simH;
        const h1 = this.h1;
        const h2 = this.h2;
        const mask = this.obstacleMask;
        let maxAmp = 0;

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

                let val: number;
                if (
                    (mask[iL] | mask[iR] | mask[iU] | mask[iD] | mask[iUL] | mask[iUR] | mask[iDL] | mask[iDR]) === 0
                ) {
                    const avg = 0.20 * (h1[iL] + h1[iR] + h1[iU] + h1[iD]) + 0.05 * (h1[iUL] + h1[iUR] + h1[iDL] + h1[iDR]);
                    val = (avg * 2.0 - h2[i]) * WAVE_DAMPING;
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
                    val = (avg * 2.0 - h2[i]) * BOUNDARY_DAMPING;
                }
                let a = val < 0 ? -val : val;
                // 局部低幅粘滞收尾：强度低于阈值的位置就地加速平滑耗散归零，不搞全局一刀切
                if (a < LOCAL_VISCOUS_KNEE) {
                    const prevA = h1[i] < 0 ? -h1[i] : h1[i];
                    if (a < LOCAL_CELL_EPS && prevA < LOCAL_CELL_EPS) {
                        val = 0;
                        a = 0;
                    } else {
                        val *= 0.935 + 0.065 * (a / LOCAL_VISCOUS_KNEE);
                        a = val < 0 ? -val : val;
                    }
                }
                h2[i] = val;
                if (a > maxAmp) maxAmp = a;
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
                let val = (avg * 2.0 - h2[i]) * BOUNDARY_DAMPING;
                let a = val < 0 ? -val : val;
                if (a < LOCAL_VISCOUS_KNEE) {
                    const prevA = h1[i] < 0 ? -h1[i] : h1[i];
                    if (a < LOCAL_CELL_EPS && prevA < LOCAL_CELL_EPS) {
                        val = 0;
                        a = 0;
                    } else {
                        val *= 0.935 + 0.065 * (a / LOCAL_VISCOUS_KNEE);
                        a = val < 0 ? -val : val;
                    }
                }
                h2[i] = val;
                if (a > maxAmp) maxAmp = a;
            }
        }

        this.h1 = h2;
        this.h2 = h1;
        return maxAmp;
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
                const localMag = Math.max(Math.abs(hc), Math.abs(nx), Math.abs(ny));
                // 逐位置柔膝淡出：某个位置的波纹强度降到微弱区时独立平滑归零（128），彻底无阶梯感与全局突停感
                const fade = smoothstep(0.0012, 0.011, localMag);
                if (fade <= 0) {
                    px[off] = 128;
                    px[off + 1] = 128;
                    px[off + 2] = 128;
                    continue;
                }
                const hv = Math.max(-1, Math.min(1, hc)) * fade;

                px[off] = encodeWaveSlopeByte(nx * fade);
                px[off + 1] = encodeWaveSlopeByte(ny * fade);
                px[off + 2] = 128 + Math.round(hv * 127);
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
        const dayOfYear = this.previewDayOfYear ?? getLocalDayOfYear();
        const dark = isDarkTheme();
        const sky = evaluateSkyUniforms(dayHour, dayOfYear, dark);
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
        gl.uniform4f(this.uSeasonFx, sky.cirrusGain, sky.starGain, sky.breezeGain, sky.winterFrost);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        if (this.previewHour === null && this.previewDayOfYear === null) {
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

            let maxAmp = 1;
            let steps = 0;
            while (this.simAccum >= FIXED_DT - 0.001 && steps < 2) {
                maxAmp = this.stepWavePDE();
                this.simAccum = Math.max(0, this.simAccum - FIXED_DT);
                steps++;
            }

            if (steps > 0) {
                if (maxAmp < SLEEP_PEAK_AMPLITUDE && this.pendingRebounds.length === 0) {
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
