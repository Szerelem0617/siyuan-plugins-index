/**
 * water/sky-bar.ts
 *
 * 主页左下角 24 小时昼夜 + 四季实时预览悬浮胶囊。
 */

import {
    SEASON_PRESETS,
    describeSeason,
    describeSkyPhase,
    formatHourClock,
    getLocalDayHour,
    getLocalDayOfYear
} from "./sky-model";

export const SKY_BAR_CLASS = "indexos-home-sky-bar";

export class SkyPreviewBar {
    public previewHour: number | null = null;
    public previewDayOfYear: number | null = null;

    private readonly root: HTMLDivElement;
    private readonly seasonBtn: HTMLButtonElement;
    private readonly labelEl: HTMLSpanElement;
    private readonly rangeEl: HTMLInputElement;
    private readonly resetBtn: HTMLButtonElement;
    private lastMinuteBucket = -1;

    constructor(host: HTMLElement, onChange: () => void) {
        host.querySelector(`:scope > .${SKY_BAR_CLASS}`)?.remove();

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
            this.syncReadout(true);
            onChange();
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
            this.syncReadout(true);
            onChange();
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
            this.syncReadout(true);
            onChange();
        });

        bar.append(seasonBtn, sep, label, range, resetBtn);
        host.appendChild(bar);

        this.root = bar;
        this.seasonBtn = seasonBtn;
        this.labelEl = label;
        this.rangeEl = range;
        this.resetBtn = resetBtn;
        this.syncReadout(true);
    }

    public setVisible(visible: boolean): void {
        this.root.style.display = visible ? "" : "none";
    }

    public isLiveMode(): boolean {
        return this.previewHour === null && this.previewDayOfYear === null;
    }

    public syncReadout(force = false): void {
        const h = this.previewHour ?? getLocalDayHour();
        const d = this.previewDayOfYear ?? getLocalDayOfYear();
        const minuteBucket = Math.floor(h * 60);
        if (!force && minuteBucket === this.lastMinuteBucket) return;
        this.lastMinuteBucket = minuteBucket;

        const season = describeSeason(d);
        this.seasonBtn.textContent = `${season.icon} ${season.name}`;
        this.seasonBtn.classList.toggle("is-override", this.previewDayOfYear !== null);

        const phase = describeSkyPhase(h);
        this.labelEl.textContent = `${phase.icon} ${formatHourClock(h)} ${phase.name}`;
        if (this.previewHour === null) {
            this.rangeEl.value = h.toFixed(2);
        }
        const isOverridden = !this.isLiveMode();
        this.resetBtn.classList.toggle("is-override", isOverridden);
        this.resetBtn.disabled = !isOverridden;
    }

    public destroy(): void {
        this.root.remove();
    }
}
