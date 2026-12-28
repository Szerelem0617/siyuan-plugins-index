/**
 * water/leaf-mesh.ts
 *
 * 独立动态 3D 叶片 GPU 网格 + 离屏 FBO 渲染器（WebGL1 零扩展，单次 Draw Call）：
 * - 每片叶子拥有独立顶点四边形与物理身份：春芽舒展长大、微风绕叶柄高频轻颤、深秋逐片原位脱离飘散、时光倒流逆风归枝；
 * - 严格单一真源（SSOT）分工：
 *   1. 风动运动学 100% 复用 `tree-shared-glsl.ts` 的 `evalTreeBranchSway`，确保狂风下挂枝叶片与主着色器细梢严丝合缝；
 *   2. 本模块只输出「固有日间季节色素（预乘 Alpha）」到离屏 FBO，绝不重复编写夕阳/蓝调/月夜/云荫/暗色/雾气光照——
 *      全部大气色温与水波折射由 `shaders.ts` 的统一树体光照管线一次性合成，彻底杜绝双处调色脱节！
 */

import { linkWebGLProgram } from "./gl-utils";
import type { TreeAssets } from "./tree-atlas";
import { LEAF_PIGMENT_GLSL, TREE_SWAY_GLSL, TREE_UV_SCALE_X, TREE_UV_SCALE_Y } from "./tree-shared-glsl";

export interface DetachedTreeLeafHandoff {
    readonly anchorU: number;
    readonly anchorV: number;
    readonly treeId: 0 | 1;
    readonly tone: number;
    readonly wither: number;
    readonly angle: number;
}

const STATIC_STRIDE_FLOATS = 16; // a_anchor(4) + a_corner(4) + a_props(4) + a_life(4)
const FLIGHT_STRIDE_FLOATS = 2;  // a_flight(2): [stateCode, eventTime]

// a_flight.x 编码协议（零额外顶点属性）：
// - 0.0           ：正常季节物候（挂枝生长 / 静态显隐）
// - (0, 50)       ：向前离枝飘落（值 = 飞行时长秒）
// - (-50, 0)      ：向后逆风归枝（绝对值 = 飞行时长秒）
// - [100, 500)    ：原地优雅消隐（值 - 100 = 淡出时长秒，快拉时间时超出飞叶预算的叶片走此路径）
// - (-500, -100]  ：原地优雅浮现（|值| - 100 = 淡入时长秒，回拨时间时主体树冠轻柔浮现）
// - >= 900.0      ：大风吹落后永久离枝隐藏（直至日期变更复位）
const FADE_CODE_OFFSET = 100.0;
const HIDDEN_CODE = 999.0;

// 拉动时间时的空中飞叶克制配额（少量精选落叶飘飞，其余原地浮现/消隐，绝不杂乱遮挡时钟）
const MAX_AIRBORNE_FALL = 42;
const MAX_AIRBORNE_RETURN = 26;
const FALL_TOKEN_RATE_PER_SEC = 13.0;
const RETURN_TOKEN_RATE_PER_SEC = 8.5;
const FALL_TOKEN_BURST_CAP = 22.0;
const RETURN_TOKEN_BURST_CAP = 14.0;

