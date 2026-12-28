/**
 * water/gl-utils.ts
 *
 * 水面引擎公共数学与 WebGL1 着色器编译/Uniform 绑定工具（消除跨模块重复样板）。
 */

export function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

export function compileWebGLShader(
    gl: WebGLRenderingContext,
    type: number,
    src: string,
    label: string
): WebGLShader | null {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.error(`[Homepage Water] ${label} shader compile failed:`, gl.getShaderInfoLog(sh));
        gl.deleteShader(sh);
        return null;
    }
    return sh;
}

export function linkWebGLProgram(
    gl: WebGLRenderingContext,
    vertSrc: string,
    fragSrc: string,
    label: string
): WebGLProgram | null {
    const vs = compileWebGLShader(gl, gl.VERTEX_SHADER, vertSrc, `${label} VS`);
    if (!vs) return null;
    const fs = compileWebGLShader(gl, gl.FRAGMENT_SHADER, fragSrc, `${label} FS`);
    if (!fs) {
        gl.deleteShader(vs);
        return null;
    }
    const prog = gl.createProgram();
    if (!prog) {
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        return null;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        console.error(`[Homepage Water] ${label} program link failed:`, gl.getProgramInfoLog(prog));
        gl.deleteProgram(prog);
        return null;
    }
    return prog;
}

export function getUniformLocations<K extends string>(
    gl: WebGLRenderingContext,
    prog: WebGLProgram,
    spec: Record<K, string>
): Record<K, WebGLUniformLocation | null> {
    const out = {} as Record<K, WebGLUniformLocation | null>;
    for (const key in spec) {
        out[key] = gl.getUniformLocation(prog, spec[key]);
    }
    return out;
}
