<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from "svelte";
    import { ht, isZhLocale, type HeroTitleMode, type SubtitleMode } from "./home-ui";
    import {
        getSkyControlState,
        requestSkyWeatherMode,
        setSkyPreviewDate,
        setSkyPreviewHour,
        subscribeSkyControl,
        type SkyControlState
    } from "./water/sky-control";
    import { formatHourClock, getLocalDayHour } from "./water/sky-model";
    import { MIN_TREE_YEAR } from "./water/tree-atlas";
    import { AUTO_WEATHER_META, WEATHER_PRESETS, getWeatherPreset, type WeatherMode } from "./water/weather-model";
    import {
        formatPomodoroClock,
        getPomodoroSnapshot,
        loadPomodoroDailyIfNeeded,
        subscribePomodoro,
        togglePomodoroRun,
        type PomoSnapshot
    } from "./home-pomodoro";

    export let titleMode: HeroTitleMode = "clock";
    export let customTitle = "";
    export let customSubtitle = "";
    export let subtitleMode: SubtitleMode = "greeting";

    const CURATED_QUOTES: string[] = [
        "Inspired by love and guided by knowledge. — Bertrand Russell"
    ];

    const dispatch = createEventDispatcher<{ openSettings: void }>();
    const brandGradUid = `ix-brand-${Math.random().toString(36).slice(2, 8)}`;

    let quoteIndex = Math.floor(Math.random() * CURATED_QUOTES.length);
    let clockStr = "";
    let dateStr = "";
    let greetingStr = "";
    let clockTimer: ReturnType<typeof setInterval> | null = null;

    type SkyPopoverKind = "time" | "date" | "weather" | null;
    let openSkyPopover: SkyPopoverKind = null;
    let skyState: SkyControlState = getSkyControlState();
    let draftHour = getLocalDayHour();
    let isDraggingHour = false;
    let heroIdentityEl: HTMLDivElement | null = null;
    let unsubSkyControl: (() => void) | null = null;
    let unsubPomodoro: (() => void) | null = null;
    let pomoSnap: PomoSnapshot = getPomodoroSnapshot();

    function formatDisplayDate(d: Date): string {
        if (isZhLocale()) {
            const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
            return `${d.getMonth() + 1}月${d.getDate()}日 · ${weekdays[d.getDay()]}`;
        }
        return d.toLocaleDateString("en-US", { month: "short", day: "numeric", weekday: "short" });
    }

    function daysInMonth(year: number, month1Based: number): number {
        return new Date(year, month1Based, 0).getDate();
    }

    type DatePart = "year" | "month" | "day";
    const MONTH_STEP_COOLDOWN_MS = 850;
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    let holdTicks = 0;
    let holdGen = 0;
    let lastMonthStepMs = 0;

    function stopDateHold(): void {
        holdGen++;
        if (holdTimer !== null) {
            clearTimeout(holdTimer);
            holdTimer = null;
        }
        holdTicks = 0;
    }

    function stepPreviewDate(part: DatePart, delta: 1 | -1): boolean {
        if (part === "month") {
            const now = performance.now();
            if (now - lastMonthStepMs < MONTH_STEP_COOLDOWN_MS) return false;
            lastMonthStepMs = now;
        }
        const base = skyState.previewDate ?? new Date();
        const prevY = Math.max(MIN_TREE_YEAR, base.getFullYear());
        const prevM = base.getMonth() + 1;
        const prevD = base.getDate();
        let y = prevY;
        let m = prevM;
        let d = prevD;
        let next: Date;
        if (part === "year") {
            y = Math.max(MIN_TREE_YEAR, Math.min(2099, y + delta));
            next = new Date(y, m - 1, Math.min(d, daysInMonth(y, m)));
        } else if (part === "month") {
            m += delta;
            if (m > 12) {
                if (y < 2099) { m = 1; y += 1; } else { m = 12; }
            } else if (m < 1) {
                if (y > MIN_TREE_YEAR) { m = 12; y -= 1; } else { m = 1; }
            }
            next = new Date(y, m - 1, Math.min(d, daysInMonth(y, m)));
        } else {
            next = new Date(y, m - 1, d + delta);
            if (next.getFullYear() < MIN_TREE_YEAR) {
                next = new Date(MIN_TREE_YEAR, 0, 1);
            } else if (next.getFullYear() > 2099) {
                next = new Date(2099, 11, 31);
            }
        }
        const changed =
            next.getFullYear() !== prevY ||
            next.getMonth() + 1 !== prevM ||
            next.getDate() !== prevD;
        if (!changed) return false;
        setSkyPreviewDate(next);
        return true;
    }

    function startDateHold(part: DatePart, delta: 1 | -1, ev: PointerEvent): void {
        if (ev.button !== 0) return;
        ev.preventDefault();
        stopDateHold();
        const gen = holdGen;
        if (!stepPreviewDate(part, delta)) return;
        const scheduleNext = () => {
            if (gen !== holdGen) return;
            // 月份单点与长按统一限速（~0.9s/月，不加速），防止跨季连跳引起画面闪烁；年/日维持清脆连跳节奏
            const delay = part === "month"
                ? 920
                : part === "year"
                    ? (holdTicks === 0 ? 320 : holdTicks < 6 ? 125 : 72)
                    : (holdTicks === 0 ? 300 : holdTicks < 6 ? 105 : 55);
            holdTimer = setTimeout(() => {
                holdTimer = null;
                if (gen !== holdGen) return;
                holdTicks++;
                if (!stepPreviewDate(part, delta)) {
                    stopDateHold();
                    return;
                }
                scheduleNext();
            }, delay);
        };
        scheduleNext();
    }

    function handleDateBtnClick(part: DatePart, delta: 1 | -1, ev: MouseEvent): void {
        // 鼠标与触控已在 pointerdown 步进并启动长按连跳，此处仅保留键盘 Enter/Space (detail === 0)
        if (ev.detail === 0) {
            stepPreviewDate(part, delta);
        }
    }

    function handleDateColWheel(part: DatePart, ev: WheelEvent): void {
        if (Math.abs(ev.deltaY) < 2) return;
        stepPreviewDate(part, ev.deltaY < 0 ? 1 : -1);
    }

    function formatGreetingForHour(h: number): string {
        if (isZhLocale()) {
            return h < 6 ? "夜深了" : h < 12 ? "早上好" : h < 14 ? "中午好" : h < 19 ? "下午好" : "晚上好";
        }
        return h < 6 ? "Late Night" : h < 12 ? "Good Morning" : h < 18 ? "Good Afternoon" : "Good Evening";
    }

    function formatSliderClock(h: number): string {
        return h >= 24 ? "24:00" : formatHourClock(h);
    }

    export function updateClock(): void {
        const now = new Date();
        clockStr = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
        dateStr = formatDisplayDate(now);
        greetingStr = formatGreetingForHour(now.getHours());
    }

    $: activeQuote = CURATED_QUOTES[quoteIndex % CURATED_QUOTES.length];
    $: activeHour = isDraggingHour ? draftHour : (skyState.previewHour ?? getLocalDayHour());
    $: previewTimeActive = skyState.skySurfaceActive && (isDraggingHour || skyState.previewHour !== null);
    $: displayClockStr = previewTimeActive ? formatSliderClock(activeHour) : clockStr;
    $: displayGreetingStr = previewTimeActive ? formatGreetingForHour(activeHour % 24) : greetingStr;
    $: activeDateObj = skyState.previewDate ?? new Date();
    $: displayDateStr = skyState.skySurfaceActive && skyState.previewDate !== null
        ? formatDisplayDate(skyState.previewDate)
        : dateStr;
    $: resolvedWeatherPreset = getWeatherPreset(skyState.resolvedWeather);
    $: if (openSkyPopover !== "date") stopDateHold();

    function toggleSkyPopover(kind: Exclude<SkyPopoverKind, null>, ev: MouseEvent): void {
        if (!skyState.skySurfaceActive) return;
        ev.stopPropagation();
        if (openSkyPopover === kind) {
            openSkyPopover = null;
            return;
        }
        if (kind === "time") {
            draftHour = skyState.previewHour ?? getLocalDayHour();
            isDraggingHour = false;
        }
        openSkyPopover = kind;
    }

    function handleTimeSliderInput(ev: Event): void {
        const val = parseFloat((ev.currentTarget as HTMLInputElement).value);
        if (!Number.isFinite(val)) return;
        isDraggingHour = true;
        draftHour = Math.max(0, Math.min(24, val));
    }

    function handleTimeSliderCommit(ev: Event): void {
        const val = parseFloat((ev.currentTarget as HTMLInputElement).value);
        isDraggingHour = false;
        if (!Number.isFinite(val)) return;
        const target = Math.max(0, Math.min(24, val));
        draftHour = target;
        setSkyPreviewHour(target);
    }

    function pickWeather(mode: WeatherMode): void {
        requestSkyWeatherMode(mode);
        openSkyPopover = null;
    }

    function resetPreviewHour(): void {
        isDraggingHour = false;
        setSkyPreviewHour(null);
        openSkyPopover = null;
    }

    function handleGlobalPointerDown(ev: PointerEvent): void {
        if (!openSkyPopover) return;
        const target = ev.target as Node | null;
        if (target && heroIdentityEl?.contains(target)) return;
        openSkyPopover = null;
    }

    function handleGlobalKeyDown(ev: KeyboardEvent): void {
        if (openSkyPopover && ev.key === "Escape") {
            ev.stopPropagation();
            openSkyPopover = null;
        }
    }

    function cycleQuote(): void {
        if (CURATED_QUOTES.length <= 1) return;
        quoteIndex = (quoteIndex + 1) % CURATED_QUOTES.length;
    }

    updateClock();

    onMount(() => {
        clockTimer = setInterval(updateClock, 30000);
        unsubSkyControl = subscribeSkyControl((st) => { skyState = st; });
        unsubPomodoro = subscribePomodoro((next) => { pomoSnap = next; });
        void loadPomodoroDailyIfNeeded();
        document.addEventListener("pointerdown", handleGlobalPointerDown, { capture: true });
        document.addEventListener("keydown", handleGlobalKeyDown);
        document.addEventListener("pointerup", stopDateHold, { capture: true });
        document.addEventListener("pointercancel", stopDateHold, { capture: true });
        document.addEventListener("mouseup", stopDateHold, { capture: true });
        window.addEventListener("pointerup", stopDateHold, { capture: true });
        window.addEventListener("pointercancel", stopDateHold, { capture: true });
        window.addEventListener("mouseup", stopDateHold, { capture: true });
        window.addEventListener("blur", stopDateHold);
    });

    onDestroy(() => {
        stopDateHold();
        if (clockTimer) clearInterval(clockTimer);
        unsubSkyControl?.();
        unsubSkyControl = null;
        unsubPomodoro?.();
        unsubPomodoro = null;
        document.removeEventListener("pointerdown", handleGlobalPointerDown, { capture: true });
        document.removeEventListener("keydown", handleGlobalKeyDown);
        document.removeEventListener("pointerup", stopDateHold, { capture: true });
        document.removeEventListener("pointercancel", stopDateHold, { capture: true });
        document.removeEventListener("mouseup", stopDateHold, { capture: true });
        window.removeEventListener("pointerup", stopDateHold, { capture: true });
        window.removeEventListener("pointercancel", stopDateHold, { capture: true });
        window.removeEventListener("mouseup", stopDateHold, { capture: true });
        window.removeEventListener("blur", stopDateHold);
    });
