/**
 * water/branch-mesh.ts
 *
 * 按需脏刷新的 WebGL1 独立动态枝干骨架渲染器（零扩展，直接输出至 1024×1024 Mipmap FBO `u_treeTex`）：
 *
 * 性能与物理双赢架构：
 * 1. 日常使用 0.00ms 额外开销：仅在启动首帧或大幅调整年份导致 `growth` 变化（> 0.0004）时重绘 FBO，
 *    其余 99.9% 的时间直接复用已缓存并生成 Mipmap 的 `u_treeTex`；
 * 2. 跨年份 60fps 真实植物学延时生长（~0.5ms/帧 GPU）：
 *    - 顶梢单调延伸（`curP1 = mix(p0, p1, segFrac)`）+ 已有木质部逐年径向加粗（`curR0/curR1`）；
 *    - Pass 1（`colorMask(R, B)` + 预乘混合）：渲染精确解析渐细胶囊 SDF、圆润端帽与 3D 圆柱树皮光影（零边缘串色）；
 *    - Pass 2（`colorMask(G)` + `source-over` 混合）：严格按 z 深度由远及近交替绘制「前景枝干遮雪」与「随当前真实粗细贴合的 C1 重力积雪脊」，
 *      无论 2026 纤细幼树还是 2046 苍劲古树，雪脊均严密贴合枝干顶面、零悬空！
 */

import { linkWebGLProgram } from "./gl-utils";
import { TREE_ATLAS_SIZE, type TreeAssets } from "./tree-atlas";

const MAX_PASS_QUADS = 16380; // WebGL1 UNSIGNED_SHORT 安全顶点上限（16380 * 4 = 65520 < 65535）
const BARK_FLOATS_PER_VERT = 16; // a_pts(4) + a_radBirth(4) + a_corner(4) + a_meta(4)
const SNOW_FLOATS_PER_VERT = 20; // a_pts(4) + a_radBirth(4) + a_corner(4) + a_snowDir(4) + a_snowMeta(4)

/** 枝干与积雪顶点着色器唯一共享的植物学抽枝、次生加粗与古树根基盘结公式（杜绝双端漂移） */
const BRANCH_GROWTH_GLSL = `
    float birth0 = a_radBirth.z;
    float birth1 = a_radBirth.w;
    float span = max(0.004, birth1 - birth0);
    float segFrac = clamp((u_growth - birth0) / span, 0.0, 1.0);
    if (segFrac <= 0.002) {
        gl_Position = vec4(-2.0, -2.0, 0.0, 1.0);
        v_local = vec2(0.0);
        v_capsule = vec4(0.0);
        return;
    }

    vec2 p0 = a_pts.xy;
    vec2 p1Full = a_pts.zw;
    vec2 p1 = mix(p0, p1Full, segFrac);
    float curBirth1 = mix(birth0, birth1, segFrac);

    float mat0 = clamp((u_growth - birth0) / max(0.18, 1.0 - birth0), 0.0, 1.0);
    float mat1 = clamp((u_growth - curBirth1) / max(0.18, 1.0 - curBirth1), 0.0, 1.0);
    float thick0 = mix(0.24, 1.0, pow(mat0, 0.92));
    float thick1 = mix(0.20, 1.0, pow(mat1, 0.92));
    float tipTaper = smoothstep(0.0, 0.35, segFrac);

    float r0Base = a_radBirth.x;
    float r1Base = mix(r0Base, a_radBirth.y, segFrac);
    float buttress0 = 1.0 + 0.13 * smoothstep(0.55, 0.98, u_treeAge) * smoothstep(0.16, 0.0, birth0);
    float buttress1 = 1.0 + 0.13 * smoothstep(0.55, 0.98, u_treeAge) * smoothstep(0.16, 0.0, curBirth1);
    float curR0 = max(0.40, r0Base * thick0 * mix(0.58, 1.0, tipTaper) * buttress0);
    float curR1 = max(0.36, r1Base * thick1 * smoothstep(0.0, 0.85, segFrac) * buttress1);
`;

