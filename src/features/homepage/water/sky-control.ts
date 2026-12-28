/**
 * water/sky-control.ts
 *
 * 主页「天光云影」与 Hero 内联控件的轻量共享状态总线：
 * - 统一协调天气模式（自然 / 6 态手动）、时间（0..24h）与日期（Date）；
 * - 无论主页锁定或解锁，点击 Hero 中的时钟、日期、天气即可静谧原地调节，由水面控制器在 10 秒内平滑过渡。
 */

import type { WeatherKind, WeatherMode } from "./weather-model";

export const WIND_MIN = 0.30;
export const WIND_MAX = 2.00;
export type WaterEffectTestKind = "sakura" | "autumn" | "ice";

export interface SkyControlState {
    weatherMode: WeatherMode;
    resolvedWeather: WeatherKind;
    previewHour: number | null;
    previewDate: Date | null;
    previewDayOfYear: number | null;
    skySurfaceActive: boolean;
}

type StateListener = (state: SkyControlState) => void;
type WeatherSelectHandler = (mode: WeatherMode) => void;
type EffectTestHandler = (kind: WaterEffectTestKind) => void;

const state: SkyControlState = {
    weatherMode: "auto",
    resolvedWeather: "clear",
    previewHour: null,
    previewDate: null,
    previewDayOfYear: null,
    skySurfaceActive: true
};

const listeners = new Set<StateListener>();
const weatherHandlers = new Set<WeatherSelectHandler>();
const effectTestHandlers = new Set<EffectTestHandler>();

function computeDayOfYear(date: Date): number {
    const start = new Date(date.getFullYear(), 0, 1);
    return Math.floor((date.getTime() - start.getTime()) / 86_400_000);
}

function notify(): void {
    const snap: SkyControlState = { ...state };
    for (const fn of listeners) {
        fn(snap);
    }
}

export function getSkyControlState(): SkyControlState {
    return { ...state };
}

export function subscribeSkyControl(listener: StateListener): () => void {
    listeners.add(listener);
    listener({ ...state });
    return () => {
        listeners.delete(listener);
    };
}

export function registerSkyWeatherHandler(handler: WeatherSelectHandler): () => void {
    weatherHandlers.add(handler);
    return () => {
        weatherHandlers.delete(handler);
    };
}

export function registerEffectTestHandler(handler: EffectTestHandler): () => void {
    effectTestHandlers.add(handler);
    return () => {
        effectTestHandlers.delete(handler);
    };
}

export function triggerEffectTest(kind: WaterEffectTestKind): void {
    for (const fn of effectTestHandlers) {
        fn(kind);
    }
}

export function syncSkyWeatherFromSurface(mode: WeatherMode, resolved: WeatherKind): void {
    if (state.weatherMode === mode && state.resolvedWeather === resolved) return;
    state.weatherMode = mode;
    state.resolvedWeather = resolved;
    notify();
}

export function setSkySurfaceActive(active: boolean): void {
    if (state.skySurfaceActive === active) return;
    state.skySurfaceActive = active;
    notify();
}

export function requestSkyWeatherMode(mode: WeatherMode): void {
    if (state.weatherMode === mode) return;
    state.weatherMode = mode;
    if (mode !== "auto") {
        state.resolvedWeather = mode;
    }
    notify();
    for (const fn of weatherHandlers) {
        fn(mode);
    }
}

export function setSkyPreviewHour(hour: number | null): void {
    const normalized = hour === null ? null : Math.max(0, Math.min(24, hour));
    if (state.previewHour === normalized) return;
    state.previewHour = normalized;
    notify();
}

export function setSkyPreviewDate(date: Date | null): void {
    if (date === null) {
        if (state.previewDate === null && state.previewDayOfYear === null) return;
        state.previewDate = null;
        state.previewDayOfYear = null;
        notify();
        return;
    }
    const dayOfYear = ((computeDayOfYear(date) % 365) + 365) % 365;
    state.previewDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    state.previewDayOfYear = dayOfYear;
    notify();
}
