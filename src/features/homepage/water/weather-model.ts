/**
 * water/weather-model.ts
 *
 * IndexOS 主页「天光云影」天气系统核心模型：
 * - 6 套通透氛围感天气预设：晴朗 / 阴天 / 大雾 / 细雨 / 骤雨 / 飘雪（全部克制调亮与去灰闷，拒绝压抑感）
 * - 「自然流转（auto）」确定性气象演化：按年/日/3小时气象窗 + 四季与昼夜物理权重自然演化，同天同时段稳定不乱跳
 * - 物理分步平滑过渡状态机（云先聚再落雨雪、雨雪先收再云开；手动切换 ~1.6s 顺滑响应，自然跨时段 ~18s 极缓静谧演化）
 * - 骤雨远景片状云底闪电脉冲生成器（柔和照亮远方云腹并映入湖面）
 *
 * 纯数学与数据模块，无 DOM / WebGL 依赖。
 */

import { evaluateSeasonWeights, type SkyUniformValues, type Vec3 } from "./sky-model";

export type WeatherKind = "clear" | "cloudy" | "fog" | "rain" | "storm" | "snow";
export type WeatherMode = "auto" | WeatherKind;

export interface WeatherBlend {
    overcast: number;
    rain: number;
    snow: number;
    mist: number;
    storm: number;
    windBoost: number;
}

export interface WeatherPreset extends WeatherBlend {
    readonly id: WeatherKind;
    readonly icon: string;
    readonly name: string;
}

export const AUTO_WEATHER_META = {
    id: "auto" as const,
    icon: "✨",
    name: "自然"
};

export const WEATHER_PRESETS: readonly WeatherPreset[] = [
    {
        id: "clear",
        icon: "☀️",
        name: "晴朗",
        overcast: 0.0,
        rain: 0.0,
        snow: 0.0,
        mist: 0.0,
        storm: 0.0,
        windBoost: 1.0
    },
    {
        id: "cloudy",
        icon: "☁️",
        name: "阴天",
        overcast: 0.74,
        rain: 0.0,
        snow: 0.0,
        mist: 0.14,
        storm: 0.0,
        windBoost: 0.88
    },
    {
        id: "fog",
        icon: "🌫️",
        name: "大雾",
        overcast: 0.18,
        rain: 0.0,
        snow: 0.0,
        mist: 0.94,
        storm: 0.0,
        windBoost: 0.92
    },
    {
        id: "rain",
        icon: "🌧️",
        name: "细雨",
        overcast: 0.70,
        rain: 0.64,
        snow: 0.0,
        mist: 0.40,
        storm: 0.0,
        windBoost: 1.18
    },
    {
        id: "storm",
        icon: "⛈️",
        name: "骤雨",
        overcast: 0.92,
        rain: 1.0,
        snow: 0.0,
        mist: 0.50,
        storm: 1.0,
        windBoost: 1.65
    },
    {
        id: "snow",
        icon: "❄️",
        name: "飘雪",
        overcast: 0.56,
        rain: 0.0,
        snow: 1.0,
        mist: 0.42,
        storm: 0.0,
        windBoost: 0.72
    }
];

const WEATHER_MAP = new Map<WeatherKind, WeatherPreset>(WEATHER_PRESETS.map(p => [p.id, p]));

export function isWeatherKind(value: unknown): value is WeatherKind {
    return typeof value === "string" && WEATHER_MAP.has(value as WeatherKind);
}

export function isWeatherMode(value: unknown): value is WeatherMode {
    return value === "auto" || isWeatherKind(value);
}