const BARK_VERT_SRC = `
precision highp float;

attribute vec4 a_pts;      // xy = p0, zw = p1 (pixels in 0..1024)
attribute vec4 a_radBirth; // x = r0, y = r1, z = birth0, w = birth1
attribute vec4 a_corner;   // x = endFlag (0=p0, 1=p1), y = side (-1/+1), z = nx, w = ny (sky-facing unit normal)
attribute vec4 a_meta;     // x = zFactor, y = isTree2, z = arcStart (px), w = barkSeed

uniform float u_growth;
uniform float u_treeAge;
uniform float u_atlasSize;

varying vec2 v_local;    // x = uAlong (px), y = vAcross (px, + = sky-facing side)
varying vec4 v_capsule;  // x = segLen, y = curR0, z = curR1, w = zFactor
varying vec4 v_barkData; // x = arcStart, y = barkSeed, z = woodAge [0..1], w = isTree2

void main() {
    v_barkData = vec4(0.0);
${BRANCH_GROWTH_GLSL}

    vec2 dFull = p1Full - p0;
    float fullLen = max(0.001, length(dFull));
    vec2 axis = dFull / fullLen;
    vec2 nSky = a_corner.zw;
    float segLen = fullLen * segFrac;

    float pad = max(curR0, curR1) + 2.0;
    float uAlong = a_corner.x > 0.5 ? (segLen + pad) : (-pad);
    float vAcross = a_corner.y * pad;
    vec2 worldPx = p0 + axis * uAlong + nSky * vAcross;

    vec2 clip = (worldPx / u_atlasSize) * 2.0 - 1.0;
    gl_Position = vec4(clip.x, clip.y, 0.0, 1.0);

    float vertBirth = a_corner.x > 0.5 ? curBirth1 : birth0;
    float branchAgeWeight = smoothstep(0.68, 0.04, vertBirth);
    float woodAge = clamp(u_treeAge * (0.48 + 0.52 * branchAgeWeight), 0.0, 1.0);

    v_local = vec2(uAlong, vAcross);
    v_capsule = vec4(segLen, curR0, curR1, a_meta.x);
    v_barkData = vec4(a_meta.z, a_meta.w, woodAge, a_meta.y);
}
`;

const BARK_FRAG_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 v_local;
varying vec4 v_capsule;
varying vec4 v_barkData;

float barkHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

float barkNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(barkHash(i), barkHash(i + vec2(1.0, 0.0)), u.x),
        mix(barkHash(i + vec2(0.0, 1.0)), barkHash(i + vec2(1.0, 1.0)), u.x),
        u.y
    );
}