const LEAF_VERT_SRC = `
precision highp float;

attribute vec4 a_anchor;
attribute vec4 a_corner;
attribute vec4 a_props;
attribute vec4 a_life;
attribute vec2 a_flight;

uniform float u_aspect;
uniform float u_dayOfYear;
uniform float u_simTime;
uniform float u_snowCover;
uniform float u_windStrength;
uniform float u_swayTime;
uniform vec2 u_windDir;
uniform vec4 u_seed;
uniform float u_witherAmt;
uniform float u_treeGrowth;

varying vec2 v_spriteUv;
varying vec4 v_leafInfo;
varying vec3 v_fx;

${TREE_SWAY_GLSL}

void main() {
    float sproutDay = a_life.x;
    float dropDay = a_life.y;
    float rand1 = a_life.z;
    float rand2 = a_life.w;
    float isBud = step(1.5, a_props.x);
    float isTree2 = step(0.5, a_props.x - isBud * 2.0);
    float branchBirth = a_props.w;
    float flightCode = a_flight.x;
    float eventTime = a_flight.y;

    float branchGrowVis = smoothstep(branchBirth + 0.004, branchBirth + 0.068, u_treeGrowth);
    if (branchGrowVis <= 0.005) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        return;
    }

    float flightT = 0.0;
    float flightAge = 0.0;
    float visScale = 1.0;
    float flightAlpha = 1.0;

    float absCode = abs(flightCode);
    if (flightCode > 900.0) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        return;
    } else if (absCode >= 100.0) {
        // 原地轻柔消隐 / 浮现（快拉时间超出飞叶预算时使用，保持画面清雅克制）
        float fadeDur = absCode - 100.0;
        float age = u_simTime - eventTime;
        if (flightCode > 0.0) {
            if (age >= fadeDur) {
                gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
                return;
            }
            if (age > 0.0) {
                float p = age / fadeDur;
                flightAlpha = smoothstep(1.0, 0.0, p);
                visScale = mix(1.0, 0.86, p);
            }
        } else {
            if (age <= 0.0) {
                gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
                return;
            }
            if (age < fadeDur) {
                float p = age / fadeDur;
                flightAlpha = smoothstep(0.0, 1.0, p);
                visScale = mix(0.86, 1.0, p);
            }
        }
    } else if (absCode > 0.001) {
        // 真实离枝飘落 / 逆风归枝
        float dur = absCode;
        float age = u_simTime - eventTime;
        if (flightCode > 0.0) {
            if (age >= dur) {
                gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
                return;
            }
            if (age > 0.0) {
                flightAge = age;
                flightT = age / dur;
                flightAlpha = smoothstep(1.0, 0.72, flightT);
            }
        } else {
            if (age <= 0.0) {
                gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
                return;
            }
            if (age < dur) {
                flightAge = dur - age;
                flightT = flightAge / dur;
                flightAlpha = smoothstep(1.0, 0.74, flightT);
            }
        }
    } else {
        if (u_dayOfYear < sproutDay || u_dayOfYear >= dropDay) {
            gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
            return;
        }
        if (isBud > 0.5) {
            visScale = smoothstep(sproutDay, sproutDay + 10.0, u_dayOfYear)
                     * smoothstep(dropDay, dropDay - 12.0, u_dayOfYear);
        } else {
            float grow = smoothstep(sproutDay, sproutDay + 18.0, u_dayOfYear);
            visScale = mix(0.18, 1.0, grow);
        }
        if (visScale <= 0.01) {
            gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
            return;
        }
    }

    vec2 baseUv = a_anchor.xy;
    float treeGust;
    vec2 windDir;
    vec2 windPerp;
    float eddyPhase;
    vec2 branchDisp = evalTreeBranchSway(
        baseUv,
        a_props.z,
        u_snowCover,
        u_windStrength,
        u_swayTime,
        u_windDir,
        u_seed,
        treeGust,
        windDir,
        windPerp,
        eddyPhase
    );

    float windNorm = clamp((u_windStrength - 0.30) / 1.70, 0.0, 1.0);
    float stormExtra = max(0.0, u_windStrength - 2.0) * 0.35;
    float dRoot = length(baseUv - vec2(0.03, 0.03));
    float leafFlex = smoothstep(0.14, 0.40, dRoot) * (1.0 - smoothstep(0.45, 0.82, a_props.z) * 0.55);

    // 单叶独立枯萎进度（9月末起先边缘起枯斑，临近自身 dropDay 彻底转为焦枯卷缩残叶）
    float dropProximity = (u_dayOfYear >= 250.0 && u_dayOfYear < 355.0)
        ? smoothstep(26.0, 2.0, dropDay - u_dayOfYear)
        : 0.0;
    float baseWither = clamp(u_witherAmt * 1.12 + (318.0 - dropDay) * 0.007, 0.0, 1.0)
                     * smoothstep(0.01, 0.14, u_witherAmt);
    float indivWither = isBud > 0.5 ? 0.0 : clamp(max(baseWither, dropProximity * 0.90), 0.0, 1.0);
    float dryCurl = smoothstep(0.28, 0.96, indivWither);

    // Tier 3：叶柄严格钉扎细枝（平移微振压至亚像素级 <0.6px），用绕叶柄转动表现鲜活微颤；干枯叶转僵脆轻颤
    float lf1 = sin(u_swayTime * 4.80 + baseUv.x * 19.0 - baseUv.y * 16.0 + rand1 * 6.28318 + eddyPhase);
    float lf2 = cos(u_swayTime * 6.80 - baseUv.x * 23.0 + baseUv.y * 21.0 + rand2 * 6.28318 - eddyPhase);
    float supple = mix(1.0, 0.42, dryCurl);
    float microVib = (0.00025 + 0.00075 * windNorm + 0.00040 * stormExtra) * (0.55 + 0.70 * treeGust) * leafFlex * supple;
    vec2 attachFlutter = (windDir * (0.35 + lf1 * 0.65) + windPerp * (lf2 * 0.80)) * microVib;
    float attachRotJitter = (lf1 * 0.58 + lf2 * 0.42) * (0.09 + 0.20 * windNorm + 0.10 * treeGust) * leafFlex * supple;
    float attachShimmer = (lf1 * 0.55 + lf2 * 0.45) * (0.032 + 0.075 * windNorm + 0.050 * treeGust) * leafFlex * supple;

    float attachWeight = exp(-flightAge * 3.4);
    vec2 anchorMoved = baseUv + (branchDisp + attachFlutter) * attachWeight;
    vec2 screenCenter = vec2(anchorMoved.x * ${TREE_UV_SCALE_X.toFixed(2)} / u_aspect, anchorMoved.y * ${TREE_UV_SCALE_Y.toFixed(2)});

    // 枯叶失去膨压：角度向重力垂落方向 (-2.356 rad = 倒影中下垂轴) 萎垂折叠，且叶片略微卷缩萎小
    float droopDelta = atan(sin(-2.35619 - a_anchor.w), cos(-2.35619 - a_anchor.w));
    float leafAngle = a_anchor.w + droopDelta * (0.34 * dryCurl * attachWeight) + (rand2 - 0.5) * 0.22 * dryCurl + attachRotJitter * attachWeight;
    vec2 localCorner = a_corner.xy;
    localCorner.y *= mix(1.0, 0.78 + 0.14 * rand1, dryCurl);
    visScale *= mix(1.0, 0.84 + 0.08 * rand2, dryCurl);
    float shimmer = attachShimmer * attachWeight;

    // 脱落态：真实空气动力学 S 形滑翔 + 3D 翻转俯仰压缩 + 支点平滑移至叶片重心
    if (flightT > 0.0001) {
        float swayEnv = smoothstep(0.0, 0.48, flightAge);
        float driftCurve = flightAge * (0.42 + 0.58 * smoothstep(0.0, 0.85, flightAge));

        float spreadAng = (rand1 - 0.5) * 0.62;
        float cs = cos(spreadAng);
        float sn = sin(spreadAng);
        vec2 baseW = normalize(u_windDir + vec2(0.0001, 0.0));
        vec2 leafWind = vec2(baseW.x * cs - baseW.y * sn, baseW.x * sn + baseW.y * cs);
        vec2 leafPerp = vec2(-leafWind.y, leafWind.x);

        float driftSpeed = mix(0.115, 0.275, windNorm) * (0.74 + 0.56 * rand2);
        float flutterFreq = 1.45 + rand1 * 0.75;
        float flutterPh = flightAge * flutterFreq + rand2 * 6.28318;
        float glideWeave = (
            sin(flutterPh) * (0.018 + 0.014 * rand1) +
            sin(flutterPh * 0.52 + rand1 * 6.28318) * 0.022
        ) * swayEnv;

        vec2 driftAspect = leafWind * (driftSpeed * driftCurve)
                         + leafPerp * glideWeave
                         + vec2(0.014 * (rand1 - 0.30), 0.032 + 0.024 * rand2) * driftCurve;
        screenCenter += vec2(driftAspect.x / u_aspect, driftAspect.y);

        // 舒缓优雅的滑翔侧倾（慢频 1.15..1.85 rad/s + 温和倾角下限 0.56，彻底杜绝“虫子扇翅膀”的急促闪缩感）
        vec2 pivotShift = vec2(0.28, 0.0) * swayEnv;
        localCorner -= pivotShift;
        float tumblePh = flightAge * (1.15 + rand2 * 0.70) + rand1 * 6.28318;
        float tumbleCos = cos(tumblePh);
        localCorner.y *= mix(1.0, 0.56 + 0.44 * abs(tumbleCos), swayEnv);
        localCorner += pivotShift;

        leafAngle += (sin(flutterPh * 0.55) * (0.48 + 0.36 * rand2) + flightAge * (rand1 - 0.5) * 0.85) * swayEnv;
        shimmer += tumbleCos * 0.065 * swayEnv;
        visScale *= 1.0 + 0.06 * sin(flightT * 3.14159265);
    }

    float sz = a_anchor.z * visScale * mix(0.48, 1.0, branchGrowVis);
    float ca = cos(leafAngle);
    float sa = sin(leafAngle);
    vec2 scaled = localCorner * sz;
    vec2 rotBase = vec2(scaled.x * ca - scaled.y * sa, scaled.x * sa + scaled.y * ca);
    vec2 vertScreenUv = screenCenter + vec2(rotBase.x * ${TREE_UV_SCALE_X.toFixed(2)} / u_aspect, rotBase.y * ${TREE_UV_SCALE_Y.toFixed(2)});

    gl_Position = vec4(vertScreenUv.x * 2.0 - 1.0, 1.0 - vertScreenUv.y * 2.0, 0.0, 1.0);

    v_spriteUv = a_corner.zw;
    v_leafInfo = vec4(isTree2, a_props.y, isBud, indivWither);
    v_fx = vec3(flightAlpha * branchGrowVis, shimmer, rand2);
}
`;

