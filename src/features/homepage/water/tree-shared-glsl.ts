/**
 * water/tree-shared-glsl.ts
 *
 * 树枝、树冠动态叶片（leaf-mesh.ts）与双投影 3D 落叶/春樱（surface-leaves.ts）的唯一共享运动学与固有色素真源：
 * 1. 坐标系映射常数（左上角树冠空间 baseUv ↔ 屏幕空间 uv）
 * 2. 纯解析三级风动方程 `evalTreeBranchSway`（VS/FS 100% 等价，零纹理采样）
 * 3. 统一植物固有日间色素 `evalLeafBasePigment`（银杏偏黄绿柠檬金 + 外缘焦褐枯化；红枫偏翠绿绯红 + 深茶褐枯化），
 *    令树冠叶片与落水双投影叶片色相 100% 同源，绝不脱节！
 */

export const TREE_UV_SCALE_X = 0.64;
export const TREE_UV_SCALE_Y = 0.60;

/**
 * 共享 GLSL 三级物理风动函数（同时注入 shaders.ts 片元着色器与 leaf-mesh.ts 顶点着色器）：
 * - Tier 1：主枝顺风弹性弯折（根部粗干由 coarseWood 与 dRoot 双重锚定）
 * - Tier 2：外梢细枝柔韧摆动与回弹（寒冬厚雪覆盖时自然阻尼变沉稳）
 * - 所有时间频率均为 0.05 的精确整数倍，与 water-canvas.ts 的 swayPeriod = 2π / 0.05 无缝整周期闭合
 */
export const TREE_SWAY_GLSL = `
vec2 evalTreeBranchSway(
    vec2 baseUv,
    float coarseWood,
    float snowCover,
    float windStrength,
    float wt,
    vec2 windBaseDir,
    vec4 seed,
    out float outGust,
    out vec2 outWindDir,
    out vec2 outWindPerp,
    out float outEddyPhase
) {
    float windNorm = clamp((windStrength - 0.30) / 1.70, 0.0, 1.0);
    float stormExtra = max(0.0, windStrength - 2.0) * 0.35;
    vec2 wBase = normalize(windBaseDir + vec2(0.0001, 0.0));

    float gustWave = 0.50
        + 0.28 * sin(wt * 0.45 - dot(baseUv, wBase) * 2.5 + seed.x * 6.28318)
        + 0.22 * cos(wt * 0.75 + (baseUv.x - baseUv.y) * 2.1 + seed.y * 6.28318);
    outGust = smoothstep(mix(0.42, 0.16, windNorm), mix(0.80, 0.58, windNorm), gustWave);

    float eddyA = sin(wt * 0.60 + baseUv.x * 3.1 - baseUv.y * 2.7 + seed.z * 6.28318);
    float eddyB = cos(wt * 0.85 - baseUv.x * 2.6 + baseUv.y * 3.3 + seed.w * 6.28318);
    outEddyPhase = eddyA * 1.15 + eddyB * 0.85;

    float veerAng = (eddyA * 0.58 + eddyB * 0.42) * (0.14 + 0.09 * windNorm);
    float vc = cos(veerAng);
    float vs = sin(veerAng);
    outWindDir = vec2(wBase.x * vc - wBase.y * vs, wBase.x * vs + wBase.y * vc);
    outWindPerp = vec2(-outWindDir.y, outWindDir.x);

    vec2 fromRoot = baseUv - vec2(0.03, 0.03);
    float dRoot = length(fromRoot);
    vec2 radDir = fromRoot / max(0.04, dRoot);
    vec2 tanDir = vec2(-radDir.y, radDir.x);

    float rootFree = smoothstep(0.10, 0.34, dRoot);
    float boughFlex = rootFree * clamp(dRoot * dRoot * 0.95, 0.0, 1.0) * (1.0 - smoothstep(0.48, 0.86, coarseWood) * 0.82);
    float twigFlex = smoothstep(0.18, 0.48, dRoot) * (1.0 - smoothstep(0.36, 0.76, coarseWood));
    float snowDamp = mix(1.0, 0.82, snowCover);

    float boughWave = sin(wt * 0.95 + (baseUv.x - baseUv.y) * 2.2 + eddyA * 1.2 + seed.x * 6.28318);
    float boughGustPush = (0.40 + 0.75 * outGust) * (windNorm * 0.78 + stormExtra * 0.45);
    float boughOsc = boughWave * (0.32 + 0.58 * windNorm + 0.30 * outGust) * (0.42 + 0.58 * windNorm);
    vec2 boughDir = dot(outWindDir, tanDir) * tanDir + outWindDir * 0.20;
    vec2 boughDisp = boughDir * ((boughGustPush * 0.0085 + boughOsc * 0.0065) * boughFlex);

    float twigPh1 = wt * 1.85 + baseUv.x * 3.8 + baseUv.y * 3.2 + eddyA * 1.5 + seed.y * 6.28318;
    float twigPh2 = wt * 2.85 - baseUv.x * 4.8 + baseUv.y * 5.2 + eddyB * 1.7 + seed.z * 6.28318;
    float twigSwing = sin(twigPh1) * 0.66 + sin(twigPh2) * 0.34;
    float twigCross = cos(twigPh1 + 0.9) * 0.60 + sin(twigPh2 + 1.4) * 0.40;
    float twigMeanBend = (0.35 + 0.80 * outGust) * (0.0025 + 0.0120 * windNorm + 0.0060 * stormExtra);
    float twigOscAmp = (0.0030 + 0.0095 * windNorm + 0.0045 * stormExtra) * (0.60 + 0.62 * outGust) * snowDamp;
    vec2 fineTwigDisp = (
        outWindDir * (twigMeanBend + twigSwing * twigOscAmp) +
        outWindPerp * (twigCross * twigOscAmp * 0.40)
    ) * twigFlex;

    return boughDisp + fineTwigDisp;
}
`;