void main() {
    float segLen = v_capsule.x;
    float r0 = v_capsule.y;
    float r1 = v_capsule.z;
    if (r0 <= 0.01 && r1 <= 0.01) discard;

    float t = segLen > 0.001 ? clamp(v_local.x / segLen, 0.0, 1.0) : 0.0;
    float rT = mix(r0, r1, t);
    float woodAge = v_barkData.z;
    float isTree2 = v_barkData.w;
    float longPx = v_barkData.x + v_local.x;
    float bSeed = v_barkData.y;
    float veteran = smoothstep(0.55, 0.98, woodAge);

    // 保持干练优雅的真实树干剪影，古树粗干边缘带细腻有机粗皮起伏（绝不波浪麻花）
    float edgeMicro = (barkNoise(vec2(longPx * 0.09 + bSeed * 2.7, sign(v_local.y) * 1.9 + bSeed)) - 0.5)
                    * mix(0.24, 0.62, veteran) * smoothstep(4.2, 11.0, rT) * smoothstep(0.20, 0.95, woodAge);
    float dist = length(vec2(v_local.x - t * segLen, v_local.y)) - (rT + edgeMicro);
    float cov = smoothstep(0.68, -0.68, dist);
    if (cov <= 0.004) discard;

    float zFactor = v_capsule.w;
    float tone;
    if (rT >= 1.6) {
        float across = clamp(v_local.y / max(0.5, rT), -0.99, 0.99);
        float sideT = across * 0.5 + 0.5;
        float darkT = 0.10 + zFactor * 0.20;
        float midT = 0.34 + zFactor * 0.28;
        float litT = 0.62 + zFactor * 0.32;
        tone = sideT < 0.54
            ? mix(darkT, midT, sideT / 0.54)
            : mix(midT, litT, (sideT - 0.54) / 0.46);

        // 三层有机非周期木纹（2020~2026 年轻树已有真实木皮质感；2045→2099 深化粗皮裂隙、老皮鳞与稀疏树节）：
        float barkMask = smoothstep(2.0, 6.2, rT) * smoothstep(0.08, 0.85, woodAge);
        if (barkMask > 0.005) {
            float cylU = asin(across);
            float colFreq = mix(2.1, 2.7, isTree2);
            vec2 p1 = vec2(longPx * 0.055 + bSeed * 5.3, cylU * colFreq + bSeed * 2.1);
            vec2 p2 = vec2(longPx * 0.145 - bSeed * 3.1, cylU * (colFreq * 2.1) + bSeed * 4.7);
            float n1 = barkNoise(p1);
            float n2 = barkNoise(p2);
            float organic = n1 * 0.62 + n2 * 0.38;

            if (veteran > 0.01) {
                float n3 = barkNoise(vec2(longPx * 0.29 + bSeed * 1.9, cylU * (colFreq * 3.6) - bSeed * 2.3));
                organic = mix(organic, organic * 0.78 + n3 * 0.22, veteran * 0.75);
            }

            float crevice = smoothstep(mix(0.42, 0.46, veteran), 0.14, organic);
            float ridge = smoothstep(0.57, 0.86, organic) * smoothstep(0.24, 0.92, sideT);
            tone += (-crevice * mix(0.21, 0.30, veteran) + ridge * mix(0.14, 0.21, veteran)) * barkMask;

            // 百年老干偶现的深沉木节 / 苍老树瘤纹理（稀疏克制、纯有机分布）
            if (veteran > 0.08 && rT > 4.2) {
                float knotN = barkNoise(vec2(longPx * 0.028 + bSeed * 7.3, cylU * 1.35 - bSeed * 3.7));
                float knotCore = smoothstep(0.84, 0.94, knotN) * smoothstep(4.2, 9.0, rT) * veteran;
                float knotRim = smoothstep(0.76, 0.85, knotN) * (1.0 - knotCore) * smoothstep(4.2, 9.0, rT) * veteran;
                tone += (-knotCore * 0.26 + knotRim * 0.09 * sideT);
            }
        }
    } else {
        tone = 0.28 + zFactor * 0.44;
    }
    tone = clamp(tone, 0.0, 1.0);
    float barkHue = isTree2 > 0.5 ? (0.56 + tone * 0.40) : (0.04 + tone * 0.40);

    // 预乘输出至 colorMask(R, B)：R = woodA，B = barkHue * woodA（零边缘红枫/银杏串色！）
    gl_FragColor = vec4(cov, 0.0, barkHue * cov, cov);
}
`;

const SNOW_VERT_SRC = `
precision highp float;

attribute vec4 a_pts;      // xy = p0, zw = p1 (pixels)
attribute vec4 a_radBirth; // x = r0, y = r1, z = birth0, w = birth1
attribute vec4 a_corner;   // x = endFlag (0/1), y = side (-1/+1), z = nx, w = ny
attribute vec4 a_snowDir;  // x = ux, y = uy, z = w0, w = w1
attribute vec4 a_snowMeta; // x = snowType (0=barkOcclude, 1=ridge1..3, 2=frost4), y = baseBonusOrStart, z = wavePacked, w = alphaAndInset

uniform float u_growth;
uniform float u_treeAge;
uniform float u_atlasSize;

varying vec2 v_local;
varying vec4 v_capsule; // x = segLen, y = r0, z = r1, w = outAlpha (negative => occlude/erase snow!)