</script>

<div class="hero-identity" bind:this={heroIdentityEl}>
    <div class="hero-title-row">
        {#if titleMode === "brand"}
            <h1 class="hero-brand" aria-label="Index">
                <svg class="hero-brand-svg" viewBox="0 0 260 68" role="img" aria-label="Index">
                    <defs>
                        <linearGradient id={`${brandGradUid}-ink`} x1="0%" y1="0%" x2="0%" y2="100%">
                            <stop offset="0%" stop-color="var(--home-brand-ink-top)" />
                            <stop offset="56%" stop-color="var(--home-brand-ink-mid)" />
                            <stop offset="100%" stop-color="var(--home-brand-ink-bot)" />
                        </linearGradient>
                    </defs>
                    <text x="130" y="52" text-anchor="middle" class="hero-brand-text" fill={`url(#${brandGradUid}-ink)`}>Index</text>
                </svg>
            </h1>
        {:else if titleMode === "custom" && customTitle}
            <h1 class="hero-clock hero-custom-title">{customTitle}</h1>
        {:else if skyState.skySurfaceActive}
            <button
                type="button"
                class="hero-clock hero-sky-trigger hero-clock-btn"
                class:is-active={openSkyPopover === "time"}
                on:click={(ev) => toggleSkyPopover("time", ev)}
            >
                {displayClockStr}
            </button>
        {:else}
            <h1 class="hero-clock">{clockStr}</h1>
        {/if}
        <button
            type="button"
            class="ghost-edit-btn index-home-edit-only"
            on:click={() => dispatch("openSettings")}
            title={ht("配置起始页头", "Hero Settings")}
            aria-label={ht("配置起始页头", "Hero Settings")}
        >
            ✎
        </button>
        <button
            type="button"
            class="hero-pomo-btn"
            class:is-active={pomoSnap.islandVisible}
            class:is-running={pomoSnap.running}
            class:is-break={pomoSnap.mode === "break"}
            on:click|stopPropagation={togglePomodoroRun}
            title={pomoSnap.running
                ? ht(
                    `${pomoSnap.mode === "break" ? "短休息" : "番茄专注"}中 ${formatPomodoroClock(pomoSnap.remainingSeconds)} · 点击暂停`,
                    `${pomoSnap.mode === "break" ? "Break" : "Focus"} ${formatPomodoroClock(pomoSnap.remainingSeconds)} · Click to pause`
                )
                : pomoSnap.islandVisible
                    ? ht(
                        `番茄已暂停 ${formatPomodoroClock(pomoSnap.remainingSeconds)} · 点击继续`,
                        `Paused ${formatPomodoroClock(pomoSnap.remainingSeconds)} · Click to resume`
                    )
                    : ht(
                        `开始 25 分钟番茄专注${pomoSnap.completedToday > 0 ? `（今日已完成 ${pomoSnap.completedToday} 个）` : ""}`,
                        `Start 25m Pomodoro${pomoSnap.completedToday > 0 ? ` (${pomoSnap.completedToday} done today)` : ""}`
                    )}
            aria-label={ht("番茄专注", "Pomodoro")}
        >
            {pomoSnap.islandVisible && pomoSnap.mode === "break" ? "☕" : "🍅"}
        </button>
    </div>

    <div class="hero-sub">
        {#if subtitleMode === "quote"}
            <button
                type="button"
                class="hero-inline-btn quote-pill"
                on:click={cycleQuote}
                title={CURATED_QUOTES.length > 1 ? ht("点击切换下一句", "Click for next quote") : activeQuote}
            >
                {activeQuote}
            </button>
        {:else if subtitleMode === "custom" && customSubtitle}
            <span>{customSubtitle}</span>
        {:else}
            <span>{displayGreetingStr}</span>
            <span class="sub-dot">·</span>
            {#if skyState.skySurfaceActive}
                <span class="hero-sky-anchor">
                    <button
                        type="button"
                        class="hero-inline-btn hero-sky-trigger"
                        class:is-active={openSkyPopover === "date"}
                        on:click={(ev) => toggleSkyPopover("date", ev)}
                    >
                        {displayDateStr}
                    </button>
                    {#if openSkyPopover === "date"}
                        <div class="hero-sky-popover hero-sky-popover--date" role="dialog" aria-label={ht("日期", "Date")}>
                            <div class="date-stepper-col is-year" on:wheel|preventDefault={(ev) => handleDateColWheel("year", ev)}>
                                <button
                                    type="button"
                                    class="date-step-btn"
                                    disabled={activeDateObj.getFullYear() >= 2099}
                                    on:pointerdown={(ev) => startDateHold("year", 1, ev)}
                                    on:pointerup={stopDateHold}
                                    on:pointercancel={stopDateHold}
                                    on:pointerleave={stopDateHold}
                                    on:click={(ev) => handleDateBtnClick("year", 1, ev)}
                                    aria-label={ht("下一年", "Next year")}
                                >
                                    <svg viewBox="0 0 12 12"><path d="M2.5 7.5 6 4l3.5 3.5" /></svg>
                                </button>
                                <span class="date-step-val">{activeDateObj.getFullYear()}<small>{ht("年", "Y")}</small></span>
                                <button
                                    type="button"
                                    class="date-step-btn"
                                    disabled={activeDateObj.getFullYear() <= MIN_TREE_YEAR}
                                    on:pointerdown={(ev) => startDateHold("year", -1, ev)}
                                    on:pointerup={stopDateHold}
                                    on:pointercancel={stopDateHold}
                                    on:pointerleave={stopDateHold}
                                    on:click={(ev) => handleDateBtnClick("year", -1, ev)}
                                    aria-label={ht("上一年", "Previous year")}
                                >
                                    <svg viewBox="0 0 12 12"><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
                                </button>
                            </div>
                            <span class="date-step-sep">/</span>
                            <div class="date-stepper-col" on:wheel|preventDefault={(ev) => handleDateColWheel("month", ev)}>
                                <button
                                    type="button"
                                    class="date-step-btn"
                                    disabled={activeDateObj.getFullYear() >= 2099 && activeDateObj.getMonth() >= 11}
                                    on:pointerdown={(ev) => startDateHold("month", 1, ev)}
                                    on:pointerup={stopDateHold}
                                    on:pointercancel={stopDateHold}
                                    on:pointerleave={stopDateHold}
                                    on:click={(ev) => handleDateBtnClick("month", 1, ev)}
                                    aria-label={ht("下一月", "Next month")}
                                >
                                    <svg viewBox="0 0 12 12"><path d="M2.5 7.5 6 4l3.5 3.5" /></svg>
                                </button>
                                <span class="date-step-val">{String(activeDateObj.getMonth() + 1).padStart(2, "0")}<small>{ht("月", "M")}</small></span>
                                <button
                                    type="button"
                                    class="date-step-btn"
                                    disabled={activeDateObj.getFullYear() <= MIN_TREE_YEAR && activeDateObj.getMonth() === 0}
                                    on:pointerdown={(ev) => startDateHold("month", -1, ev)}
                                    on:pointerup={stopDateHold}
                                    on:pointercancel={stopDateHold}
                                    on:pointerleave={stopDateHold}
                                    on:click={(ev) => handleDateBtnClick("month", -1, ev)}
                                    aria-label={ht("上一月", "Previous month")}
                                >
                                    <svg viewBox="0 0 12 12"><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
                                </button>
                            </div>
                            <span class="date-step-sep">/</span>
                            <div class="date-stepper-col" on:wheel|preventDefault={(ev) => handleDateColWheel("day", ev)}>
                                <button
                                    type="button"
                                    class="date-step-btn"
                                    disabled={activeDateObj.getFullYear() >= 2099 && activeDateObj.getMonth() >= 11 && activeDateObj.getDate() >= 31}
                                    on:pointerdown={(ev) => startDateHold("day", 1, ev)}
                                    on:pointerup={stopDateHold}
                                    on:pointercancel={stopDateHold}
                                    on:pointerleave={stopDateHold}
                                    on:click={(ev) => handleDateBtnClick("day", 1, ev)}
                                    aria-label={ht("下一天", "Next day")}
                                >
                                    <svg viewBox="0 0 12 12"><path d="M2.5 7.5 6 4l3.5 3.5" /></svg>
                                </button>
                                <span class="date-step-val">{String(activeDateObj.getDate()).padStart(2, "0")}<small>{ht("日", "D")}</small></span>
                                <button
                                    type="button"
                                    class="date-step-btn"
                                    disabled={activeDateObj.getFullYear() <= MIN_TREE_YEAR && activeDateObj.getMonth() === 0 && activeDateObj.getDate() <= 1}
                                    on:pointerdown={(ev) => startDateHold("day", -1, ev)}
                                    on:pointerup={stopDateHold}
                                    on:pointercancel={stopDateHold}
                                    on:pointerleave={stopDateHold}
                                    on:click={(ev) => handleDateBtnClick("day", -1, ev)}
                                    aria-label={ht("上一天", "Previous day")}
                                >
                                    <svg viewBox="0 0 12 12"><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
                                </button>
                            </div>
                            <button
                                type="button"
                                class="hero-sky-minimal-reset date-step-reset"
                                disabled={skyState.previewDate === null}
                                on:click={() => { setSkyPreviewDate(null); }}
                            >
                                {ht("今天", "Today")}
                            </button>
                        </div>
                    {/if}
                </span>
            {:else}
                <span>{dateStr}</span>
            {/if}
            {#if titleMode !== "clock" && displayClockStr}
                <span class="sub-dot">·</span>
                {#if skyState.skySurfaceActive}
                    <span class="hero-sky-anchor">
                        <button
                            type="button"
                            class="hero-inline-btn sub-clock hero-sky-trigger"
                            class:is-active={openSkyPopover === "time"}
                            on:click={(ev) => toggleSkyPopover("time", ev)}
                        >
                            {displayClockStr}
                        </button>
                        {#if openSkyPopover === "time"}
                            <div class="hero-sky-popover hero-sky-popover--minimal" role="dialog" aria-label={ht("时间", "Time")}>
                                <span class="hero-sky-time-val">{formatSliderClock(activeHour)}</span>
                                <input
                                    type="range"
                                    class="hero-sky-minimal-range"
                                    min="0"
                                    max="24"
                                    step="0.25"
                                    value={activeHour}
                                    aria-label={ht("时间", "Time")}
                                    on:input={handleTimeSliderInput}
                                    on:change={handleTimeSliderCommit}
                                />
                                <button
                                    type="button"
                                    class="hero-sky-minimal-reset"
                                    disabled={skyState.previewHour === null}
                                    on:click={resetPreviewHour}
                                >
                                    {ht("现在", "Now")}
                                </button>
                            </div>
                        {/if}
                    </span>
                {:else}
                    <span class="sub-clock">{clockStr}</span>
                {/if}
            {/if}
        {/if}

        {#if skyState.skySurfaceActive}
            <span class="sub-dot">·</span>
            <span class="hero-sky-anchor">
                <button
                    type="button"
                    class="hero-inline-btn hero-sky-trigger"
                    class:is-active={openSkyPopover === "weather" || skyState.weatherMode !== "auto"}
                    on:click={(ev) => toggleSkyPopover("weather", ev)}
                    title={ht("切换天气", "Switch weather")}
                >
                    {resolvedWeatherPreset.icon} {subtitleMode === "greeting" && skyState.weatherMode === "auto"
                        ? `${ht("自然", "Auto")}·${resolvedWeatherPreset.name}`
                        : resolvedWeatherPreset.name}
                </button>
                {#if openSkyPopover === "weather"}
                    <div class="hero-sky-popover hero-sky-popover--weather" role="menu" aria-label={ht("选择主页天气", "Select weather")}>
                        <button
                            type="button"
                            class="hero-sky-weather-item"
                            class:is-selected={skyState.weatherMode === "auto"}
                            role="menuitemradio"
                            aria-checked={skyState.weatherMode === "auto"}
                            on:click={() => pickWeather(AUTO_WEATHER_META.id)}
                        >
                            <span class="hero-sky-weather-icon">{AUTO_WEATHER_META.icon}</span>
                            <span class="hero-sky-weather-name">{AUTO_WEATHER_META.name}</span>
                            <span class="hero-sky-weather-check">✓</span>
                        </button>
                        <div class="hero-sky-weather-divider" role="separator"></div>
                        {#each WEATHER_PRESETS as p}
                            <button
                                type="button"
                                class="hero-sky-weather-item"
                                class:is-selected={skyState.weatherMode === p.id}
                                role="menuitemradio"
                                aria-checked={skyState.weatherMode === p.id}
                                on:click={() => pickWeather(p.id)}
                            >
                                <span class="hero-sky-weather-icon">{p.icon}</span>
                                <span class="hero-sky-weather-name">{p.name}</span>
                                <span class="hero-sky-weather-check">✓</span>
                            </button>
                        {/each}
                    </div>
                {/if}
            </span>
        {/if}
    </div>

    {#if skyState.skySurfaceActive && titleMode === "clock" && openSkyPopover === "time"}
        <div class="hero-sky-popover hero-sky-popover--minimal" role="dialog" aria-label={ht("时间", "Time")}>
            <span class="hero-sky-time-val">{formatSliderClock(activeHour)}</span>
            <input
                type="range"
                class="hero-sky-minimal-range"
                min="0"
                max="24"
                step="0.25"
                value={activeHour}
                aria-label={ht("时间", "Time")}
                on:input={handleTimeSliderInput}
                on:change={handleTimeSliderCommit}
            />
            <button
                type="button"
                class="hero-sky-minimal-reset"
                disabled={skyState.previewHour === null}
                on:click={resetPreviewHour}
            >
                {ht("现在", "Now")}
            </button>
        </div>
    {/if}
</div>

<style>
    .hero-identity {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        text-align: center;
    }

    .hero-title-row {
        position: relative;
        display: inline-flex;
        align-items: center;
        gap: 8px;
    }

    .hero-brand {
        margin: 0;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
    }

    .hero-brand-svg {
        width: clamp(208px, 24vw, 256px);
        height: auto;
        overflow: visible;
        filter: var(--home-brand-glow);
    }

    .hero-brand-text {
        font-family: "Didot", "Bodoni 72", "Bodoni MT", "Times New Roman", Georgia, serif;
        font-size: 56px;
        font-weight: 400;
        letter-spacing: 0.08em;
    }

    .hero-clock {
        margin: 0;
        font-size: clamp(40px, 5vw, 54px);
        font-weight: 300;
        letter-spacing: -0.02em;
        line-height: 1.06;
        font-variant-numeric: tabular-nums;
        color: var(--home-text-hero);
        text-shadow: 0 2px 16px rgba(161, 196, 230, 0.30);
    }

    .hero-clock-btn {
        padding: 2px 14px;
        border: 1px solid transparent;
        border-radius: 12px;
        background: transparent;
        font-family: inherit;
        cursor: pointer;
        transition: background 0.16s ease, border-color 0.16s ease, transform 0.16s ease;
    }

    .hero-clock-btn:hover,
    .hero-clock-btn.is-active {
        background: var(--home-glass-soft);
        border-color: var(--home-glass-border);
    }

    .hero-inline-btn {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 2px 7px;
        border: 1px solid transparent;
        border-radius: 999px;
        background: transparent;
        color: inherit;
        font: inherit;
        letter-spacing: inherit;
        text-shadow: inherit;
        cursor: pointer;
        transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
    }

    .hero-inline-btn:hover,
    .hero-inline-btn.is-active {
        background: var(--home-glass-soft);
        border-color: var(--home-glass-border);
        color: var(--home-text-hero);
    }

    .hero-sky-anchor {
        position: relative;
        display: inline-flex;
        align-items: center;
    }

    .hero-sky-popover {
        position: absolute;
        top: calc(100% + 6px);
        left: 50%;
        transform: translateX(-50%);
        transform-origin: top center;
        z-index: 40;
        padding: 10px 12px;
        border-radius: 13px;
        border: 1px solid var(--home-glass-border-strong);
        background: var(--home-dropdown-bg);
        backdrop-filter: blur(22px) saturate(1.7);
        -webkit-backdrop-filter: blur(22px) saturate(1.7);
        box-shadow: var(--home-glass-specular), 0 14px 32px -6px rgba(15, 36, 59, 0.22);
        display: flex;
        flex-direction: column;
        gap: 9px;
        text-align: left;
        text-shadow: none;
        letter-spacing: normal;
        animation: heroSkyPopIn 0.12s cubic-bezier(0.22, 1, 0.36, 1);
    }

    @keyframes heroSkyPopIn {
        from { opacity: 0; transform: translateX(-50%) translateY(-4px) scale(0.97); }
        to { opacity: 1; transform: translateX(-50%) translateY(0) scale(1); }
    }

    @media (prefers-reduced-motion: reduce) {
        .hero-sky-popover { animation: none; }
    }

    .hero-sky-popover--minimal {
        flex-direction: row;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
    }

    .hero-sky-popover--weather {
        width: 124px;
        padding: 5px;
        gap: 2px;
    }

    .hero-sky-popover--date {
        flex-direction: row;
        align-items: center;
        gap: 3px;
        padding: 6px 10px;
    }

    .date-stepper-col {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 2px;
        min-width: 40px;
    }

    .date-stepper-col.is-year {
        min-width: 56px;
    }

    .date-step-btn {
        width: 100%;
        height: 20px;
        padding: 0;
        border: 1px solid transparent;
        border-radius: 6px;
        background: transparent;
        color: var(--home-text-sub);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
    }

    .date-step-btn svg {
        width: 11px;
        height: 11px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
        stroke-linecap: round;
        stroke-linejoin: round;
    }

    .date-step-btn:hover {
        background: var(--home-glass-soft);
        border-color: var(--home-glass-border);
        color: var(--index-accent-primary);
    }

    .date-step-btn:active {
        transform: scale(0.92);
    }

    .date-step-btn:disabled {
        opacity: 0.28;
        cursor: default;
        pointer-events: none;
    }

    .date-step-val {
        font-size: 13.5px;
        font-weight: 600;
        line-height: 1.3;
        color: var(--home-text-hero);
        font-variant-numeric: tabular-nums;
        user-select: none;
        white-space: nowrap;
    }

    .date-step-val small {
        margin-left: 1px;
        font-size: 10px;
        font-weight: 500;
        color: var(--home-text-sub);
    }

    .date-step-sep {
        font-size: 12px;
        color: var(--home-text-sub);
        opacity: 0.4;
        user-select: none;
    }

    .date-step-reset {
        margin-left: 5px;
    }

    .hero-sky-minimal-reset {
        height: 26px;
        padding: 0 9px;
        border-radius: 8px;
        border: 1px solid var(--home-glass-border);
        background: transparent;
        color: var(--home-text-sub);
        font-size: 11.5px;
        cursor: pointer;
        white-space: nowrap;
        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
    }

    .hero-sky-minimal-reset:hover {
        background: var(--home-glass-soft);
        border-color: var(--home-glass-border-strong);
        color: var(--home-text-hero);
    }

    .hero-sky-minimal-reset:disabled {
        opacity: 0.36;
        cursor: default;
        pointer-events: none;
    }

    .hero-sky-time-val {
        font-size: 12px;
        font-weight: 600;
        color: var(--home-text-hero);
        font-variant-numeric: tabular-nums;
        min-width: 38px;
        text-align: center;
    }

    .hero-sky-minimal-range {
        -webkit-appearance: none;
        appearance: none;
        width: 148px;
        height: 4px;
        border-radius: 999px;
        background: var(--home-glass-border-strong);
        outline: none;
        cursor: pointer;
    }

    .hero-sky-minimal-range::-webkit-slider-thumb {
        -webkit-appearance: none;
        appearance: none;
        width: 13px;
        height: 13px;
        border-radius: 999px;
        background: #FFFFFF;
        border: 1.5px solid var(--index-accent-primary);
        box-shadow: 0 1px 4px rgba(15, 36, 59, 0.24);
        cursor: grab;
    }

    .hero-sky-weather-item {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 6px 9px;
        border: 1px solid transparent;
        border-radius: 8px;
        background: transparent;
        color: var(--home-text-hero);
        text-align: left;
        cursor: pointer;
        transition: background 0.12s ease, border-color 0.12s ease;
    }

    .hero-sky-weather-item:hover { background: var(--home-glass-soft); }

    .hero-sky-weather-item.is-selected {
        background: var(--home-chip-active-bg);
        border-color: var(--home-glass-border-strong);
    }

    .hero-sky-weather-icon { font-size: 14px; line-height: 1; flex-shrink: 0; }

    .hero-sky-weather-name {
        flex: 1;
        font-size: 12.5px;
        font-weight: 500;
        line-height: 1.25;
        color: var(--home-text-hero);
        white-space: nowrap;
    }

    .hero-sky-weather-check {
        font-size: 11px;
        font-weight: 700;
        color: var(--index-accent-primary);
        opacity: 0;
        flex-shrink: 0;
    }

    .hero-sky-weather-item.is-selected .hero-sky-weather-check { opacity: 1; }

    .hero-sky-weather-divider {
        height: 1px;
        margin: 3px 6px;
        background: var(--home-glass-divider);
    }

    .hero-custom-title { font-weight: 500; letter-spacing: 0.01em; }

    .ghost-edit-btn {
        position: absolute;
        left: -34px;
        width: 24px;
        height: 24px;
        border: 1px solid var(--home-glass-border);
        border-radius: 6px;
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11px;
        cursor: pointer;
        opacity: 0.46;
        transition: opacity 0.16s ease, background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
    }

    .hero-identity:hover .ghost-edit-btn,
    .ghost-edit-btn:focus-visible { opacity: 0.92; }

    .ghost-edit-btn:hover {
        opacity: 1;
        background: var(--home-glass-strong);
        border-color: var(--index-accent-primary);
        color: var(--index-accent-primary);
    }

    .hero-pomo-btn {
        position: absolute;
        right: -34px;
        width: 26px;
        height: 26px;
        padding: 0;
        border: 1px solid var(--home-glass-border);
        border-radius: 999px;
        background: var(--home-glass-soft);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 12.5px;
        line-height: 1;
        cursor: pointer;
        opacity: 0.42;
        transition: opacity 0.16s ease, background 0.16s ease, border-color 0.16s ease, transform 0.16s ease, box-shadow 0.16s ease;
    }

    .hero-identity:hover .hero-pomo-btn,
    .hero-pomo-btn:focus-visible {
        opacity: 0.92;
    }

    .hero-pomo-btn:hover {
        opacity: 1;
        background: var(--home-glass-strong);
        border-color: rgba(239, 68, 68, 0.45);
        transform: scale(1.06);
    }

    .hero-pomo-btn.is-active {
        opacity: 0.96;
        background: var(--home-glass-strong);
        border-color: rgba(239, 68, 68, 0.55);
        box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.12);
    }

    .hero-pomo-btn.is-active.is-break {
        border-color: rgba(16, 185, 129, 0.55);
        box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.12);
    }

    .hero-sub {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 3px 10px;
        border-radius: 6px;
        font-size: 12.5px;
        font-weight: 500;
        color: var(--home-text-sub);
        text-shadow: var(--home-sub-shadow);
        letter-spacing: 0.03em;
    }

    .sub-clock {
        font-variant-numeric: tabular-nums;
        font-weight: 600;
        color: var(--home-text-hero);
        opacity: 0.84;
    }

    .quote-pill { font-style: italic; }
    .sub-dot { opacity: 0.5; }
</style>