/**
 * 共享 GLSL 红枫（红绿系）与银杏（黄绿系）固有日间季节色素与干枯叶斑函数（唯一真源）：
 * - 红枫（isTree2 < 0.5）：深翠绿 → 绯红/酒红 → 焦茶深褐
 * - 银杏（isTree2 > 0.5）：鲜嫩黄绿 → 柠檬青黄/明黄绿（明显区别于红枫的红橘系！）→ 扇芯枯卡其橄榄黄 + 扇缘先焦褐
 */
export const LEAF_PIGMENT_GLSL = `
vec3 evalLeafBasePigment(
    float isTree2,
    float localTone,
    float isBud,
    float indivWither,
    float leafRand,
    vec2 cellUv,
    vec4 seasonWeights
) {
    float sp = seasonWeights.x;
    float su = seasonWeights.y;
    float au = seasonWeights.z;
    float wi = seasonWeights.w;

    // 春芽：红枫嫩翠微带青碧，银杏嫩鹅黄绿
    vec3 spMaple = mix(vec3(0.38, 0.66, 0.35), vec3(0.58, 0.78, 0.42), localTone);
    vec3 spGinkgo = mix(vec3(0.56, 0.78, 0.30), vec3(0.78, 0.88, 0.40), localTone);
    vec3 springCol = mix(spMaple, spGinkgo, isTree2);
    if (isBud > 0.5) return springCol;

    // 盛夏：红枫深邃翠绿，银杏清透黄绿（显著拉开红绿 vs 黄绿树种层次）
    vec3 suMaple = mix(vec3(0.08, 0.28, 0.18), vec3(0.20, 0.52, 0.28), smoothstep(0.08, 0.72, localTone));
    suMaple = mix(suMaple, vec3(0.35, 0.65, 0.32), smoothstep(0.70, 1.00, localTone));

    vec3 suGinkgo = mix(vec3(0.22, 0.45, 0.20), vec3(0.46, 0.68, 0.24), smoothstep(0.08, 0.72, localTone));
    suGinkgo = mix(suGinkgo, vec3(0.68, 0.82, 0.30), smoothstep(0.70, 1.00, localTone));
    vec3 summerCol = mix(suMaple, suGinkgo, isTree2);

    // 深秋：红枫炽烈酒红→京都绯红；银杏偏青柠檬黄绿→清亮明黄（绝不偏红橘！）
    vec3 auMaple = mix(vec3(0.42, 0.06, 0.09), vec3(0.84, 0.18, 0.13), smoothstep(0.08, 0.68, localTone));
    auMaple = mix(auMaple, vec3(0.94, 0.34, 0.16), smoothstep(0.68, 1.00, localTone));

    vec3 auGinkgo = mix(vec3(0.64, 0.68, 0.16), vec3(0.86, 0.82, 0.20), smoothstep(0.08, 0.70, localTone));
    auGinkgo = mix(auGinkgo, vec3(0.95, 0.90, 0.30), smoothstep(0.70, 1.00, localTone));
    vec3 autumnCol = mix(auMaple, auGinkgo, isTree2);

    float leafAuShift = (leafRand - 0.5) * 0.26;
    float wSpring = sp;
    float wSummer = max(0.0, su - leafAuShift * au);
    float wAutumn = max(0.0, au + leafAuShift * su) + wi * (1.0 - smoothstep(0.0, 0.15, sp));
    float foliageSum = max(0.001, wSpring + wSummer + wAutumn);
    vec3 col = (springCol * wSpring + summerCol * wSummer + autumnCol * wAutumn) / foliageSum;

    if (indivWither > 0.01) {
        // 枯叶：红枫转暗焦茶红褐；银杏扇芯保留黯淡枯黄绿/卡其橄榄、扇缘率先焦褐（参照真实银杏落叶！）
        vec3 dryMaple = mix(vec3(0.14, 0.08, 0.06), vec3(0.28, 0.15, 0.09), smoothstep(0.08, 0.92, localTone));
        vec3 dryGinkgoCore = mix(vec3(0.32, 0.30, 0.15), vec3(0.48, 0.44, 0.21), smoothstep(0.08, 0.92, localTone));
        vec3 dryGinkgoRim = vec3(0.22, 0.15, 0.09);

        // 银杏叶扇缘（cellUv.x 越靠近右缘 0.88 越先焦枯）+ 局部干枯叶斑
        float rimDist = smoothstep(0.46, 0.86, cellUv.x) + smoothstep(0.26, 0.48, abs(cellUv.y - 0.50)) * 0.45;
        float spotN = sin(cellUv.x * 18.0 + leafRand * 27.0) * cos(cellUv.y * 20.0 - leafRand * 15.0) * 0.5 + 0.5;
        float rimBrown = clamp(rimDist * 0.82 + spotN * 0.24, 0.0, 1.0);
        vec3 dryGinkgo = mix(dryGinkgoCore, dryGinkgoRim, smoothstep(0.30, 0.88, rimBrown));
        vec3 dryCol = mix(dryMaple, dryGinkgo, isTree2);

        float blight = smoothstep(0.60 - indivWither * 0.42, 0.88 - indivWither * 0.34, spotN * 0.52 + rimDist * 0.58)
                     * smoothstep(0.10, 0.58, indivWither);

        col = mix(col, dryCol, smoothstep(0.12, 0.86, indivWither));
        col = mix(col, vec3(0.11, 0.075, 0.048), blight * 0.46);
    }

    return col;
}
`;