void main() {
${BRANCH_GROWTH_GLSL}

    vec2 nSky = a_corner.zw;
    float snowType = a_snowMeta.x;

    vec2 q0;
    vec2 q1;
    float sr0;
    float sr1;
    float outAlpha;

    if (snowType < 0.5) {
        // 前景枝干背天暗面遮挡后景积雪（精确对齐实时半径，绝不误遮或漏遮）
        q0 = p0 - nSky * (curR0 * 0.20);
        q1 = p1 - nSky * (curR1 * 0.20);
        sr0 = curR0 * 0.80;
        sr1 = curR1 * 0.80;
        outAlpha = -1.0;
    } else if (snowType < 1.5) {
        // 1~3 级 C1 连续重力雪脊：实时按当前生长半径 curR0/curR1 紧贴枝顶！
        vec2 uDir = a_snowDir.xy;
        float w0 = a_snowDir.z;
        float w1 = mix(w0, a_snowDir.w, segFrac);
        float baseBonus = a_snowMeta.y;
        // z = snowWave0 + floor(startScaleFlag)*10, w = snowAlpha + crotchInsetPacked
        float startScale = a_snowMeta.z > 5.0 ? 0.56 : 1.0;
        float waveAvg = mod(a_snowMeta.z, 5.0);
        float eg = clamp(floor(a_snowMeta.w) / 100.0, 0.0, 1.0);
        float snowAlpha = fract(a_snowMeta.w);
        float insetFrac = startScale < 0.8 ? min(0.42, (curR0 * 0.72) / max(1.0, length(p1Full - p0))) : 0.0;
        float bonusScale = mix(0.55, 1.0, clamp((thick0 + thick1) * 0.5, 0.0, 1.0));

        sr0 = max(0.35, (curR0 * (0.48 + 0.52 * w0) + baseBonus * bonusScale * w0) * waveAvg * startScale * eg);
        sr1 = max(0.35, (curR1 * (0.48 + 0.52 * w1) + baseBonus * bonusScale * w1) * waveAvg * eg) * smoothstep(0.0, 0.65, segFrac);
        float off0 = curR0 * 0.56 + sr0 * 0.24 + 0.50;
        float off1 = curR1 * 0.56 + sr1 * 0.24 + 0.50;
        q0 = mix(p0, p1Full, min(insetFrac, segFrac)) + uDir * off0;
        q1 = p1 + uDir * off1;
        outAlpha = snowAlpha;
    } else {
        // 4 级平缓末梢轻霜
        float frostW = a_snowDir.z;
        float snowAlpha = fract(a_snowMeta.w);
        float off0 = curR0 * 0.72 + 0.55;
        float off1 = curR1 * 0.72 + 0.55;
        q0 = p0 + nSky * off0;
        q1 = p1 + nSky * off1;
        sr0 = max(0.45, curR0 * 1.15 * frostW);
        sr1 = max(0.40, curR1 * 1.05 * frostW) * smoothstep(0.0, 0.65, segFrac);
        outAlpha = snowAlpha;
    }

    vec2 segVec = q1 - q0;
    float segLen = length(segVec);
    vec2 axis = segLen > 0.001 ? (segVec / segLen) : normalize((p1Full - p0) + vec2(0.001, 0.0));
    vec2 perp = vec2(-axis.y, axis.x);

    float pad = max(sr0, sr1) + 2.0;
    float uAlong = a_corner.x > 0.5 ? (segLen + pad) : (-pad);
    float vAcross = a_corner.y * pad;
    vec2 worldPx = q0 + axis * uAlong + perp * vAcross;

    vec2 clip = (worldPx / u_atlasSize) * 2.0 - 1.0;
    gl_Position = vec4(clip.x, clip.y, 0.0, 1.0);

    v_local = vec2(uAlong, vAcross);
    v_capsule = vec4(segLen, sr0, sr1, outAlpha);
}
`;

const SNOW_FRAG_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 v_local;
varying vec4 v_capsule;

void main() {
    float segLen = v_capsule.x;
    float r0 = v_capsule.y;
    float r1 = v_capsule.z;
    float outAlpha = v_capsule.w;
    if (r0 <= 0.01 && r1 <= 0.01) discard;

    float t = segLen > 0.001 ? clamp(v_local.x / segLen, 0.0, 1.0) : 0.0;
    float rT = mix(r0, r1, t);
    float dist = length(vec2(v_local.x - t * segLen, v_local.y)) - rT;
    float cov = smoothstep(0.68, -0.68, dist);
    if (cov <= 0.004) discard;

    // 仅写入 G 通道（colorMask(false, true, false, false) + blendFunc(SRC_ALPHA, ONE_MINUS_SRC_ALPHA)）：
    // - outAlpha < 0：前景枝干擦除后景积雪（G -> 0）
    // - outAlpha > 0：真实 source-over 绘制 C1 连续积雪脊（G -> 1）
    if (outAlpha < 0.0) {
        gl_FragColor = vec4(0.0, 0.0, 0.0, cov);
    } else {
        gl_FragColor = vec4(0.0, 1.0, 0.0, clamp(outAlpha * cov, 0.0, 1.0));
    }
}
`;

