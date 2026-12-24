<script lang="ts">
    import { onDestroy, onMount } from "svelte";

    interface TimeProgressConfig {
        showDay?: boolean;
        showWeek?: boolean;
        showMonth?: boolean;
        showYear?: boolean;
        showLife?: boolean;
        birthYear?: number;
        lifeExpectancy?: number;
    }

    interface ProgressBarRow {
        key: string;
        label: string;
        percent: number;
        detail: string;
    }

    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    let showDay = true;
    let showWeek = true;
    let showMonth = true;
    let showYear = true;
    let showLife = false;
    let birthYear = 1998;
    let lifeExpectancy = 85;

    let now = new Date();
    let timer: ReturnType<typeof setInterval> | null = null;

    let modalOpen = false;
    let dDay = true;
    let dWeek = true;
    let dMonth = true;
    let dYear = true;
    let dLife = false;
    let dBirthYear = 1998;
    let dLifeExpectancy = 85;

    function parseConfig(raw: string): void {
        try {
            const p = JSON.parse(raw || "{}") as TimeProgressConfig;
            if (!p || typeof p !== "object") return;
            if (typeof p.showDay === "boolean") showDay = p.showDay;
            if (typeof p.showWeek === "boolean") showWeek = p.showWeek;
            if (typeof p.showMonth === "boolean") showMonth = p.showMonth;
            if (typeof p.showYear === "boolean") showYear = p.showYear;
            if (typeof p.showLife === "boolean") showLife = p.showLife;
            if (typeof p.birthYear === "number" && p.birthYear > 1900 && p.birthYear < 2100) birthYear = p.birthYear;
            if (typeof p.lifeExpectancy === "number" && p.lifeExpectancy > 20 && p.lifeExpectancy <= 130) {
                lifeExpectancy = p.lifeExpectancy;
            }
        } catch {
            // keep defaults
        }
    }

    function persistConfig(): void {
        setContent?.(JSON.stringify({
            showDay,
            showWeek,
            showMonth,
            showYear,
            showLife,
            ...(showLife ? { birthYear, lifeExpectancy } : {})
        }));
    }

    function clampPct(v: number): number {
        return Math.max(0, Math.min(100, v));
    }

    $: rows = (() => {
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
            list.push({ key: "day", label: "今日", percent: pct, detail: `余 ${remH}h ${remM}m` });
        }

        if (showWeek) {
            const dayIdx = (now.getDay() + 6) % 7; // Mon=0..Sun=6
            const start = new Date(y, m, d - dayIdx).getTime();
            const end = start + 7 * 86400000;
            const pct = clampPct(((now.getTime() - start) / (end - start)) * 100);
            const remD = Math.max(0, Math.ceil((end - now.getTime()) / 86400000));
            list.push({ key: "week", label: "本周", percent: pct, detail: `余 ${remD} 天` });
        }

        if (showMonth) {
            const start = new Date(y, m, 1).getTime();
            const end = new Date(y, m + 1, 1).getTime();
            const pct = clampPct(((now.getTime() - start) / (end - start)) * 100);
            const remD = Math.max(0, Math.ceil((end - now.getTime()) / 86400000));
            list.push({ key: "month", label: `${m + 1} 月`, percent: pct, detail: `余 ${remD} 天` });
        }

        if (showYear) {
            const start = new Date(y, 0, 1).getTime();
            const end = new Date(y + 1, 0, 1).getTime();
            const pct = clampPct(((now.getTime() - start) / (end - start)) * 100);
            const remD = Math.max(0, Math.ceil((end - now.getTime()) / 86400000));
            list.push({ key: "year", label: `${y} 年`, percent: pct, detail: `余 ${remD} 天` });
        }

        if (showLife) {
            const start = new Date(birthYear, 0, 1).getTime();
            const end = new Date(birthYear + lifeExpectancy, 0, 1).getTime();
            const pct = clampPct(((now.getTime() - start) / (end - start)) * 100);
            const age = Math.max(0, y - birthYear);
            list.push({ key: "life", label: "人生", percent: pct, detail: `${age} / ${lifeExpectancy} 岁` });
        }

        return list;
    })();

    function openSettings(): void {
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
        persistConfig();
    }

    function portalToBody(node: HTMLElement) {
        document.body.appendChild(node);
        return { destroy() { node.remove(); } };
    }

    function handleModalKeydown(ev: KeyboardEvent): void {
        ev.stopPropagation();
        if (ev.key === "Escape") {
            ev.preventDefault();
            modalOpen = false;
        }
    }

    export function refresh(): void {
        now = new Date();
    }

    parseConfig(content);

    onMount(() => {
        timer = setInterval(() => { now = new Date(); }, 60000);
    });

    onDestroy(() => {
        if (timer) clearInterval(timer);
    });
