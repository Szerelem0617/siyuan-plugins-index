<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from "svelte";
    import HomeModalShell from "../HomeModalShell.svelte";
    import { ht } from "../home-ui";
    import type { TimeProgressTabConfig } from "./deck-types";

    interface ProgressBarRow {
        key: string;
        label: string;
        percent: number;
        detail: string;
    }

    export let config: TimeProgressTabConfig = {};

    const dispatch = createEventDispatcher<{ change: TimeProgressTabConfig }>();

    let showDay = typeof config.showDay === "boolean" ? config.showDay : true;
    let showWeek = typeof config.showWeek === "boolean" ? config.showWeek : true;
    let showMonth = typeof config.showMonth === "boolean" ? config.showMonth : true;
    let showYear = typeof config.showYear === "boolean" ? config.showYear : true;
    let showLife = typeof config.showLife === "boolean" ? config.showLife : false;
    let birthYear = typeof config.birthYear === "number" && config.birthYear > 1900 && config.birthYear < 2100 ? config.birthYear : 1998;
    let lifeExpectancy = typeof config.lifeExpectancy === "number" && config.lifeExpectancy > 20 && config.lifeExpectancy <= 130 ? config.lifeExpectancy : 85;

    let now = new Date();
    let timer: ReturnType<typeof setInterval> | null = null;

    let modalOpen = false;
    let dDay = showDay;
    let dWeek = showWeek;
    let dMonth = showMonth;
    let dYear = showYear;
    let dLife = showLife;
    let dBirthYear = birthYear;
    let dLifeExpectancy = lifeExpectancy;

    function clampPct(v: number): number {
        return Math.max(0, Math.min(100, v));
    }

    $: progressRows = (() => {
        const list: ProgressBarRow[] = [];
        const y = now.getFullYear();
        const m = now.getMonth();
        const d = now.getDate();

        if (showDay) {
            const start = new Date(y, m, d).getTime();
            const end = new Date(y, m, d + 1).getTime();
            const pct = clampPct(((now.getTime() - start) / (end - start)) * 100);
            const remH = Math.max(0, Math.floor((end - now.getTime()) / 3600000));
            const remM = Math.max(0, Math.floor(((end - now.getTime()) % 3600000) / 60000));
            list.push({ key: "day", label: ht("今日", "Today"), percent: pct, detail: ht(`余 ${remH}h ${remM}m`, `${remH}h ${remM}m left`) });
        }
        if (showWeek) {
            const dayIdx = (now.getDay() + 6) % 7;
            const start = new Date(y, m, d - dayIdx).getTime();
            const end = start + 7 * 86400000;
            const pct = clampPct(((now.getTime() - start) / (end - start)) * 100);
            const remD = Math.max(0, Math.ceil((end - now.getTime()) / 86400000));
            list.push({ key: "week", label: ht("本周", "Week"), percent: pct, detail: ht(`余 ${remD} 天`, `${remD}d left`) });
        }
        if (showMonth) {
            const start = new Date(y, m, 1).getTime();
            const end = new Date(y, m + 1, 1).getTime();
            const pct = clampPct(((now.getTime() - start) / (end - start)) * 100);
            const remD = Math.max(0, Math.ceil((end - now.getTime()) / 86400000));
            list.push({ key: "month", label: ht(`${m + 1} 月`, `Month ${m + 1}`), percent: pct, detail: ht(`余 ${remD} 天`, `${remD}d left`) });
        }
        if (showYear) {
            const start = new Date(y, 0, 1).getTime();
            const end = new Date(y + 1, 0, 1).getTime();
            const pct = clampPct(((now.getTime() - start) / (end - start)) * 100);
            const remD = Math.max(0, Math.ceil((end - now.getTime()) / 86400000));
            list.push({ key: "year", label: ht(`${y} 年`, String(y)), percent: pct, detail: ht(`余 ${remD} 天`, `${remD}d left`) });
        }
        if (showLife) {
            const start = new Date(birthYear, 0, 1).getTime();
            const end = new Date(birthYear + lifeExpectancy, 0, 1).getTime();
            const pct = clampPct(((now.getTime() - start) / (end - start)) * 100);
            const age = Math.max(0, y - birthYear);
            list.push({ key: "life", label: ht("人生", "Life"), percent: pct, detail: ht(`${age} / ${lifeExpectancy} 岁`, `${age} / ${lifeExpectancy} yr`) });
        }
        return list;
    })();

    export function openSettings(): void {
        dDay = showDay;
        dWeek = showWeek;
        dMonth = showMonth;
        dYear = showYear;
        dLife = showLife;
        dBirthYear = birthYear;
        dLifeExpectancy = lifeExpectancy;
        modalOpen = true;
    }

    function saveSettings(): void {
        showDay = dDay;
        showWeek = dWeek;
        showMonth = dMonth;
        showYear = dYear;
        showLife = dLife;
        birthYear = Math.max(1900, Math.min(2099, Number(dBirthYear) || 1998));
        lifeExpectancy = Math.max(20, Math.min(130, Number(dLifeExpectancy) || 85));
        modalOpen = false;
        dispatch("change", {
            showDay,
            showWeek,
            showMonth,
            showYear,
            showLife,
            ...(showLife ? { birthYear, lifeExpectancy } : {})
        });
    }

    export function refresh(): void {
        now = new Date();
    }

    onMount(() => {
        timer = setInterval(() => { now = new Date(); }, 60000);
    });

    onDestroy(() => {
        if (timer) clearInterval(timer);
    });