interface BarkLocations {
    readonly aPts: number;
    readonly aRadBirth: number;
    readonly aCorner: number;
    readonly aMeta: number;
    readonly uGrowth: WebGLUniformLocation | null;
    readonly uTreeAge: WebGLUniformLocation | null;
    readonly uAtlasSize: WebGLUniformLocation | null;
}

interface SnowLocations {
    readonly aPts: number;
    readonly aRadBirth: number;
    readonly aCorner: number;
    readonly aSnowDir: number;
    readonly aSnowMeta: number;
    readonly uGrowth: WebGLUniformLocation | null;
    readonly uTreeAge: WebGLUniformLocation | null;
    readonly uAtlasSize: WebGLUniformLocation | null;
}

export class BranchMeshRenderer {
    private readonly gl: WebGLRenderingContext;
    private barkProg: WebGLProgram | null = null;
    private snowProg: WebGLProgram | null = null;
    private barkLoc: BarkLocations | null = null;
    private snowLoc: SnowLocations | null = null;
    private barkVbo: WebGLBuffer | null = null;
    private barkIbo: WebGLBuffer | null = null;
    private snowVbo: WebGLBuffer | null = null;
    private snowIbo: WebGLBuffer | null = null;
    private fbo: WebGLFramebuffer | null = null;
    private fboTex: WebGLTexture | null = null;

    private barkIndexCount = 0;
    private snowIndexCount = 0;
    private lastRenderedGrowth = -1;
    private lastRenderedAge = -1;

    constructor(gl: WebGLRenderingContext, assets: TreeAssets) {
        this.gl = gl;
        if (!this.initResources(assets)) {
            this.destroy();
        }
    }

    public getTexture(): WebGLTexture | null {
        return this.fboTex;
    }

    /**
     * 按需脏刷新：仅在首次渲染或 `growth` 变化超过 0.0004 时重绘 1024×1024 枝雪 FBO 并刷新 Mipmap；
     * 日常静止状态下直接返回缓存纹理（0.00ms GPU 开销）。
     */
    public ensureRendered(growth: number, treeAge = 0): WebGLTexture | null {
        if (!this.barkProg || !this.snowProg || !this.barkLoc || !this.snowLoc || !this.fbo || !this.fboTex) {
            return null;
        }
        const clamped = Math.max(0.15, Math.min(1.0, growth));
        const clampedAge = Math.max(0.0, Math.min(1.0, treeAge));
        if (
            this.lastRenderedGrowth >= 0 &&
            Math.abs(clamped - this.lastRenderedGrowth) < 0.0004 &&
            Math.abs(clampedAge - this.lastRenderedAge) < 0.0008
        ) {
            return this.fboTex;
        }

        const gl = this.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.viewport(0, 0, TREE_ATLAS_SIZE, TREE_ATLAS_SIZE);
        gl.colorMask(true, true, true, true);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND);

        // Pass 1：枝干轮廓（R）与预乘 3D 圆柱树皮光影及纵裂浮雕（B）
        const bLoc = this.barkLoc;
        gl.colorMask(true, false, true, false);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(this.barkProg);
        gl.uniform1f(bLoc.uGrowth, clamped);
        gl.uniform1f(bLoc.uTreeAge, clampedAge);
        gl.uniform1f(bLoc.uAtlasSize, TREE_ATLAS_SIZE);

