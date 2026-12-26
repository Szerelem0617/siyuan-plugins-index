/**
 * water/sky-model.ts
 *
 * 24 小时昼夜调色盘、四季连续年度演化、无跳变连续日/月天体轨道、真实朔望月照度与多态云境权重计算。
 * 纯数学与数据模块，无 DOM / WebGL 依赖。
 */

export type Vec3 = readonly [number, number, number];

export interface SkyKey {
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

export interface SeasonKey {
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

export interface SkyUniformValues {
    horizon: [number, number, number];
    midSky: [number, number, number];
    zenith: [number, number, number];
    sunTint: [number, number, number];
    cloudLit: [number, number, number];
    cloudShadow: [number, number, number];
    deepWater: [number, number, number];
    sunGlow: number;
    cloudCover: number;
    dayVis: number;
    nightVis: number;
    sunDir: [number, number, number];
    moonDir: [number, number, number];
    domLightDir: [number, number, number];
    /** 真实朔望月照度比例 [0..1] 与相位偏移（供柔和水中月影与波光强度平滑调制） */
    moonIllum: number;
    /** [fireWeight, blueAfterglow, nightCloudDepth, cirrusFire] */
    cloudMood: readonly [number, number, number, number];
    /** 连续四季权重 [spring, summer, autumn, winter]（恒满足总和为 1） */
    seasonWeights: readonly [number, number, number, number];
    /** 365 天精细植物物候 [matureCut, budShow, witherAmt, snowCover]（落叶→枯叶→光秃→初雪→化雪→大雪维持→融雪→抽芽→满冠） */
    treePhenology: readonly [number, number, number, number];
    cirrusGain: number;
    starGain: number;
    breezeGain: number;
    winterFrost: number;
}

export interface TreePhenologyKey {
    dayOfYear: number;
    matureCut: number;
    budShow: number;
    witherAmt: number;
    snowCover: number;
}

/**
 * 365 天精细双树物候曲线（全尺寸叶片只变枯变少、绝不逆生长缩小；冬季完整经历光秃→初雪→化雪→大雪维持→融雪→春芽）：
 * - matureCut：成熟全尺寸叶落叶阈值（0.20 满冠 → 0.50 深秋落叶 → 0.68 稀疏枯叶 → 0.84 光秃）
 * - budShow：早春嫩芽显露度（仅春季萌芽期 > 0，秋冬恒为 0，杜绝冬季出现小叶逆生长）
 * - witherAmt：秋叶枯黄化程度（0.0 鲜艳红金 → 1.0 焦茶/枯褐残叶）
 * - snowCover：枝头积雪覆盖度（0.0 无雪 → 0.64 初雪 → 0.16 化雪残斑 → 1.00 深冬大雪维持 → 0.00 春融）
 */
export const TREE_PHENOLOGY_KEYS: readonly TreePhenologyKey[] = [
    { dayOfYear: 0, matureCut: 0.84, budShow: 0.00, witherAmt: 1.00, snowCover: 0.16 },
    { dayOfYear: 9, matureCut: 0.84, budShow: 0.00, witherAmt: 1.00, snowCover: 0.94 },
    { dayOfYear: 21, matureCut: 0.84, budShow: 0.00, witherAmt: 1.00, snowCover: 1.00 },
    { dayOfYear: 35, matureCut: 0.84, budShow: 0.00, witherAmt: 1.00, snowCover: 0.92 },
    { dayOfYear: 46, matureCut: 0.84, budShow: 0.00, witherAmt: 1.00, snowCover: 0.34 },
    { dayOfYear: 56, matureCut: 0.84, budShow: 0.00, witherAmt: 0.45, snowCover: 0.00 },
    { dayOfYear: 72, matureCut: 0.84, budShow: 0.85, witherAmt: 0.00, snowCover: 0.00 },
    { dayOfYear: 92, matureCut: 0.72, budShow: 1.00, witherAmt: 0.00, snowCover: 0.00 },
    { dayOfYear: 112, matureCut: 0.38, budShow: 0.45, witherAmt: 0.00, snowCover: 0.00 },
    { dayOfYear: 136, matureCut: 0.20, budShow: 0.00, witherAmt: 0.00, snowCover: 0.00 },
    { dayOfYear: 258, matureCut: 0.22, budShow: 0.00, witherAmt: 0.00, snowCover: 0.00 },
    { dayOfYear: 287, matureCut: 0.34, budShow: 0.00, witherAmt: 0.06, snowCover: 0.00 },
    { dayOfYear: 306, matureCut: 0.50, budShow: 0.00, witherAmt: 0.58, snowCover: 0.00 },
    { dayOfYear: 320, matureCut: 0.68, budShow: 0.00, witherAmt: 0.96, snowCover: 0.00 },
    { dayOfYear: 332, matureCut: 0.84, budShow: 0.00, witherAmt: 1.00, snowCover: 0.00 },
    { dayOfYear: 344, matureCut: 0.84, budShow: 0.00, witherAmt: 1.00, snowCover: 0.00 },
    { dayOfYear: 354, matureCut: 0.84, budShow: 0.00, witherAmt: 1.00, snowCover: 0.64 },
    { dayOfYear: 361, matureCut: 0.84, budShow: 0.00, witherAmt: 1.00, snowCover: 0.28 }
];

// 6 锚点 24 小时浅色通透镜湖调色盘（0:00 月宵沉静深邃 → 5:45 破晓 → 9:00 清晨 → 13:00 晴空 → 17:45 暮金 → 20:15 蓝调）
export const LIGHT_SKY_KEYS: readonly SkyKey[] = [
    {
        hour: 0.0,
        horizon: [0.525, 0.598, 0.738], midSky: [0.295, 0.402, 0.605], zenith: [0.125, 0.218, 0.422],
        sunTint: [0.785, 0.855, 0.955], cloudLit: [0.625, 0.690, 0.805], cloudShadow: [0.222, 0.312, 0.492],
        deepWater: [0.050, 0.105, 0.242], sunGlow: 0.14, cloudCover: 0.40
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
        horizon: [0.708, 0.738, 0.862], midSky: [0.435, 0.542, 0.765], zenith: [0.198, 0.328, 0.608],
        sunTint: [0.865, 0.675, 0.805], cloudLit: [0.828, 0.778, 0.858], cloudShadow: [0.365, 0.445, 0.658],
        deepWater: [0.088, 0.168, 0.365], sunGlow: 0.26, cloudCover: 0.42
    }
];

// 6 锚点 24 小时深色电影感天穹调色盘
export const DARK_SKY_KEYS: readonly SkyKey[] = [
    {
        hour: 0.0,
        horizon: [0.014, 0.030, 0.074], midSky: [0.025, 0.056, 0.134], zenith: [0.008, 0.019, 0.054],
        sunTint: [0.395, 0.535, 0.785], cloudLit: [0.238, 0.355, 0.548], cloudShadow: [0.034, 0.068, 0.148],
        deepWater: [0.004, 0.012, 0.034], sunGlow: 0.20, cloudCover: 0.40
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
        horizon: [0.082, 0.080, 0.178], midSky: [0.050, 0.074, 0.178], zenith: [0.016, 0.029, 0.084],
        sunTint: [0.565, 0.375, 0.585], cloudLit: [0.375, 0.352, 0.568], cloudShadow: [0.050, 0.070, 0.168],
        deepWater: [0.009, 0.018, 0.050], sunGlow: 0.38, cloudCover: 0.42
    }
];

// 4 季节连续年度演化锚点（冬 1/15 → 春 4/15 → 夏 7/15 → 秋 10/15，365 天平滑闭合）
export const SEASON_KEYS: readonly SeasonKey[] = [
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

export const SEASON_PRESETS: readonly { dayOfYear: number; icon: string; name: string }[] = [
    { dayOfYear: 105, icon: "🌸", name: "春" },
    { dayOfYear: 196, icon: "☀️", name: "夏" },
    { dayOfYear: 288, icon: "🍁", name: "秋" },
    { dayOfYear: 15, icon: "❄️", name: "冬" }
];

const REF_NEW_MOON_MS = Date.UTC(2000, 0, 6, 18, 14, 0);
const SYNODIC_MONTH_MS = 29.53058867 * 86400000;

export function smoothstep(edge0: number, edge1: number, x: number): number {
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

export function getLocalDayHour(): number {
    const now = new Date();
    return now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
}

export function getLocalDayOfYear(): number {
    const now = new Date();
    const start = new Date(now.getFullYear(), 0, 1);
    return (now.getTime() - start.getTime()) / 86400000;
}

export function formatHourClock(hour: number): string {
    const wrapped = ((hour % 24) + 24) % 24;
    const totalMin = Math.round(wrapped * 60) % (24 * 60);
    const hh = String(Math.floor(totalMin / 60)).padStart(2, "0");
    const mm = String(totalMin % 60).padStart(2, "0");
    return `${hh}:${mm}`;
}

export function describeSkyPhase(hour: number): { icon: string; name: string } {
    const h = ((hour % 24) + 24) % 24;
    if (h >= 4.75 && h < 7.25) return { icon: "🌅", name: "破晓" };
    if (h >= 7.25 && h < 11.0) return { icon: "🌤️", name: "清晨" };
    if (h >= 11.0 && h < 16.0) return { icon: "☀️", name: "晴空" };
    if (h >= 16.0 && h < 19.0) return { icon: "🌇", name: "暮金" };
    if (h >= 19.0 && h < 21.5) return { icon: "🌆", name: "蓝调" };
    return { icon: "🌙", name: "月宵" };
}

export function describeSeason(dayOfYear: number): { index: number; icon: string; name: string } {
    const d = ((dayOfYear % 365) + 365) % 365;
    if (d >= 60 && d < 151) return { index: 0, icon: "🌸", name: "春" };
    if (d >= 151 && d < 243) return { index: 1, icon: "☀️", name: "夏" };
    if (d >= 243 && d < 334) return { index: 2, icon: "🍁", name: "秋" };
    return { index: 3, icon: "❄️", name: "冬" };
}

function getWinterWeight(dayOfYear: number): number {
    const d = ((dayOfYear % 365) + 365) % 365;
    const dist = Math.min(Math.abs(d - 15), 365 - Math.abs(d - 15));
    return 1 - smoothstep(18, 62, dist);
}

export function evaluateTreePhenology(dayOfYear: number): readonly [number, number, number, number] {
    const d = ((dayOfYear % 365) + 365) % 365;
    let idx = TREE_PHENOLOGY_KEYS.length - 1;
    for (let i = 0; i < TREE_PHENOLOGY_KEYS.length - 1; i++) {
        if (d >= TREE_PHENOLOGY_KEYS[i].dayOfYear && d < TREE_PHENOLOGY_KEYS[i + 1].dayOfYear) {
            idx = i;
            break;
        }
    }
    const a = TREE_PHENOLOGY_KEYS[idx];
    const b = TREE_PHENOLOGY_KEYS[(idx + 1) % TREE_PHENOLOGY_KEYS.length];
    const span = b.dayOfYear > a.dayOfYear ? b.dayOfYear - a.dayOfYear : 365 - a.dayOfYear + b.dayOfYear;
    const dist = d >= a.dayOfYear ? d - a.dayOfYear : 365 - a.dayOfYear + d;
    const k = smoothstep(0, 1, dist / span);
    return [
        a.matureCut + (b.matureCut - a.matureCut) * k,
        a.budShow + (b.budShow - a.budShow) * k,
        a.witherAmt + (b.witherAmt - a.witherAmt) * k,
        a.snowCover + (b.snowCover - a.snowCover) * k
    ];
}

export function evaluateSeasonWeights(dayOfYear: number): readonly [number, number, number, number] {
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

    // SEASON_KEYS 顺序为 [0:冬, 1:春, 2:夏, 3:秋]，重排为标准 [春, 夏, 秋, 冬] 供着色器四季树影与天气演化共用
    const rawW: [number, number, number, number] = [0, 0, 0, 0];
    rawW[idx] = 1 - k;
    rawW[(idx + 1) % SEASON_KEYS.length] = k;
    return [rawW[1], rawW[2], rawW[3], rawW[0]];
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
    const seasonWeights = evaluateSeasonWeights(d);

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
        breezeGain: a.breezeGain + (b.breezeGain - a.breezeGain) * k,
        seasonWeights
    };
}

/**
 * 基于真实朔望月周期（29.53058867 天）计算当下月相照度比例 [0..1]（0=朔新月, 1=望满月）。
 */
export function computeLunarIllum(nowMs: number): number {
    const cycle = (((nowMs - REF_NEW_MOON_MS) / SYNODIC_MONTH_MS) % 1 + 1) % 1;
    return 0.5 * (1 - Math.cos(cycle * Math.PI * 2));
}

export function evaluateSkyUniforms(hour: number, dayOfYear: number, dark: boolean, nowMs: number): SkyUniformValues {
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

    // 太阳连续轨迹：破晓自左远岸地平线自然升起，正午越过湖心，黄昏平稳落至画面右侧黄金区间（x≈+0.24..+0.30，夕阳碎金光柱全程留在画面内）后沉入天际
    const daySpan = Math.max(9.0, season.sunsetHour - season.sunriseHour + 2.2);
    const sunPhase = clamp01((h - (season.sunriseHour - 1.1)) / daySpan);
    const sunArc = Math.sin(sunPhase * Math.PI);
    const sunElev = 0.08 + (0.35 + season.sunElevBias * 0.55) * sunArc;
    const sunDir = norm3(-0.34 + 0.68 * sunPhase, sunElev, 1.0);

    // 月球连续轨迹：锚定正午 12:00 起算，从屏幕右上方外缘（x=+0.64, y=0.15）平滑滑入夜空，午夜高悬于页头上方空域，破晓从左上方外缘自然落出画面
    const sinceNoon = ((h - 12.0) % 24 + 24) % 24;
    const moonNorm = clamp01((sinceNoon - 5.5) / 13.0);
    const moonArc = Math.sin(moonNorm * Math.PI);
    const moonDir = norm3(0.64 - 1.28 * moonNorm, 0.15 + 0.21 * moonArc, 1.0);

    // 主光源方向连续平滑过渡（消除昼夜交替瞬间云影方向硬切换）
    const lightMix = smoothstep(0.15, 0.85, dayVis);
    const domLightDir = norm3(
        moonDir[0] + (sunDir[0] - moonDir[0]) * lightMix,
        moonDir[1] + (sunDir[1] - moonDir[1]) * lightMix,
        moonDir[2] + (sunDir[2] - moonDir[2]) * lightMix
    );

    // 多态真实云境平滑权重（晨曦火烧云 / 暮色火烧云 / 蓝调高空余晖 / 深夜银边流云）
    const dawnCenter = (season.sunriseHour + 5.75) * 0.5 + 0.05;
    const sunsetCenter = (season.sunsetHour + 17.75) * 0.5;
    const dawnDist = h - dawnCenter;
    const sunsetDist = h - sunsetCenter;
    const dawnFire = Math.exp(-(dawnDist * dawnDist) / (1.05 * 1.05));
    const sunsetFire = Math.exp(-(sunsetDist * sunsetDist) / (1.28 * 1.28));
    const fireWeight = clamp01(Math.max(dawnFire * 0.82, sunsetFire));

    const eveBlueDist = h - (sunsetCenter + 1.65);
    const mornBlueDist = h - (dawnCenter - 0.95);
    const blueAfterglow = clamp01(Math.max(
        Math.exp(-(eveBlueDist * eveBlueDist) / (1.12 * 1.12)),
        Math.exp(-(mornBlueDist * mornBlueDist) / (0.85 * 0.85)) * 0.62
    ));
    const nightCloudDepth = smoothstep(0.18, 0.88, nightVis);
    const cirrusFire = clamp01(fireWeight + blueAfterglow * 0.82);

    const colorScale = dark ? 0.55 : 1.0;
    const treePhenology = evaluateTreePhenology(dayOfYear);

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
        domLightDir,
        moonIllum: computeLunarIllum(nowMs),
        cloudMood: [fireWeight, blueAfterglow, nightCloudDepth, cirrusFire] as const,
        seasonWeights: season.seasonWeights,
        treePhenology,
        cirrusGain: season.cirrusGain,
        starGain: season.starGain,
        breezeGain: season.breezeGain,
        winterFrost: getWinterWeight(dayOfYear) * (0.45 + 0.55 * treePhenology[3])
    };
}