export function getWeatherPreset(kind: WeatherKind): WeatherPreset {
    return WEATHER_MAP.get(kind) ?? WEATHER_PRESETS[0];
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = clamp01((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
}

function mixNum(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

function mix3(a: Vec3, b: Vec3, t: number): [number, number, number] {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function desaturate3(c: Vec3, amount: number): [number, number, number] {
    const lum = c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114;
    return [
        c[0] + (lum - c[0]) * amount,
        c[1] + (lum - c[1]) * amount,
        c[2] + (lum - c[2]) * amount
    ];
}

function scale3(c: Vec3, s: number): [number, number, number] {
    return [clamp01(c[0] * s), clamp01(c[1] * s), clamp01(c[2] * s)];
}

/** 32-bit SplitMix/Murmur 终结哈希，输出 [0, 1) 均匀确定性随机数 */
function hashUnit(seed: number): number {
    let h = seed | 0;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h = (h ^ (h >>> 16)) >>> 0;
    return h / 4294967296;
}

/**
 * 确定性四季 + 时辰「自然流转」天气求解器：
 * - 每 3 小时一个气象窗口，同一日期同一时段返回完全一致的天气（切页不乱跳）；
 * - 晨间与深夜偏向诗意「大雾」，夏日午后偶发「骤雨」，寒冬多「飘雪」与清冽「晴朗」，整体保证晴/柔云/轻雾占主体、明朗不压抑。
 */
export function evaluateAutoWeather(dayOfYear: number, dayHour: number, year: number): WeatherKind {
    const h = ((dayHour % 24) + 24) % 24;
    const d = Math.floor(((dayOfYear % 365) + 365) % 365);
    const slot = Math.floor(h / 3); // 0..7（每 3 小时一窗）

    const [sp, su, au, wi] = evaluateSeasonWeights(d);

    // 1. 季节基础概率权重（总和约 1.0，晴朗+柔云+轻雾合计约 68%，避免长期阴郁压抑）
    let wClear = sp * 0.38 + su * 0.44 + au * 0.40 + wi * 0.36;
    let wCloudy = sp * 0.18 + su * 0.14 + au * 0.18 + wi * 0.16;
    let wFog = sp * 0.16 + su * 0.08 + au * 0.18 + wi * 0.12;
    let wRain = sp * 0.24 + su * 0.18 + au * 0.18 + wi * 0.03;
    let wStorm = sp * 0.04 + su * 0.16 + au * 0.03 + wi * 0.00;
    let wSnow = sp * 0.00 + su * 0.00 + au * 0.03 + wi * 0.33;

    // 2. 时辰物理微调（晨雾 / 午后对流雨 / 深夜清寂）
    const isMorningFog = h >= 5.0 && h < 9.0;
    const isNightMist = h >= 21.0 || h < 5.0;
    const isAfternoon = h >= 12.0 && h < 18.0;

    if (isMorningFog) {
        wFog *= 1.85;
        wStorm *= 0.25;
    } else if (isNightMist) {
        wFog *= 1.25;
        wStorm *= 0.60;
    } else if (isAfternoon) {
        wFog *= 0.42;
        wClear *= 1.12;
        wStorm *= 1.45;
    }

    // 3. 确定性时段哈希抽取（结合日主调微偏，让同一天天气具有自然连贯性而非每 3 小时剧烈反跳）
    const dayKey = year * 409 + d * 17;
    const dayMood = hashUnit(dayKey ^ 0x51a7c3);
    if (dayMood < 0.36) {
        // 偏晴朗日
        wClear *= 1.45;
        wCloudy *= 1.15;
    } else if (dayMood > 0.78) {
        // 偏水汽/降水日
        wFog *= 1.20;
        wRain *= 1.35;
        wSnow *= 1.35;
    }

    const total = wClear + wCloudy + wFog + wRain + wStorm + wSnow;
    const r = hashUnit(dayKey * 31 + slot * 977 + 0x2f6e2b) * total;

    let acc = wClear;
    if (r < acc) return "clear";
    acc += wCloudy;
    if (r < acc) return "cloudy";
    acc += wFog;
    if (r < acc) return "fog";
    acc += wRain;
    if (r < acc) return "rain";
    acc += wStorm;
    if (r < acc) return "storm";
    return "snow";
}

/**
 * 实时天气分步过渡与远景雷电状态机：
 * - 手动切换：约 10 秒舒缓无感过渡（云先聚再落雨雪、雨雪先收再云开），彻底不突兀；
 * - 自然流转跨时段：约 18 秒极缓静谧演化，工作时无感自然变天；
 * - 骤雨态调度柔和远天云底片状闪电。
 */
export class WeatherTransitionController {
    public target: WeatherKind;
    public readonly blend: WeatherBlend;
    public lightning = 0;
    public lightningX = 0.24;

    private transitionRate = 0.44;
    private lastStepMs = 0;
    private nextBoltCountdown = 4.2;
    private boltElapsed = -1;
    private boltDuration = 0.65;

    constructor(initial: WeatherKind = "clear") {
        this.target = initial;
        const p = getWeatherPreset(initial);
        this.blend = {
            overcast: p.overcast,
            rain: p.rain,
            snow: p.snow,
            mist: p.mist,
            storm: p.storm,
            windBoost: p.windBoost
        };
    }

    public setTarget(kind: WeatherKind, immediate = false, slowNatural = false): void {
        this.target = kind;
        this.transitionRate = slowNatural ? 0.24 : 0.44;
        if (immediate) {
            const p = getWeatherPreset(kind);
            this.blend.overcast = p.overcast;
            this.blend.rain = p.rain;
            this.blend.snow = p.snow;
            this.blend.mist = p.mist;
            this.blend.storm = p.storm;
            this.blend.windBoost = p.windBoost;
            this.lightning = 0;
            this.boltElapsed = -1;
            this.nextBoltCountdown = 3.8 + Math.random() * 5.0;
        }
    }

    public isTransitioning(): boolean {
        const p = getWeatherPreset(this.target);
        const eps = 0.0025;
        return (
            Math.abs(this.blend.overcast - p.overcast) > eps ||
            Math.abs(this.blend.rain - p.rain) > eps ||
            Math.abs(this.blend.snow - p.snow) > eps ||
            Math.abs(this.blend.mist - p.mist) > eps ||
            Math.abs(this.blend.storm - p.storm) > eps ||
            Math.abs(this.blend.windBoost - p.windBoost) > eps
        );
    }

    public needsHighFps(): boolean {
        const fogFlow = this.blend.mist - Math.max(this.blend.rain, this.blend.snow) * 0.65;
        return (
            this.isTransitioning() ||
            this.blend.rain > 0.008 ||
            this.blend.snow > 0.008 ||
            fogFlow > 0.20 ||
            this.lightning > 0.005
        );
    }

    public step(nowMs: number): void {
        if (this.lastStepMs <= 0) {
            this.lastStepMs = nowMs;
            return;
        }
        const dt = Math.min(0.12, Math.max(0, (nowMs - this.lastStepMs) / 1000));
        this.lastStepMs = nowMs;
        if (dt <= 0) return;

        const p = getWeatherPreset(this.target);
        const r = this.transitionRate;
        const stepWith = (cur: number, dst: number, speed: number) => {
            if (Math.abs(dst - cur) < 0.0015) return dst;
            const alpha = 1 - Math.exp(-dt * speed);
            return cur + (dst - cur) * alpha;
        };

        // 气象先后层次：聚云略快于落雨/落雪，停雨/停雪略快于云散
        const enteringPrecip = (p.rain > this.blend.rain + 0.05) || (p.snow > this.blend.snow + 0.05);
        const leavingPrecip = (p.rain < this.blend.rain - 0.05) || (p.snow < this.blend.snow - 0.05);

        const cloudRate = enteringPrecip ? r * 1.35 : leavingPrecip ? r * 0.78 : r;
        this.blend.overcast = stepWith(this.blend.overcast, p.overcast, cloudRate);

        const cloudReady = smoothstep(0.24, 0.52, this.blend.overcast);
        const rainRate = p.rain > this.blend.rain ? r * (0.45 + 0.75 * cloudReady) : r * 1.45;
        const snowRate = p.snow > this.blend.snow ? r * (0.48 + 0.72 * cloudReady) : r * 1.45;

        this.blend.rain = stepWith(this.blend.rain, p.rain, rainRate);
        this.blend.snow = stepWith(this.blend.snow, p.snow, snowRate);
        this.blend.mist = stepWith(this.blend.mist, p.mist, r * 0.92);
        this.blend.storm = stepWith(this.blend.storm, p.storm, p.storm > this.blend.storm ? r * 0.85 : r * 1.40);
        this.blend.windBoost = stepWith(this.blend.windBoost, p.windBoost, r);

        // 远天云底片状闪电（仅在骤雨态偶发，双脉冲余晖模拟真实云间放电，克制不刺眼）
        if (this.blend.storm > 0.35) {
            if (this.boltElapsed >= 0) {
                this.boltElapsed += dt;
                const u = this.boltElapsed / this.boltDuration;
                if (u >= 1) {
                    this.boltElapsed = -1;
                    this.lightning = 0;
                    this.nextBoltCountdown = 6.5 + Math.random() * 8.5;
                } else {
                    const pulse1 = Math.exp(-Math.pow((u - 0.14) / 0.09, 2));
                    const pulse2 = 0.68 * Math.exp(-Math.pow((u - 0.44) / 0.16, 2));
                    this.lightning = clamp01((pulse1 + pulse2) * 0.72 * this.blend.storm);
                }
            } else {
                this.lightning = 0;
                this.nextBoltCountdown -= dt;
                if (this.nextBoltCountdown <= 0) {
                    this.boltElapsed = 0;
                    this.boltDuration = 0.56 + Math.random() * 0.28;
                    this.lightningX = (Math.random() - 0.5) * 1.15;
                }
            }
        } else {
            this.boltElapsed = -1;
            this.lightning = Math.max(0, this.lightning - dt * 4.0);
        }
    }
}

/**
 * 将平滑天气权重无冲突融合到 24 小时 + 四季基础天空参数上：
 * - 阴天（cloudy）：清透珍珠银蓝层叠柔云 + 云隙微光，明亮舒朗绝不灰闷；
 * - 大雾（fog）：仙气琉璃淡蓝晨岚 / 月华烟湖，配合着色器水面流岚与日晕月华，空灵通透绝不死灰；
 * - 细雨 / 骤雨 / 飘雪：均保持干净冰蓝基调与高阅读对比度。
 */
export function applyWeatherToSky(sky: SkyUniformValues, w: WeatherBlend, dark: boolean): SkyUniformValues {
    const ov = clamp01(w.overcast);
    const rain = clamp01(w.rain);
    const snow = clamp01(w.snow);
    const mist = clamp01(w.mist);
    const storm = clamp01(w.storm);
    if (ov <= 0.002 && rain <= 0.002 && snow <= 0.002 && mist <= 0.002 && storm <= 0.002) {
        return sky;
    }

    const dayVis = sky.dayVis;
    const nightVis = sky.nightVis;
    // 纯大雾强度（剥离雨雪伴生的轻雾，使大雾拥有独立空灵珍珠冰蓝光影）
    const fogStr = clamp01(mist - Math.max(rain, snow) * 0.65);

    // 1. 阴天（cloudy）与降水基础色板：保留讨喜的清雅浅蓝色调（夜晚同步压低亮度与清静月夜衔接）
    const cloudyHorizon: Vec3 = dark
        ? mix3([0.092, 0.138, 0.212], [0.036, 0.060, 0.112], nightVis)
        : mix3([0.742, 0.828, 0.918], [0.405, 0.485, 0.632], nightVis);
    const cloudyMid: Vec3 = dark
        ? mix3([0.068, 0.112, 0.192], [0.025, 0.046, 0.094], nightVis)
        : mix3([0.558, 0.692, 0.848], [0.285, 0.378, 0.548], nightVis);
    const cloudyZenith: Vec3 = dark
        ? mix3([0.038, 0.072, 0.138], [0.015, 0.030, 0.068], nightVis)
        : mix3([0.382, 0.548, 0.758], [0.182, 0.275, 0.455], nightVis);
    const cloudyWater: Vec3 = dark
        ? [0.014, 0.028, 0.060]
        : mix3([0.215, 0.348, 0.510], [0.092, 0.162, 0.295], nightVis);

    // 大雾（fog）：清透深润的琉璃青蓝镜湖底色（与上方飘浮的亮白流岚形成清晰明暗与空间分层，绝不把水面洗成灰雾！）
    const fogHorizon: Vec3 = dark
        ? mix3([0.115, 0.172, 0.242], [0.052, 0.088, 0.146], nightVis)
        : mix3([0.755, 0.842, 0.912], [0.412, 0.505, 0.642], nightVis);
    const fogMid: Vec3 = dark
        ? mix3([0.072, 0.122, 0.192], [0.032, 0.062, 0.116], nightVis)
        : mix3([0.485, 0.648, 0.805], [0.275, 0.378, 0.548], nightVis);
    const fogZenith: Vec3 = dark
        ? mix3([0.042, 0.080, 0.142], [0.018, 0.038, 0.080], nightVis)
        : mix3([0.325, 0.505, 0.712], [0.180, 0.280, 0.455], nightVis);

    // 骤雨（storm）：电影感清冷靛蓝（保留清冽色相，拒绝脏暗灰褐）
    const stormHorizon: Vec3 = dark
        ? [0.036, 0.062, 0.112]
        : mix3([0.705, 0.775, 0.862], [0.418, 0.488, 0.625], nightVis);
    const stormMid: Vec3 = dark
        ? [0.024, 0.046, 0.094]
        : mix3([0.528, 0.625, 0.752], [0.282, 0.362, 0.522], nightVis);
    const stormZenith: Vec3 = dark
        ? [0.012, 0.026, 0.062]
        : mix3([0.362, 0.475, 0.635], [0.165, 0.242, 0.408], nightVis);

    // 飘雪（snow）：纯净银白冰蓝
    const snowHorizon: Vec3 = dark
        ? mix3([0.125, 0.175, 0.258], [0.048, 0.082, 0.148], nightVis)
        : mix3([0.915, 0.952, 0.988], [0.555, 0.638, 0.775], nightVis);
    const snowMid: Vec3 = dark
        ? mix3([0.094, 0.144, 0.228], [0.034, 0.064, 0.128], nightVis)
        : mix3([0.765, 0.852, 0.945], [0.412, 0.505, 0.678], nightVis);
    const snowZenith: Vec3 = dark
        ? mix3([0.056, 0.098, 0.176], [0.020, 0.040, 0.090], nightVis)
        : mix3([0.588, 0.718, 0.865], [0.275, 0.375, 0.568], nightVis);

    const desatAmt = clamp01(ov * 0.20 + storm * 0.16 + fogStr * 0.24);
    let horizon = mix3(desaturate3(sky.horizon, desatAmt), cloudyHorizon, ov * 0.62);
    let midSky = mix3(desaturate3(sky.midSky, desatAmt), cloudyMid, ov * 0.66);
    let zenith = mix3(desaturate3(sky.zenith, desatAmt), cloudyZenith, ov * 0.62);
    let deepWater = mix3(desaturate3(sky.deepWater, desatAmt * 0.65), cloudyWater, ov * 0.46);

    if (fogStr > 0.002) {
        horizon = mix3(horizon, fogHorizon, fogStr * 0.68);
        midSky = mix3(midSky, fogMid, fogStr * 0.68);
        zenith = mix3(zenith, fogZenith, fogStr * 0.64);
        deepWater = mix3(deepWater, dark ? [0.026, 0.058, 0.098] : [0.165, 0.312, 0.468], fogStr * 0.60);
    }
    if (storm > 0.002) {
        horizon = mix3(horizon, stormHorizon, storm * 0.52);
        midSky = mix3(midSky, stormMid, storm * 0.56);
        zenith = mix3(zenith, stormZenith, storm * 0.54);
        deepWater = scale3(deepWater, 1 - storm * (dark ? 0.24 : 0.14));
    }
    if (snow > 0.002) {
        horizon = mix3(horizon, snowHorizon, snow * 0.62);
        midSky = mix3(midSky, snowMid, snow * 0.56);
        zenith = mix3(zenith, snowZenith, snow * 0.48);
    }

    // 2. 云层雕刻感与清雅浅蓝调：阴天为柔和珍珠云顶 + 淡晴蓝云腹（既护眼又保留讨喜的浅蓝空气感）
    let cloudLit = mix3(
        desaturate3(sky.cloudLit, ov * 0.22),
        dark ? [0.38, 0.49, 0.64] : [0.875, 0.905, 0.942],
        ov * 0.62
    );
    let cloudShadow = mix3(
        desaturate3(sky.cloudShadow, ov * 0.28),
        dark ? [0.13, 0.21, 0.34] : [0.525, 0.642, 0.785],
        ov * 0.64
    );
    if (fogStr > 0.002) {
        cloudLit = mix3(cloudLit, dark ? [0.30, 0.42, 0.56] : [0.92, 0.955, 0.985], fogStr * 0.62);
        cloudShadow = mix3(cloudShadow, dark ? [0.11, 0.18, 0.28] : [0.54, 0.67, 0.81], fogStr * 0.65);
    }
    if (storm > 0.002) {
        cloudLit = scale3(cloudLit, 1 - storm * (dark ? 0.30 : 0.18));
        cloudShadow = scale3(cloudShadow, 1 - storm * (dark ? 0.38 : 0.24));
    }
    if (snow > 0.002) {
        cloudLit = mix3(cloudLit, dark ? [0.44, 0.55, 0.72] : [0.94, 0.965, 0.99], snow * 0.58);
        cloudShadow = mix3(cloudShadow, dark ? [0.20, 0.30, 0.46] : [0.66, 0.76, 0.88], snow * 0.60);
    }

    // 3. 云量、天光微隙与星河衰减：阴天保留适度浅蓝天隙（0.70），大雾保留柔散浅云倒影让清晰水面保有空间层次
    const targetCover = Math.max(
        sky.cloudCover * (1 - fogStr * 0.25),
        mixNum(sky.cloudCover, 0.70, ov) * (1 - fogStr * 0.34) + storm * 0.16 + snow * 0.06
    );
    const cloudCover = clamp01(Math.min(0.88, targetCover));
    const sunGlow = sky.sunGlow * (1 - ov * 0.46 - storm * 0.26) + fogStr * 0.12 * dayVis;
    const sunTint = mix3(sky.sunTint, dark ? [0.68, 0.70, 0.72] : [0.95, 0.92, 0.88], clamp01(ov * 0.36 + fogStr * 0.42));

    const [fireWeight, blueAfterglow, nightCloudDepth, cirrusFire] = sky.cloudMood;
    const moodAtten = 1 - ov * 0.38 - storm * 0.32 - fogStr * 0.24;
    const cloudMood: readonly [number, number, number, number] = [
        fireWeight * Math.max(0.18, moodAtten),
        blueAfterglow * (1 - ov * 0.28),
        Math.min(1, nightCloudDepth + storm * 0.16 * nightVis),
        cirrusFire * Math.max(0.18, moodAtten)
    ];

    const starGain = sky.starGain * Math.max(0.06, 1 - ov * 0.78 - fogStr * 0.68 - storm * 0.16);
    const cirrusGain = sky.cirrusGain * (1 - ov * 0.36 - fogStr * 0.52);
    const breezeGain = sky.breezeGain * w.windBoost;
    const winterFrost = Math.max(sky.winterFrost, snow * (dark ? 0.52 : 0.68));
    const rainDayMute = dayVis * (1 - ov * 0.12 - rain * 0.16);

    return {
        ...sky,
        horizon,
        midSky,
        zenith,
        sunTint,
        cloudLit,
        cloudShadow,
        deepWater,
        sunGlow: clamp01(sunGlow),
        cloudCover,
        dayVis: Math.max(0, rainDayMute),
        cloudMood,
        cirrusGain,
        starGain,
        breezeGain,
        winterFrost
    };
}