        const barkStride = BARK_FLOATS_PER_VERT * 4;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.barkVbo);
        gl.enableVertexAttribArray(bLoc.aPts);
        gl.vertexAttribPointer(bLoc.aPts, 4, gl.FLOAT, false, barkStride, 0);
        gl.enableVertexAttribArray(bLoc.aRadBirth);
        gl.vertexAttribPointer(bLoc.aRadBirth, 4, gl.FLOAT, false, barkStride, 16);
        gl.enableVertexAttribArray(bLoc.aCorner);
        gl.vertexAttribPointer(bLoc.aCorner, 4, gl.FLOAT, false, barkStride, 32);
        gl.enableVertexAttribArray(bLoc.aMeta);
        gl.vertexAttribPointer(bLoc.aMeta, 4, gl.FLOAT, false, barkStride, 48);

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.barkIbo);
        gl.drawElements(gl.TRIANGLES, this.barkIndexCount, gl.UNSIGNED_SHORT, 0);

        gl.disableVertexAttribArray(bLoc.aPts);
        gl.disableVertexAttribArray(bLoc.aRadBirth);
        gl.disableVertexAttribArray(bLoc.aCorner);
        gl.disableVertexAttribArray(bLoc.aMeta);

        // Pass 2：严格按 z 深度交替执行「前景枝干遮雪」与「C1 连续重力积雪脊」（仅写入 G 通道）
        const sLoc = this.snowLoc;
        gl.colorMask(false, true, false, false);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(this.snowProg);
        gl.uniform1f(sLoc.uGrowth, clamped);
        gl.uniform1f(sLoc.uTreeAge, clampedAge);
        gl.uniform1f(sLoc.uAtlasSize, TREE_ATLAS_SIZE);

        const snowStride = SNOW_FLOATS_PER_VERT * 4;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.snowVbo);
        gl.enableVertexAttribArray(sLoc.aPts);
        gl.vertexAttribPointer(sLoc.aPts, 4, gl.FLOAT, false, snowStride, 0);
        gl.enableVertexAttribArray(sLoc.aRadBirth);
        gl.vertexAttribPointer(sLoc.aRadBirth, 4, gl.FLOAT, false, snowStride, 16);
        gl.enableVertexAttribArray(sLoc.aCorner);
        gl.vertexAttribPointer(sLoc.aCorner, 4, gl.FLOAT, false, snowStride, 32);
        gl.enableVertexAttribArray(sLoc.aSnowDir);
        gl.vertexAttribPointer(sLoc.aSnowDir, 4, gl.FLOAT, false, snowStride, 48);
        gl.enableVertexAttribArray(sLoc.aSnowMeta);
        gl.vertexAttribPointer(sLoc.aSnowMeta, 4, gl.FLOAT, false, snowStride, 64);

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.snowIbo);
        gl.drawElements(gl.TRIANGLES, this.snowIndexCount, gl.UNSIGNED_SHORT, 0);

        gl.disableVertexAttribArray(sLoc.aPts);
        gl.disableVertexAttribArray(sLoc.aRadBirth);
        gl.disableVertexAttribArray(sLoc.aCorner);
        gl.disableVertexAttribArray(sLoc.aSnowDir);
        gl.disableVertexAttribArray(sLoc.aSnowMeta);

        gl.colorMask(true, true, true, true);
        gl.disable(gl.BLEND);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);

        // 刷新 Mipmap（主着色器 LOD 3.2 采样 coarseWood 以锚定主干风动刚度）
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.fboTex);
        gl.generateMipmap(gl.TEXTURE_2D);

        this.lastRenderedGrowth = clamped;
        this.lastRenderedAge = clampedAge;
        return this.fboTex;
    }

    public destroy(contextLost = false): void {
        if (!contextLost) {
            const gl = this.gl;
            if (this.barkVbo) gl.deleteBuffer(this.barkVbo);
            if (this.barkIbo) gl.deleteBuffer(this.barkIbo);
            if (this.snowVbo) gl.deleteBuffer(this.snowVbo);
            if (this.snowIbo) gl.deleteBuffer(this.snowIbo);
            if (this.fboTex) gl.deleteTexture(this.fboTex);
            if (this.fbo) gl.deleteFramebuffer(this.fbo);
            if (this.barkProg) gl.deleteProgram(this.barkProg);
            if (this.snowProg) gl.deleteProgram(this.snowProg);
        }
        this.barkVbo = null;
        this.barkIbo = null;
        this.snowVbo = null;
        this.snowIbo = null;
        this.fboTex = null;
        this.fbo = null;
        this.barkProg = null;
        this.snowProg = null;
        this.barkLoc = null;
        this.snowLoc = null;
        this.lastRenderedGrowth = -1;
        this.lastRenderedAge = -1;
    }

    private initResources(assets: TreeAssets): boolean {
        const gl = this.gl;
        const barkProg = linkWebGLProgram(gl, BARK_VERT_SRC, BARK_FRAG_SRC, "Branch Bark");
        if (!barkProg) return false;
        const snowProg = linkWebGLProgram(gl, SNOW_VERT_SRC, SNOW_FRAG_SRC, "Branch Snow");
        if (!snowProg) {
            gl.deleteProgram(barkProg);
            return false;
        }
        this.barkProg = barkProg;
        this.snowProg = snowProg;

        this.barkLoc = {
            aPts: gl.getAttribLocation(barkProg, "a_pts"),
            aRadBirth: gl.getAttribLocation(barkProg, "a_radBirth"),
            aCorner: gl.getAttribLocation(barkProg, "a_corner"),
            aMeta: gl.getAttribLocation(barkProg, "a_meta"),
            uGrowth: gl.getUniformLocation(barkProg, "u_growth"),
            uTreeAge: gl.getUniformLocation(barkProg, "u_treeAge"),
            uAtlasSize: gl.getUniformLocation(barkProg, "u_atlasSize")
        };
        this.snowLoc = {
            aPts: gl.getAttribLocation(snowProg, "a_pts"),
            aRadBirth: gl.getAttribLocation(snowProg, "a_radBirth"),
            aCorner: gl.getAttribLocation(snowProg, "a_corner"),
            aSnowDir: gl.getAttribLocation(snowProg, "a_snowDir"),
            aSnowMeta: gl.getAttribLocation(snowProg, "a_snowMeta"),
            uGrowth: gl.getUniformLocation(snowProg, "u_growth"),
            uTreeAge: gl.getUniformLocation(snowProg, "u_treeAge"),
            uAtlasSize: gl.getUniformLocation(snowProg, "u_atlasSize")
        };

        const segs = assets.branchSegments;
        const barkQuads = Math.min(segs.length, MAX_PASS_QUADS);
        const barkVerts = new Float32Array(barkQuads * 4 * BARK_FLOATS_PER_VERT);
        const barkIdx = new Uint16Array(barkQuads * 6);

        // 计算 Pass 2 精确四边形数（每段必有 1 个前景遮雪胶囊 + 具备积雪的段附带 1 个雪脊胶囊）
        let snowQuadCount = 0;
        for (let i = 0; i < barkQuads; i++) {
            if (snowQuadCount + (segs[i].snowMode > 0 ? 2 : 1) > MAX_PASS_QUADS) break;
            snowQuadCount += segs[i].snowMode > 0 ? 2 : 1;
        }
        const snowVerts = new Float32Array(snowQuadCount * 4 * SNOW_FLOATS_PER_VERT);
        const snowIdx = new Uint16Array(snowQuadCount * 6);

        const endFlags = [0, 1, 1, 0];
        const sides = [-1, -1, 1, 1];
        let sQuad = 0;

        for (let i = 0; i < barkQuads; i++) {
            const seg = segs[i];
            const isTree2 = seg.treeId === 1 ? 1.0 : 0.0;

            for (let c = 0; c < 4; c++) {
                const off = (i * 4 + c) * BARK_FLOATS_PER_VERT;
                barkVerts[off] = seg.px0;
                barkVerts[off + 1] = seg.py0;
                barkVerts[off + 2] = seg.px1;
                barkVerts[off + 3] = seg.py1;

                barkVerts[off + 4] = seg.pr0;
                barkVerts[off + 5] = seg.pr1;
                barkVerts[off + 6] = seg.birth0;
                barkVerts[off + 7] = seg.birth1;

                barkVerts[off + 8] = endFlags[c];
                barkVerts[off + 9] = sides[c];
                barkVerts[off + 10] = seg.nx;
                barkVerts[off + 11] = seg.ny;

                barkVerts[off + 12] = seg.zFactor;
                barkVerts[off + 13] = isTree2;
                barkVerts[off + 14] = seg.arcStart;
                barkVerts[off + 15] = seg.barkSeed;
            }
            const bv = i * 4;
            const bi = i * 6;
            barkIdx[bi] = bv;
            barkIdx[bi + 1] = bv + 1;
            barkIdx[bi + 2] = bv + 2;
            barkIdx[bi + 3] = bv;
            barkIdx[bi + 4] = bv + 2;
            barkIdx[bi + 5] = bv + 3;

            const needQuads = seg.snowMode > 0 ? 2 : 1;
            if (sQuad + needQuads > snowQuadCount) continue;

            // Pass 2A：前景枝干遮雪胶囊（snowType = 0）
            this.writeSnowQuad(snowVerts, snowIdx, sQuad++, seg, 0, 0, 0, 0, endFlags, sides);

            // Pass 2B：C1 连续积雪脊（snowType = 1）或末梢轻霜（snowType = 2）
            if (seg.snowMode === 1) {
                const baseBonus = seg.depth === 1 ? 4.6 : seg.depth === 2 ? 2.5 : 1.15;
                const waveAvg = (seg.snowWave0 + seg.snowWave1) * 0.5;
                const wavePacked = waveAvg + (seg.startScale < 0.8 ? 10.0 : 0.0);
                const egInt = Math.round(Math.max(0, Math.min(1, seg.edgeGuard)) * 100);
                const alphaPacked = egInt + Math.min(0.995, Math.max(0.005, seg.snowAlpha));
                this.writeSnowQuad(snowVerts, snowIdx, sQuad++, seg, 1, baseBonus, wavePacked, alphaPacked, endFlags, sides);
            } else if (seg.snowMode === 2) {
                const frostW = Math.max(0, Math.min(1, ((seg.w0 + seg.w1) * 0.5 - 0.32) / 0.53));
                const frostSmooth = frostW * frostW * (3 - 2 * frostW);
                const alphaPacked = Math.min(0.995, Math.max(0.005, seg.snowAlpha));
                this.writeSnowQuad(snowVerts, snowIdx, sQuad++, seg, 2, 0, frostSmooth, alphaPacked, endFlags, sides);
            }
        }

        this.barkIndexCount = barkQuads * 6;
        this.snowIndexCount = sQuad * 6;

        this.barkVbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.barkVbo);
        gl.bufferData(gl.ARRAY_BUFFER, barkVerts, gl.STATIC_DRAW);

        this.barkIbo = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.barkIbo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, barkIdx, gl.STATIC_DRAW);

        this.snowVbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.snowVbo);
        gl.bufferData(gl.ARRAY_BUFFER, snowVerts, gl.STATIC_DRAW);

        this.snowIbo = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.snowIbo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, snowIdx, gl.STATIC_DRAW);

        const tex = gl.createTexture();
        if (!tex) return false;
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, TREE_ATLAS_SIZE, TREE_ATLAS_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        this.fboTex = tex;

        const fbo = gl.createFramebuffer();
        if (!fbo) return false;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
            console.error("[Homepage Water] Branch FBO incomplete:", status);
            return false;
        }
        this.fbo = fbo;
        return true;
    }

    private writeSnowQuad(
        verts: Float32Array,
        idx: Uint16Array,
        qIndex: number,
        seg: TreeAssets["branchSegments"][number],
        snowType: 0 | 1 | 2,
        baseBonus: number,
        waveOrFrost: number,
        alphaPacked: number,
        endFlags: readonly number[],
        sides: readonly number[]
    ): void {
        for (let c = 0; c < 4; c++) {
            const off = (qIndex * 4 + c) * SNOW_FLOATS_PER_VERT;
            verts[off] = seg.px0;
            verts[off + 1] = seg.py0;
            verts[off + 2] = seg.px1;
            verts[off + 3] = seg.py1;

            verts[off + 4] = seg.pr0;
            verts[off + 5] = seg.pr1;
            verts[off + 6] = seg.birth0;
            verts[off + 7] = seg.birth1;

            verts[off + 8] = endFlags[c];
            verts[off + 9] = sides[c];
            verts[off + 10] = seg.nx;
            verts[off + 11] = seg.ny;

            verts[off + 12] = seg.ux;
            verts[off + 13] = seg.uy;
            verts[off + 14] = snowType === 2 ? waveOrFrost : seg.w0;
            verts[off + 15] = seg.w1;

            verts[off + 16] = snowType;
            verts[off + 17] = baseBonus;
            verts[off + 18] = waveOrFrost;
            verts[off + 19] = alphaPacked;
        }
        const vBase = qIndex * 4;
        const iBase = qIndex * 6;
        idx[iBase] = vBase;
        idx[iBase + 1] = vBase + 1;
        idx[iBase + 2] = vBase + 2;
        idx[iBase + 3] = vBase;
        idx[iBase + 4] = vBase + 2;
        idx[iBase + 5] = vBase + 3;
    }
}