const LEAF_FRAG_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform sampler2D u_leafSpriteTex;
uniform vec4 u_seasonWeights;

varying vec2 v_spriteUv;
varying vec4 v_leafInfo;
varying vec3 v_fx;

${LEAF_PIGMENT_GLSL}

void main() {
    float isTree2 = v_leafInfo.x;
    float localTone = v_leafInfo.y;
    float isBud = v_leafInfo.z;
    float indivWither = v_leafInfo.w;

    vec4 spFresh = texture2D(u_leafSpriteTex, v_spriteUv);
    float spriteShade = spFresh.r;
    float spriteAlpha = spFresh.a;

    // 成熟叶枯萎时从 Row 0 饱满叶形平滑切换至 Row 1 焦枯卷缩叶形（同列 v + 0.5，零额外 varying）
    float dryMorph = isBud > 0.5 ? 0.0 : smoothstep(0.32, 0.80, indivWither);
    if (dryMorph > 0.005) {
        vec4 spDry = texture2D(u_leafSpriteTex, vec2(v_spriteUv.x, v_spriteUv.y + 0.5));
        float rawA = mix(spFresh.a, spDry.a, dryMorph);
        float midT = 4.0 * dryMorph * (1.0 - dryMorph);
        spriteAlpha = mix(rawA, smoothstep(0.18, 0.62, rawA), midT * 0.65);
        spriteShade = mix(spFresh.r, spDry.r, dryMorph);
    }

    float a = spriteAlpha * v_fx.x;
    if (a <= 0.006) discard;

    vec2 cellUv = fract(v_spriteUv * vec2(4.0, 2.0));
    vec3 leafCol = evalLeafBasePigment(isTree2, localTone, isBud, indivWither, v_fx.z, cellUv, u_seasonWeights);

    // 保留鲜叶柔脉与枯叶褶皱立体感
    float veinNorm = clamp((spriteShade - mix(0.74, 0.44, dryMorph)) / mix(0.26, 0.48, dryMorph), 0.0, 1.0);
    float veinMod = mix(mix(0.88, 0.68, dryMorph), mix(1.06, 1.04, dryMorph), veinNorm);
    leafCol = clamp(leafCol * veinMod * (1.0 + v_fx.y), 0.0, 1.0);

    gl_FragColor = vec4(leafCol * a, a);
}
`;

export interface LeafRenderFrameParams {
    readonly width: number;
    readonly height: number;
    readonly dayOfYear: number;
    readonly dayDelta: number;
    readonly simTime: number;
    readonly reducedMotion: boolean;
    readonly snowCover: number;
    readonly windStrength: number;
    readonly swayTime: number;
    readonly windDirX: number;
    readonly windDirY: number;
    readonly seed: readonly [number, number, number, number];
    readonly seasonWeights: readonly [number, number, number, number];
    readonly witherAmt: number;
    readonly treeGrowth: number;
}

interface LeafLocations {
    readonly aAnchor: number;
    readonly aCorner: number;
    readonly aProps: number;
    readonly aLife: number;
    readonly aFlight: number;
    readonly uAspect: WebGLUniformLocation | null;
    readonly uDayOfYear: WebGLUniformLocation | null;
    readonly uSimTime: WebGLUniformLocation | null;
    readonly uSnowCover: WebGLUniformLocation | null;
    readonly uWindStrength: WebGLUniformLocation | null;
    readonly uSwayTime: WebGLUniformLocation | null;
    readonly uWindDir: WebGLUniformLocation | null;
    readonly uSeed: WebGLUniformLocation | null;
    readonly uWitherAmt: WebGLUniformLocation | null;
    readonly uTreeGrowth: WebGLUniformLocation | null;
    readonly uSeasonWeights: WebGLUniformLocation | null;
    readonly uLeafSpriteTex: WebGLUniformLocation | null;
}

function isAirborneCode(code: number): boolean {
    const a = Math.abs(code);
    return a > 0 && a < 50;
}

function isActiveAnimCode(code: number): boolean {
    return code !== 0 && code < 900;
}

function getCodeDuration(code: number): number {
    const a = Math.abs(code);
    return a >= FADE_CODE_OFFSET ? a - FADE_CODE_OFFSET : a;
}

export class LeafMeshRenderer {
    private readonly gl: WebGLRenderingContext;
    private readonly leafCount: number;
    private readonly indexCount: number;
    private readonly sproutDays: Float32Array;
    private readonly dropDays: Float32Array;
    private readonly anchorUs: Float32Array;
    private readonly anchorVs: Float32Array;
    private readonly angles: Float32Array;
    private readonly tones: Float32Array;
    private readonly treeIds: Uint8Array;
    private readonly isBuds: Uint8Array;
    private readonly branchBirths: Float32Array;
    private readonly rand1s: Float32Array;
    private readonly rand2s: Float32Array;

    private readonly attached: Uint8Array;
    private readonly gustShed: Uint8Array;
    private readonly flightCodes: Float32Array;
    private readonly eventTimes: Float32Array;
    private readonly flightVertData: Float32Array;
    private readonly inActiveAnims: Uint8Array;
    private readonly activeAnims: number[] = [];
    private readonly scratchDetach: number[] = [];
    private readonly scratchReturn: number[] = [];
    private attachedCount = 0;
    private attachedMatureCount = 0;
    private gustShedCount = 0;
    private airborneCount = 0;
    private fallTokens = FALL_TOKEN_BURST_CAP;
    private returnTokens = RETURN_TOKEN_BURST_CAP;
    private lastSimTime = 0;
    private flightBufferDirty = false;
    private initializedDay = false;

    private program: WebGLProgram | null = null;
    private loc: LeafLocations | null = null;
    private staticVbo: WebGLBuffer | null = null;
    private flightVbo: WebGLBuffer | null = null;
    private ibo: WebGLBuffer | null = null;
    private spriteTex: WebGLTexture | null = null;
    private fbo: WebGLFramebuffer | null = null;
    private fboTex: WebGLTexture | null = null;
    private fboWidth = 0;
    private fboHeight = 0;
    private hadAirbornePrev = true;

    constructor(gl: WebGLRenderingContext, assets: TreeAssets, spriteTex: WebGLTexture, initialDay: number) {
        this.gl = gl;
        this.spriteTex = spriteTex;
        const leaves = assets.leaves;
        const count = leaves.length;
        if (count * 4 > 65535) {
            throw new Error(`[Homepage Water] Leaf vertex count (${count * 4}) exceeds WebGL1 UNSIGNED_SHORT limit.`);
        }
        this.leafCount = count;
        this.indexCount = count * 6;

        this.sproutDays = new Float32Array(count);
        this.dropDays = new Float32Array(count);
        this.anchorUs = new Float32Array(count);
        this.anchorVs = new Float32Array(count);
        this.angles = new Float32Array(count);
        this.tones = new Float32Array(count);
        this.treeIds = new Uint8Array(count);
        this.isBuds = new Uint8Array(count);
        this.branchBirths = new Float32Array(count);
        this.rand1s = new Float32Array(count);
        this.rand2s = new Float32Array(count);

        this.attached = new Uint8Array(count);
        this.gustShed = new Uint8Array(count);
        this.flightCodes = new Float32Array(count);
        this.eventTimes = new Float32Array(count);
        this.inActiveAnims = new Uint8Array(count);
        this.flightVertData = new Float32Array(count * 4 * FLIGHT_STRIDE_FLOATS);

        const staticData = new Float32Array(count * 4 * STATIC_STRIDE_FLOATS);
        const indices = new Uint16Array(count * 6);

        // 四角坐标严格以叶柄锚点 (0.22, 0.50) 为原点
        const cornerX = [-0.22, 0.78, 0.78, -0.22];
        const cornerY = [-0.50, -0.50, 0.50, 0.50];

        for (let i = 0; i < count; i++) {
            const lf = leaves[i];
            this.sproutDays[i] = lf.sproutDay;
            this.dropDays[i] = lf.dropDay;
            this.anchorUs[i] = lf.anchorU;
            this.anchorVs[i] = lf.anchorV;
            this.angles[i] = lf.angle;
            this.tones[i] = lf.tone;
            this.treeIds[i] = lf.treeId;
            this.isBuds[i] = lf.isBud ? 1 : 0;
            this.branchBirths[i] = lf.branchBirth;
            this.rand1s[i] = lf.rand1;
            this.rand2s[i] = lf.rand2;

            // 4×2 模板图集（Row 0: 0=红枫, 1=银杏, 2=早春嫩芽；Row 1 同列为焦枯叶形），内缩 1px 杜绝 Mipmap 跨格渗色
            const col = lf.isBud ? 2 : lf.treeId;
            const u0 = col * 0.25 + 0.002;
            const u1 = (col + 1) * 0.25 - 0.002;
            const v0 = 0.004;
            const v1 = 0.5 - 0.004;
            const uvX = [u0, u1, u1, u0];
            const uvY = [v0, v0, v1, v1];

            const flagsF = (lf.treeId === 1 ? 1.0 : 0.0) + (lf.isBud ? 2.0 : 0.0);

            for (let c = 0; c < 4; c++) {
                const off = (i * 4 + c) * STATIC_STRIDE_FLOATS;
                staticData[off] = lf.anchorU;
                staticData[off + 1] = lf.anchorV;
                staticData[off + 2] = lf.sizeUv;
                staticData[off + 3] = lf.angle;

                staticData[off + 4] = cornerX[c];
                staticData[off + 5] = cornerY[c];
                staticData[off + 6] = uvX[c];
                staticData[off + 7] = uvY[c];

                staticData[off + 8] = flagsF;
                staticData[off + 9] = lf.tone;
                staticData[off + 10] = lf.coarseWood;
                staticData[off + 11] = lf.branchBirth;

                staticData[off + 12] = lf.sproutDay;
                staticData[off + 13] = lf.dropDay;
                staticData[off + 14] = lf.rand1;
                staticData[off + 15] = lf.rand2;
            }

            const vBase = i * 4;
            const iBase = i * 6;
            indices[iBase] = vBase;
            indices[iBase + 1] = vBase + 1;
            indices[iBase + 2] = vBase + 2;
            indices[iBase + 3] = vBase;
            indices[iBase + 4] = vBase + 2;
            indices[iBase + 5] = vBase + 3;
        }

        if (!this.initResources(staticData, indices)) {
            this.destroy();
            return;
        }
        this.resetToDay(initialDay);
    }

    public hasActiveAnimations(): boolean {
        return this.activeAnims.length > 0;
    }

    public canTriggerGustShed(dayOfYear: number): boolean {
        const d = ((dayOfYear % 365) + 365) % 365;
        if (d < 265 || d >= 347 || this.attachedMatureCount <= 0) return false;
        const maxSessionGust = Math.min(260, Math.floor((this.attachedMatureCount + this.gustShedCount) * 0.30));
        return this.gustShedCount < maxSessionGust;
    }

    /**
     * 大风阵风关联落叶事件：仅在明显起风（总风力 >= 1.25）时触发；
     * 微风仅吹落 3~5 片保持克制诗意，大风/骤雨按凸曲线递增至 14~18 片；
     * 其中 1~3 片 1:1 移交 3D 双投影物理池，其余留在高空水影飘散。
     */
    public triggerWindGustBurst(
        dayOfYear: number,
        simTime: number,
        windStrength: number,
        witherAmt: number,
        handoffQuota = 3,
        treeGrowth = 1.0
    ): DetachedTreeLeafHandoff[] {
        const d = ((dayOfYear % 365) + 365) % 365;
        if (d < 265 || d >= 347 || this.attachedMatureCount <= 0) return [];
        if (windStrength < 1.25) return [];

        const maxSessionGust = Math.min(200, Math.floor((this.attachedMatureCount + this.gustShedCount) * 0.26));
        const sessionLeft = maxSessionGust - this.gustShedCount;
        const airSlots = Math.max(0, MAX_AIRBORNE_FALL + 8 - this.airborneCount);
        if (sessionLeft <= 0 || airSlots <= 0) return [];

        const windT = Math.max(0, Math.min(1, (windStrength - 1.25) / 1.25));
        const desired = Math.round(3 + Math.pow(windT, 1.6) * 15);
        const targetCount = Math.min(desired, sessionLeft, airSlots, this.attachedMatureCount);
        if (targetCount <= 0) return [];

        const candidates: { idx: number; score: number }[] = [];
        for (let i = 0; i < this.leafCount; i++) {
            if (
                this.attached[i] !== 1 ||
                this.isBuds[i] === 1 ||
                this.flightCodes[i] !== 0 ||
                this.branchBirths[i] + 0.02 > treeGrowth
            ) {
                continue;
            }
            const daysLeft = this.dropDays[i] - d;
            candidates.push({ idx: i, score: daysLeft + this.rand1s[i] * 24 });
        }
        if (candidates.length === 0) return [];
        candidates.sort((a, b) => a.score - b.score);

        const count = Math.min(targetCount, candidates.length);
        const handoffs: DetachedTreeLeafHandoff[] = [];
        const maxHandoff = Math.min(handoffQuota, Math.max(1, Math.round(1 + windT * 2.2)));

        for (let k = 0; k < count; k++) {
            const idx = candidates[k].idx;
            this.attached[idx] = 0;
            this.attachedCount--;
            this.attachedMatureCount--;
            this.gustShed[idx] = 1;
            this.gustShedCount++;

            // 挑选外缘舒展枝叶（anchorU + anchorV > 0.45）直接 1:1 移交 3D 双投影物理系统，避免复制假叶
            if (
                handoffs.length < maxHandoff &&
                this.anchorUs[idx] + this.anchorVs[idx] > 0.45
            ) {
                const daysLeft = this.dropDays[idx] - d;
                const prox = Math.max(0, Math.min(1, (26 - daysLeft) / 24));
                const leafWither = Math.max(witherAmt, prox * 0.9);
                this.writeLeafFlight(idx, HIDDEN_CODE, 0);
                handoffs.push({
                    anchorU: this.anchorUs[idx],
                    anchorV: this.anchorVs[idx],
                    treeId: this.treeIds[idx] === 1 ? 1 : 0,
                    tone: this.tones[idx],
                    wither: Math.max(0, Math.min(1, leafWither)),
                    angle: this.angles[idx]
                });
                continue;
            }

            const r1 = this.rand1s[idx];
            const r2 = this.rand2s[idx];
            const dur = (3.15 - windT * 0.45) + r2 * 1.45;
            const stagger = (k / Math.max(1, count)) * 0.72 + r1 * 0.22;
            this.writeLeafFlight(idx, dur, simTime + stagger);
        }
        return handoffs;
    }

    public getTexture(): WebGLTexture | null {
        return this.fboTex;
    }

    /**
     * 返回当前帧树冠叶片在屏幕空间的有效包围盒 [minU, minV, maxU, maxV]：
     * 仅存在挂枝/原地浮现叶片时紧缩至左上角树冠区（75%+ 像素零采样）。
     */
    public getScreenBounds(aspect: number): readonly [number, number, number, number] {
        if (this.airborneCount > 0) {
            return [0, 0, 1, 1];
        }
        return [0, 0, Math.min(1, (TREE_UV_SCALE_X + 0.10) / Math.max(0.25, aspect)), Math.min(1, TREE_UV_SCALE_Y + 0.10)];
    }

    private resetToDay(dayOfYear: number): void {
        const d = ((dayOfYear % 365) + 365) % 365;
        let count = 0;
        let matureCount = 0;
        for (let i = 0; i < this.leafCount; i++) {
            const onTree = d >= this.sproutDays[i] && d < this.dropDays[i] ? 1 : 0;
            this.attached[i] = onTree;
            this.gustShed[i] = 0;
            count += onTree;
            if (onTree === 1 && this.isBuds[i] === 0) matureCount++;
            this.flightCodes[i] = 0;
            this.eventTimes[i] = 0;
            this.inActiveAnims[i] = 0;
        }
        this.attachedCount = count;
        this.attachedMatureCount = matureCount;
        this.gustShedCount = 0;
        this.airborneCount = 0;
        this.activeAnims.length = 0;
        this.fallTokens = FALL_TOKEN_BURST_CAP;
        this.returnTokens = RETURN_TOKEN_BURST_CAP;
        this.flightVertData.fill(0);
        this.flightBufferDirty = true;
        this.initializedDay = true;
    }

    private resize(width: number, height: number): void {
        if (!this.program || !this.fbo || !this.fboTex) return;
        // 树冠倒影经水波折射后本具柔和感，0.75× FBO 分辨率直降 44% 填充带宽且肉眼画质零损
        const w = Math.max(1, Math.round(width * 0.75));
        const h = Math.max(1, Math.round(height * 0.75));
        if (w === this.fboWidth && h === this.fboHeight) return;

        const gl = this.gl;
        this.fboWidth = w;
        this.fboHeight = h;
        this.hadAirbornePrev = true;

        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.fboTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.fboTex, 0);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
            console.error("[Homepage Water] Leaf FBO incomplete:", status);
        }
    }

    public render(p: LeafRenderFrameParams): boolean {
        if (!this.program || !this.loc || !this.fbo || !this.fboTex || !this.spriteTex) return false;
        if (p.width <= 0 || p.height <= 0) return false;

        this.syncDayState(p.dayOfYear, p.dayDelta, p.simTime, p.reducedMotion, p.treeGrowth);
        if (this.attachedCount === 0 && this.activeAnims.length === 0) {
            return false;
        }

        this.resize(p.width, p.height);
        const gl = this.gl;
        const loc = this.loc;

        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.viewport(0, 0, this.fboWidth, this.fboHeight);
        gl.clearColor(0, 0, 0, 0);
        const aspect = this.fboWidth / Math.max(1, this.fboHeight);
        // 无空中飘飞树叶且上一帧已清屏时，启用 SCISSOR_TEST 仅清理左上角树冠区，省去 ~70% FBO 清理带宽
        const useScissor = this.airborneCount === 0 && !this.hadAirbornePrev;
        if (useScissor) {
            const boxW = Math.min(this.fboWidth, Math.ceil(((TREE_UV_SCALE_X + 0.12) / Math.max(0.25, aspect)) * this.fboWidth));
            const boxH = Math.min(this.fboHeight, Math.ceil((TREE_UV_SCALE_Y + 0.12) * this.fboHeight));
            gl.enable(gl.SCISSOR_TEST);
            gl.scissor(0, Math.max(0, this.fboHeight - boxH), boxW, boxH);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.disable(gl.SCISSOR_TEST);
        } else {
            gl.clear(gl.COLOR_BUFFER_BIT);
            this.hadAirbornePrev = this.airborneCount > 0;
        }
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

        if (this.flightBufferDirty && this.flightVbo) {
            gl.bindBuffer(gl.ARRAY_BUFFER, this.flightVbo);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.flightVertData);
            this.flightBufferDirty = false;
        }

        gl.useProgram(this.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.spriteTex);
        gl.uniform1i(loc.uLeafSpriteTex, 0);

        gl.uniform1f(loc.uAspect, aspect);
        gl.uniform1f(loc.uDayOfYear, ((p.dayOfYear % 365) + 365) % 365);
        gl.uniform1f(loc.uSimTime, p.simTime);
        gl.uniform1f(loc.uSnowCover, p.snowCover);
        gl.uniform1f(loc.uWindStrength, p.windStrength);
        gl.uniform1f(loc.uSwayTime, p.swayTime);
        gl.uniform2f(loc.uWindDir, p.windDirX, p.windDirY);
        gl.uniform4f(loc.uSeed, p.seed[0], p.seed[1], p.seed[2], p.seed[3]);
        gl.uniform1f(loc.uWitherAmt, p.witherAmt);
        gl.uniform1f(loc.uTreeGrowth, p.treeGrowth);
        gl.uniform4f(loc.uSeasonWeights, p.seasonWeights[0], p.seasonWeights[1], p.seasonWeights[2], p.seasonWeights[3]);

        const strideBytes = STATIC_STRIDE_FLOATS * 4;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.staticVbo);
        gl.enableVertexAttribArray(loc.aAnchor);
        gl.vertexAttribPointer(loc.aAnchor, 4, gl.FLOAT, false, strideBytes, 0);
        gl.enableVertexAttribArray(loc.aCorner);
        gl.vertexAttribPointer(loc.aCorner, 4, gl.FLOAT, false, strideBytes, 16);
        gl.enableVertexAttribArray(loc.aProps);
        gl.vertexAttribPointer(loc.aProps, 4, gl.FLOAT, false, strideBytes, 32);
        gl.enableVertexAttribArray(loc.aLife);
        gl.vertexAttribPointer(loc.aLife, 4, gl.FLOAT, false, strideBytes, 48);

        gl.bindBuffer(gl.ARRAY_BUFFER, this.flightVbo);
        gl.enableVertexAttribArray(loc.aFlight);
        gl.vertexAttribPointer(loc.aFlight, 2, gl.FLOAT, false, FLIGHT_STRIDE_FLOATS * 4, 0);

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
        gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);

        gl.disableVertexAttribArray(loc.aAnchor);
        gl.disableVertexAttribArray(loc.aCorner);
        gl.disableVertexAttribArray(loc.aProps);
        gl.disableVertexAttribArray(loc.aLife);
        gl.disableVertexAttribArray(loc.aFlight);

        gl.disable(gl.BLEND);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return true;
    }

    public destroy(contextLost = false): void {
        if (!contextLost) {
            const gl = this.gl;
            if (this.staticVbo) gl.deleteBuffer(this.staticVbo);
            if (this.flightVbo) gl.deleteBuffer(this.flightVbo);
            if (this.ibo) gl.deleteBuffer(this.ibo);
            if (this.fboTex) gl.deleteTexture(this.fboTex);
            if (this.fbo) gl.deleteFramebuffer(this.fbo);
            if (this.program) gl.deleteProgram(this.program);
        }
        this.staticVbo = null;
        this.flightVbo = null;
        this.ibo = null;
        this.spriteTex = null;
        this.fboTex = null;
        this.fbo = null;
        this.program = null;
        this.loc = null;
        this.fboWidth = 0;
        this.fboHeight = 0;
    }

    private initResources(staticData: Float32Array, indices: Uint16Array): boolean {
        const gl = this.gl;
        const prog = linkWebGLProgram(gl, LEAF_VERT_SRC, LEAF_FRAG_SRC, "LeafMesh");
        if (!prog) return false;
        this.program = prog;

        const aAnchor = gl.getAttribLocation(prog, "a_anchor");
        const aCorner = gl.getAttribLocation(prog, "a_corner");
        const aProps = gl.getAttribLocation(prog, "a_props");
        const aLife = gl.getAttribLocation(prog, "a_life");
        const aFlight = gl.getAttribLocation(prog, "a_flight");
        if (aAnchor < 0 || aCorner < 0 || aProps < 0 || aLife < 0 || aFlight < 0) {
            console.error("[Homepage Water] Missing leaf vertex attribute location.");
            return false;
        }

        this.loc = {
            aAnchor,
            aCorner,
            aProps,
            aLife,
            aFlight,
            uAspect: gl.getUniformLocation(prog, "u_aspect"),
            uDayOfYear: gl.getUniformLocation(prog, "u_dayOfYear"),
            uSimTime: gl.getUniformLocation(prog, "u_simTime"),
            uSnowCover: gl.getUniformLocation(prog, "u_snowCover"),
            uWindStrength: gl.getUniformLocation(prog, "u_windStrength"),
            uSwayTime: gl.getUniformLocation(prog, "u_swayTime"),
            uWindDir: gl.getUniformLocation(prog, "u_windDir"),
            uSeed: gl.getUniformLocation(prog, "u_seed"),
            uWitherAmt: gl.getUniformLocation(prog, "u_witherAmt"),
            uTreeGrowth: gl.getUniformLocation(prog, "u_treeGrowth"),
            uSeasonWeights: gl.getUniformLocation(prog, "u_seasonWeights"),
            uLeafSpriteTex: gl.getUniformLocation(prog, "u_leafSpriteTex")
        };

        const staticVbo = gl.createBuffer();
        const flightVbo = gl.createBuffer();
        const ibo = gl.createBuffer();
        const fbo = gl.createFramebuffer();
        const fboTex = gl.createTexture();
        if (!staticVbo || !flightVbo || !ibo || !fbo || !fboTex) {
            return false;
        }

        gl.bindBuffer(gl.ARRAY_BUFFER, staticVbo);
        gl.bufferData(gl.ARRAY_BUFFER, staticData, gl.STATIC_DRAW);
        this.staticVbo = staticVbo;

        gl.bindBuffer(gl.ARRAY_BUFFER, flightVbo);
        gl.bufferData(gl.ARRAY_BUFFER, this.flightVertData, gl.DYNAMIC_DRAW);
        this.flightVbo = flightVbo;

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
        this.ibo = ibo;

        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, fboTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        // 预填 1×1 透明占位像素，确保严冬跳过 FBO 渲染时 TEXTURE2 依然保持 WebGL1 完整纹理状态（零驱动告警、零额外显存）
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        this.fboWidth = 1;
        this.fboHeight = 1;
        this.fbo = fbo;
        this.fboTex = fboTex;
        return true;
    }

    private writeLeafFlight(index: number, nextCode: number, eventTime: number): void {
        const prevCode = this.flightCodes[index];
        const prevAir = isAirborneCode(prevCode);
        const nextAir = isAirborneCode(nextCode);
        if (prevAir && !nextAir) this.airborneCount--;
        else if (!prevAir && nextAir) this.airborneCount++;

        this.flightCodes[index] = nextCode;
        this.eventTimes[index] = eventTime;

        const base = index * 4 * FLIGHT_STRIDE_FLOATS;
        const data = this.flightVertData;
        for (let c = 0; c < 4; c++) {
            const off = base + c * FLIGHT_STRIDE_FLOATS;
            data[off] = nextCode;
            data[off + 1] = eventTime;
        }
        if (isActiveAnimCode(nextCode) && this.inActiveAnims[index] === 0) {
            this.inActiveAnims[index] = 1;
            this.activeAnims.push(index);
        }
        this.flightBufferDirty = true;
    }

    private syncDayState(dayOfYear: number, dayDelta: number, simTime: number, reducedMotion: boolean, treeGrowth: number): void {
        const dtSim = this.lastSimTime > 0 ? Math.max(0, Math.min(0.1, simTime - this.lastSimTime)) : 0.016;
        this.lastSimTime = simTime;
        this.fallTokens = Math.min(FALL_TOKEN_BURST_CAP, this.fallTokens + dtSim * FALL_TOKEN_RATE_PER_SEC);
        this.returnTokens = Math.min(RETURN_TOKEN_BURST_CAP, this.returnTokens + dtSim * RETURN_TOKEN_RATE_PER_SEC);

        if (!this.initializedDay || reducedMotion) {
            if (!this.initializedDay || Math.abs(dayDelta) > 1e-6 || this.activeAnims.length > 0) {
                this.resetToDay(dayOfYear);
            }
            return;
        }

        // 1. 推进日期时收集当帧发生挂枝/离枝翻转的成熟叶片，按令牌桶节制空中飞叶量，其余优雅原地浮现/消隐
        if (Math.abs(dayDelta) > 1e-6) {
            const d = ((dayOfYear % 365) + 365) % 365;
            const forward = dayDelta > 0;
            const scrubFactor = Math.min(1, Math.max(0, (Math.abs(dayDelta) - 0.8) / 3.2));
            const detachBatch = this.scratchDetach;
            const returnBatch = this.scratchReturn;
            detachBatch.length = 0;
            returnBatch.length = 0;

            for (let i = 0; i < this.leafCount; i++) {
                const naturalOn = d >= this.sproutDays[i] && d < this.dropDays[i] ? 1 : 0;

                // 同步此前大风吹落叶的生命周期：向前追平自然落叶日即归零；向后回拨日期则清零并允许浮现恢复
                if (this.gustShed[i] === 1) {
                    if (naturalOn === 0) {
                        this.gustShed[i] = 0;
                        this.gustShedCount--;
                        if (this.flightCodes[i] > 900) {
                            this.writeLeafFlight(i, 0, 0);
                        }
                        continue;
                    }
                    if (!forward && Math.abs(dayDelta) > 0.02) {
                        this.gustShed[i] = 0;
                        this.gustShedCount--;
                        this.attached[i] = 1;
                        this.attachedCount++;
                        this.attachedMatureCount++;
                        returnBatch.push(i);
                    }
                    continue;
                }

                const prevOn = this.attached[i];
                if (naturalOn === prevOn) continue;

                this.attached[i] = naturalOn;
                this.attachedCount += naturalOn === 1 ? 1 : -1;
                if (this.isBuds[i] === 0) {
                    this.attachedMatureCount += naturalOn === 1 ? 1 : -1;
                }

                // 早春嫩芽与尚未长出的未来枝梢叶片不参与深秋落叶飘飞
                if (this.isBuds[i] === 1 || this.branchBirths[i] + 0.02 > treeGrowth) continue;

                if (prevOn === 1 && naturalOn === 0 && forward) {
                    detachBatch.push(i);
                } else if (prevOn === 0 && naturalOn === 1 && !forward) {
                    returnBatch.push(i);
                } else if (this.flightCodes[i] !== 0) {
                    this.writeLeafFlight(i, 0, 0);
                }
            }

            // 1a. 正向深秋落叶：少量精选叶真实离枝飘飞（均匀跨红枫/银杏与前后景），其余在枝头平滑消隐
            if (detachBatch.length > 0) {
                const slots = Math.max(0, MAX_AIRBORNE_FALL - this.airborneCount);
                const airBudget = Math.min(detachBatch.length, slots, Math.floor(this.fallTokens));
                const pickStep = airBudget / detachBatch.length;
                let pickAcc = 0;

                for (let k = 0; k < detachBatch.length; k++) {
                    const idx = detachBatch[k];
                    const r1 = this.rand1s[idx];
                    const r2 = this.rand2s[idx];
                    const dur = (3.25 - scrubFactor * 0.85) + r2 * (1.55 - scrubFactor * 0.45);
                    const curCode = this.flightCodes[idx];

                    // 若该叶正处于空中归枝，原地无缝掉头，避免瞬移
                    if (curCode < 0 && curCode > -50) {
                        const oldDur = -curCode;
                        const age = simTime - this.eventTimes[idx];
                        if (age <= 0) {
                            this.writeLeafFlight(idx, 0, 0);
                        } else {
                            const curFlightT = Math.max(0, 1 - Math.min(1, age / oldDur));
                            this.writeLeafFlight(idx, dur, simTime - curFlightT * dur);
                        }
                        continue;
                    }

                    pickAcc += pickStep;
                    if (pickAcc >= 1.0 && this.airborneCount < MAX_AIRBORNE_FALL && this.fallTokens >= 1.0) {
                        pickAcc -= 1.0;
                        this.fallTokens -= 1.0;
                        const stagger = r1 * (0.14 + scrubFactor * 0.30);
                        this.writeLeafFlight(idx, dur, simTime + stagger);
                    } else {
                        const fadeDur = 0.55 + r2 * 0.38;
                        const stagger = r1 * 0.16;
                        this.writeLeafFlight(idx, FADE_CODE_OFFSET + fadeDur, simTime + stagger);
                    }
                }
            }

            // 1b. 逆向回拨日期：仅少量精选叶从湖面顺风归枝，主体树冠在枝梢轻柔浮现（彻底告别杂乱飞叶）
            if (returnBatch.length > 0) {
                const slots = Math.max(0, MAX_AIRBORNE_RETURN - this.airborneCount);
                const airBudget = Math.min(returnBatch.length, slots, Math.floor(this.returnTokens));
                const pickStep = airBudget / returnBatch.length;
                let pickAcc = 0;

                for (let k = 0; k < returnBatch.length; k++) {
                    const idx = returnBatch[k];
                    const r1 = this.rand1s[idx];
                    const r2 = this.rand2s[idx];
                    const dur = (3.00 - scrubFactor * 0.65) + r2 * (1.35 - scrubFactor * 0.35);
                    const curCode = this.flightCodes[idx];

                    // 若该叶正处于空中飘离，原地无缝掉头飞回枝头
                    if (curCode > 0 && curCode < 50) {
                        const age = simTime - this.eventTimes[idx];
                        if (age <= 0) {
                            this.writeLeafFlight(idx, 0, 0);
                        } else {
                            const curFlightT = Math.min(1, age / curCode);
                            this.writeLeafFlight(idx, -dur, simTime - (1 - curFlightT) * dur);
                        }
                        continue;
                    }

                    pickAcc += pickStep;
                    if (pickAcc >= 1.0 && this.airborneCount < MAX_AIRBORNE_RETURN && this.returnTokens >= 1.0) {
                        pickAcc -= 1.0;
                        this.returnTokens -= 1.0;
                        const stagger = r1 * (0.14 + scrubFactor * 0.32);
                        this.writeLeafFlight(idx, -dur, simTime + stagger);
                    } else {
                        const fadeDur = 0.50 + r2 * 0.42;
                        const stagger = r1 * 0.20;
                        this.writeLeafFlight(idx, -(FADE_CODE_OFFSET + fadeDur), simTime + stagger);
                    }
                }
            }
        }

        // 2. O(activeAnims) 清理已完成飞行或原地浮现/消隐的叶片
        for (let k = this.activeAnims.length - 1; k >= 0; k--) {
            const idx = this.activeAnims[k];
            const code = this.flightCodes[idx];
            if (!isActiveAnimCode(code) || simTime >= this.eventTimes[idx] + getCodeDuration(code)) {
                if (isActiveAnimCode(code)) {
                    this.writeLeafFlight(idx, this.gustShed[idx] === 1 ? HIDDEN_CODE : 0, 0);
                }
                this.inActiveAnims[idx] = 0;
                const last = this.activeAnims.length - 1;
                if (k !== last) {
                    this.activeAnims[k] = this.activeAnims[last];
                }
                this.activeAnims.pop();
            }
        }
    }
}