</script>

<div class="tp-list">
    {#each progressRows as row (row.key)}
        <div class="tp-row">
            <div class="tp-row-meta">
                <span class="tp-label">{row.label}</span>
                <span class="tp-nums">
                    <span class="tp-detail">{row.detail}</span>
                    <span class="tp-pct">{row.percent.toFixed(1)}%</span>
                </span>
            </div>
            <div class="tp-track">
                <div class="tp-fill" style={`width:${row.percent.toFixed(2)}%;`}></div>
            </div>
        </div>
    {/each}
</div>

{#if modalOpen}
    <HomeModalShell title={ht("时光进度配置", "Time Progress Settings")} compact on:close={() => { modalOpen = false; }}>
        <div class="check-grid">
            <label class="check-item"><input type="checkbox" bind:checked={dDay} /><span>{ht("今日进度", "Today")}</span></label>
            <label class="check-item"><input type="checkbox" bind:checked={dWeek} /><span>{ht("本周进度", "This Week")}</span></label>
            <label class="check-item"><input type="checkbox" bind:checked={dMonth} /><span>{ht("本月进度", "This Month")}</span></label>
            <label class="check-item"><input type="checkbox" bind:checked={dYear} /><span>{ht("今年进度", "This Year")}</span></label>
            <label class="check-item"><input type="checkbox" bind:checked={dLife} /><span>{ht("人生进度", "Life")}</span></label>
        </div>

        {#if dLife}
            <div class="num-row">
                <label class="index-home-field">
                    <span class="index-home-label">{ht("出生年份", "Birth Year")}</span>
                    <input type="number" class="index-glass-input" min="1920" max="2030" bind:value={dBirthYear} />
                </label>
                <label class="index-home-field">
                    <span class="index-home-label">{ht("预期岁数", "Life Expectancy")}</span>
                    <input type="number" class="index-glass-input" min="40" max="120" bind:value={dLifeExpectancy} />
                </label>
            </div>
        {/if}

        <div class="index-home-modal-footer end">
            <button type="button" class="index-pill-btn" on:click={() => { modalOpen = false; }}>{ht("取消", "Cancel")}</button>
            <button type="button" class="index-pill-btn primary" on:click={saveSettings}>{ht("保存", "Save")}</button>
        </div>
    </HomeModalShell>
{/if}

<style>
    .tp-list {
        display: flex;
        flex-direction: column;
        gap: 10px;
    }

    .tp-row {
        display: flex;
        flex-direction: column;
        gap: 5px;
    }

    .tp-row-meta {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        font-size: 12px;
    }

    .tp-label {
        font-weight: 600;
        color: var(--home-text-hero);
    }

    .tp-nums {
        display: inline-flex;
        align-items: baseline;
        gap: 8px;
        font-variant-numeric: tabular-nums;
    }

    .tp-detail {
        font-size: 11px;
        color: var(--home-text-sub);
    }

    .tp-pct {
        font-size: 12px;
        font-weight: 700;
        color: var(--index-accent-primary);
        min-width: 44px;
        text-align: right;
    }

    .tp-track {
        width: 100%;
        height: 6px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
        overflow: hidden;
    }

    .tp-fill {
        height: 100%;
        border-radius: 999px;
        background: linear-gradient(90deg, rgba(161, 196, 230, 0.9) 0%, var(--index-accent-primary) 100%);
        transition: width 0.35s ease;
    }

    .check-grid {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 8px;
    }

    .check-item {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 12.5px;
        color: var(--index-text-main);
        cursor: pointer;
    }

    .num-row {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 10px;
    }
</style>