</script>

<div class="tp-panel indexos-glass-panel">
    <div class="tp-header">
        <span class="tp-title">⏳ 时光进度</span>
        <button
            type="button"
            class="tp-edit-btn indexos-home-edit-only"
            on:click={openSettings}
            title="配置显示的进度维度"
            aria-label="配置时光进度"
        >
            ✎
        </button>
    </div>

    <div class="tp-list">
        {#each rows as row (row.key)}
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
</div>

{#if modalOpen}
    <div
        use:portalToBody
        class="modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="配置时光进度"
        tabindex="-1"
        on:click|self={() => { modalOpen = false; }}
        on:keydown={handleModalKeydown}
    >
        <div class="modal-card indexos-glass-panel">
            <div class="modal-header">
                <span class="modal-title">时光进度配置</span>
                <button type="button" class="modal-close" on:click={() => { modalOpen = false; }}>×</button>
            </div>

            <div class="check-grid">
                <label class="check-item"><input type="checkbox" bind:checked={dDay} /><span>今日进度</span></label>
                <label class="check-item"><input type="checkbox" bind:checked={dWeek} /><span>本周进度</span></label>
                <label class="check-item"><input type="checkbox" bind:checked={dMonth} /><span>本月进度</span></label>
                <label class="check-item"><input type="checkbox" bind:checked={dYear} /><span>今年进度</span></label>
                <label class="check-item"><input type="checkbox" bind:checked={dLife} /><span>人生进度</span></label>
            </div>

            {#if dLife}
                <div class="num-row">
                    <label class="num-field">
                        <span>出生年份</span>
                        <input type="number" class="glass-input" min="1920" max="2030" bind:value={dBirthYear} />
                    </label>
                    <label class="num-field">
                        <span>预期岁数</span>
                        <input type="number" class="glass-input" min="40" max="120" bind:value={dLifeExpectancy} />
                    </label>
                </div>
            {/if}

            <div class="modal-footer">
                <button type="button" class="pill-btn" on:click={() => { modalOpen = false; }}>取消</button>
                <button type="button" class="pill-btn primary" on:click={saveSettings}>保存</button>
            </div>
        </div>
    </div>
{/if}

<style>
    .tp-panel {
        padding: 13px 16px 15px;
        display: flex;
        flex-direction: column;
        gap: 11px;
        user-select: none;
        font-family: var(--b3-font-family);
    }

    .tp-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
    }

    .tp-title {
        font-size: 13px;
        font-weight: 600;
        color: var(--home-text-hero);
    }

    .tp-edit-btn {
        width: 24px;
        height: 24px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11.5px;
        cursor: pointer;
    }

    .tp-edit-btn:hover {
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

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
        color: var(--indexos-accent-primary);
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
        background: linear-gradient(90deg, rgba(161, 196, 230, 0.9) 0%, var(--indexos-accent-primary) 100%);
        transition: width 0.35s ease;
    }

    .modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 1000;
        background: rgba(11, 20, 38, 0.28);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
    }

    .modal-card {
        width: min(360px, 100%);
        padding: 16px 18px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        background: var(--home-dropdown-bg);
    }

    .modal-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
    }

    .modal-title {
        font-size: 14.5px;
        font-weight: 700;
        color: var(--indexos-text-main);
    }

    .modal-close {
        width: 26px;
        height: 26px;
        border: none;
        border-radius: 999px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 18px;
        cursor: pointer;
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
        color: var(--indexos-text-main);
        cursor: pointer;
    }

    .num-row {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 10px;
    }

    .num-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
        font-size: 11.5px;
        color: var(--home-text-sub);
    }

    .glass-input {
        height: 32px;
        padding: 0 10px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--indexos-text-main);
        font-size: 12.5px;
        outline: none;
        box-sizing: border-box;
        width: 100%;
    }

    .modal-footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
    }

    .pill-btn {
        height: 30px;
        padding: 0 13px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border-strong);
        background: var(--home-glass-soft);
        color: var(--indexos-text-main);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }

    .pill-btn.primary {
        background: var(--indexos-accent-primary);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-btn-primary-text);
    }
</style>
