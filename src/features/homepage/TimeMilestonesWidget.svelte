<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { ht, onModalEscape, openNativeEmojiPicker, portalToBody } from "./home-ui";
    import { decodeDocIcon } from "./home-queries";

    type ActiveTab = "progress" | "milestones";

    export interface CountdownMilestone {
        id: string;
        title: string;
        date: string; // YYYY-MM-DD
        icon?: string;
    }

    interface TimeMilestonesConfig {
        activeTab?: ActiveTab;
        showDay?: boolean;
        showWeek?: boolean;
        showMonth?: boolean;
        showYear?: boolean;
        showLife?: boolean;
        birthYear?: number;
        lifeExpectancy?: number;
        items?: CountdownMilestone[];
    }

    interface ProgressBarRow {
        key: string;
        label: string;
        percent: number;
        detail: string;
    }

    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    let activeTab: ActiveTab = "progress";
    let showDay = true;
    let showWeek = true;
    let showMonth = true;
    let showYear = true;
    let showLife = false;
    let birthYear = 1998;
    let lifeExpectancy = 85;
    let items: CountdownMilestone[] = [];

    let now = new Date();
    let timer: ReturnType<typeof setInterval> | null = null;

    // 进度配置弹窗
    let progressModalOpen = false;
    let dDay = true;
    let dWeek = true;
    let dMonth = true;
    let dYear = true;
    let dLife = false;
    let dBirthYear = 1998;
    let dLifeExpectancy = 85;

    // 里程碑编辑弹窗
    let milestoneModalOpen = false;
    let editingId: string | null = null;
    let formTitle = "";
    let formDate = "";
    let formIcon = "🎯";
    let formError = "";

    function parseConfig(raw: string): void {
        try {
            const p = JSON.parse(raw || "{}") as TimeMilestonesConfig;
            if (!p || typeof p !== "object") return;
            if (p.activeTab === "progress" || p.activeTab === "milestones") activeTab = p.activeTab;
            if (typeof p.showDay === "boolean") showDay = p.showDay;
            if (typeof p.showWeek === "boolean") showWeek = p.showWeek;
            if (typeof p.showMonth === "boolean") showMonth = p.showMonth;
            if (typeof p.showYear === "boolean") showYear = p.showYear;
            if (typeof p.showLife === "boolean") showLife = p.showLife;
            if (typeof p.birthYear === "number" && p.birthYear > 1900 && p.birthYear < 2100) birthYear = p.birthYear;
            if (typeof p.lifeExpectancy === "number" && p.lifeExpectancy > 20 && p.lifeExpectancy <= 130) {
                lifeExpectancy = p.lifeExpectancy;
            }
            if (Array.isArray(p.items)) {
                items = p.items.filter(m => m && m.id && m.title && m.date);
            }
        } catch {
            // keep defaults
        }
    }

    function persistConfig(): void {
        setContent?.(JSON.stringify({
            activeTab,
            showDay,
            showWeek,
            showMonth,
            showYear,
            showLife,
            ...(showLife ? { birthYear, lifeExpectancy } : {}),
            items
        }));
    }

    function switchTab(next: ActiveTab): void {
        if (activeTab === next) return;
        activeTab = next;
        persistConfig();
    }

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

    function getDayDiff(dateStr: string): number {
        const parts = dateStr.split("-").map(Number);
        if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return 0;
        const target = new Date(parts[0], parts[1] - 1, parts[2]);
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        return Math.round((target.getTime() - today.getTime()) / 86400000);
    }

    function getDefaultFutureDate(): string {
        const d = new Date();
        d.setDate(d.getDate() + 14);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }

    $: decoratedItems = items
        .map(m => ({ ...m, diff: getDayDiff(m.date) }))
        .sort((a, b) => {
            const aPast = a.diff < 0 ? 1 : 0;
            const bPast = b.diff < 0 ? 1 : 0;
            if (aPast !== bPast) return aPast - bPast;
            return a.diff - b.diff;
        });

    function openProgressSettings(): void {
        dDay = showDay;
        dWeek = showWeek;
        dMonth = showMonth;
        dYear = showYear;
        dLife = showLife;
        dBirthYear = birthYear;
        dLifeExpectancy = lifeExpectancy;
        progressModalOpen = true;
    }

    function saveProgressSettings(): void {
        showDay = dDay;
        showWeek = dWeek;
        showMonth = dMonth;
        showYear = dYear;
        showLife = dLife;
        birthYear = Math.max(1900, Math.min(2099, Number(dBirthYear) || 1998));
        lifeExpectancy = Math.max(20, Math.min(130, Number(dLifeExpectancy) || 85));
        progressModalOpen = false;
        persistConfig();
    }

    function openAddMilestone(): void {
        editingId = null;
        formTitle = "";
        formDate = getDefaultFutureDate();
        formIcon = "🎯";
        formError = "";
        milestoneModalOpen = true;
    }

    function openEditMilestone(item: CountdownMilestone): void {
        editingId = item.id;
        formTitle = item.title;
        formDate = item.date;
        formIcon = item.icon || "🎯";
        formError = "";
        milestoneModalOpen = true;
    }

    function closeMilestoneModal(): void {
        milestoneModalOpen = false;
        formError = "";
    }

    function saveMilestone(): void {
        const title = formTitle.trim();
        const date = formDate.trim();
        if (!title) {
            formError = "请输入里程碑名称";
            return;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            formError = "请选择有效的目标日期";
            return;
        }
        const entry: CountdownMilestone = {
            id: editingId || `cd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            title,
            date,
            icon: formIcon.trim() || "🎯"
        };
        items = editingId
            ? items.map(m => (m.id === editingId ? entry : m))
            : [...items, entry];
        persistConfig();
        closeMilestoneModal();
    }

    function deleteMilestone(id: string): void {
        items = items.filter(m => m.id !== id);
        persistConfig();
        if (editingId === id) closeMilestoneModal();
    }

    function pickMilestoneIcon(ev: MouseEvent): void {
        openNativeEmojiPicker(ev, (raw) => {
            formIcon = raw ? decodeDocIcon(raw).text : "🎯";
        }, true);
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

<div class="ix-bento indexos-glass-panel">
    <header class="ix-bento-head">
        <div class="tm-tabs">
            <button
                type="button"
                class="tm-tab"
                class:active={activeTab === "progress"}
                on:click={() => switchTab("progress")}
            >
                ⏳ {ht("时光进度", "Progress")}
            </button>
            <button
                type="button"
                class="tm-tab"
                class:active={activeTab === "milestones"}
                on:click={() => switchTab("milestones")}
            >
                📅 {ht("里程碑", "Milestones")}
                {#if items.length > 0}
                    <span class="ix-bento-badge">{items.length}</span>
                {/if}
            </button>
        </div>

        {#if activeTab === "progress"}
            <button
                type="button"
                class="ix-bento-icon-btn indexos-home-edit-only"
                on:click={openProgressSettings}
                title={ht("配置显示的进度维度", "Configure progress bars")}
                aria-label={ht("配置时光进度", "Configure time progress")}
            >
                ✎
            </button>
        {:else}
            <button
                type="button"
                class="tm-add-btn"
                on:click={openAddMilestone}
                title={ht("添加重要日期或里程碑", "Add milestone")}
            >
                {ht("+ 添加节点", "+ Add")}
            </button>
        {/if}
    </header>

    <div class="ix-bento-body">
        {#key activeTab}
            <div class="ix-bento-pane">
                {#if activeTab === "progress"}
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
                {:else if decoratedItems.length === 0}
                    <div class="ix-bento-empty">
                        {ht("暂无里程碑节点，点击右上角「+ 添加节点」", "No milestones yet — click '+ Add' above")}
                    </div>
                {:else}
                    <div class="ix-bento-grid">
                        {#each decoratedItems as item (item.id)}
                            <div
                                class="ix-bento-item cd-card"
                                class:is-today={item.diff === 0}
                                class:is-soon={item.diff > 0 && item.diff <= 7}
                                class:is-past={item.diff < 0}
                            >
                                <span class="ix-bento-glyph cd-icon">{item.icon || "🎯"}</span>
                                <div class="ix-bento-main">
                                    <span class="ix-bento-item-title" title={item.title}>{item.title}</span>
                                    <span class="cd-date">{item.date}</span>
                                </div>
                                <div class="cd-badge">
                                    {#if item.diff === 0}
                                        <span class="cd-num">{ht("今天", "Today")}</span>
                                    {:else if item.diff > 0}
                                        <span class="cd-prefix">{ht("还有", "in")}</span>
                                        <span class="cd-num">{item.diff}</span>
                                        <span class="cd-unit">{ht("天", "d")}</span>
                                    {:else}
                                        <span class="cd-prefix">{ht("已过", "")}</span>
                                        <span class="cd-num">{Math.abs(item.diff)}</span>
                                        <span class="cd-unit">{ht("天", "d ago")}</span>
                                    {/if}
                                </div>
                                <div class="cd-actions">
                                    <button
                                        type="button"
                                        class="cd-mini-btn"
                                        on:click={() => openEditMilestone(item)}
                                        title="编辑"
                                        aria-label={`编辑 ${item.title}`}
                                    >
                                        ✎
                                    </button>
                                    <button
                                        type="button"
                                        class="cd-mini-btn danger"
                                        on:click={() => deleteMilestone(item.id)}
                                        title="删除"
                                        aria-label={`删除 ${item.title}`}
                                    >
                                        ×
                                    </button>
                                </div>
                            </div>
                        {/each}
                    </div>
                {/if}
            </div>
        {/key}
    </div>
</div>

{#if progressModalOpen}
    <div
        use:portalToBody
        class="indexos-home-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="配置时光进度"
        tabindex="-1"
        on:click|self={() => { progressModalOpen = false; }}
        on:keydown={(ev) => onModalEscape(ev, () => { progressModalOpen = false; })}
    >
        <div class="indexos-home-modal-card compact indexos-glass-panel">
            <div class="indexos-home-modal-header">
                <span class="indexos-home-modal-title">时光进度配置</span>
                <button type="button" class="indexos-home-modal-close" on:click={() => { progressModalOpen = false; }}>×</button>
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
                    <label class="indexos-home-field">
                        <span class="indexos-home-label">出生年份</span>
                        <input type="number" class="indexos-glass-input" min="1920" max="2030" bind:value={dBirthYear} />
                    </label>
                    <label class="indexos-home-field">
                        <span class="indexos-home-label">预期岁数</span>
                        <input type="number" class="indexos-glass-input" min="40" max="120" bind:value={dLifeExpectancy} />
                    </label>
                </div>
            {/if}

            <div class="indexos-home-modal-footer end">
                <button type="button" class="indexos-pill-btn" on:click={() => { progressModalOpen = false; }}>取消</button>
                <button type="button" class="indexos-pill-btn primary" on:click={saveProgressSettings}>保存</button>
            </div>
        </div>
    </div>
{/if}

{#if milestoneModalOpen}
    <div
        use:portalToBody
        class="indexos-home-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={editingId ? "编辑里程碑" : "添加里程碑"}
        tabindex="-1"
        on:click|self={closeMilestoneModal}
        on:keydown={(ev) => onModalEscape(ev, closeMilestoneModal)}
    >
        <div class="indexos-home-modal-card compact indexos-glass-panel">
            <div class="indexos-home-modal-header">
                <span class="indexos-home-modal-title">{editingId ? "编辑里程碑" : "添加里程碑"}</span>
                <button type="button" class="indexos-home-modal-close" on:click={closeMilestoneModal} aria-label="关闭">×</button>
            </div>

            <div class="indexos-home-field">
                <label class="indexos-home-label" for="tm-cd-title">名称</label>
                <input
                    id="tm-cd-title"
                    type="text"
                    class="indexos-glass-input"
                    placeholder="如 v2.0 正式发布 / 期末考试"
                    bind:value={formTitle}
                />
            </div>

            <div class="indexos-home-field-row">
                <div class="indexos-home-field grow">
                    <label class="indexos-home-label" for="tm-cd-date">目标日期</label>
                    <input id="tm-cd-date" type="date" class="indexos-glass-input" bind:value={formDate} />
                </div>
                <div class="indexos-home-field">
                    <span class="indexos-home-label">图标</span>
                    <button
                        type="button"
                        class="indexos-icon-pick-btn"
                        on:click={pickMilestoneIcon}
                        title="选择图标"
                        aria-label="选择图标"
                    >
                        {formIcon || "🎯"}
                    </button>
                </div>
            </div>

            {#if formError}
                <div class="indexos-form-error">{formError}</div>
            {/if}

            <div class="indexos-home-modal-footer end">
                <button type="button" class="indexos-pill-btn" on:click={closeMilestoneModal}>取消</button>
                <button type="button" class="indexos-pill-btn primary" on:click={saveMilestone}>保存</button>
            </div>
        </div>
    </div>
{/if}

<style>
    .tm-tabs {
        display: inline-flex;
        align-items: center;
        gap: 4px;
    }

    .tm-tab {
        height: 26px;
        padding: 0 10px;
        border-radius: var(--home-bento-radius-control);
        border: 1px solid transparent;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
    }

    .tm-tab:hover {
        color: var(--home-text-hero);
        background: var(--home-glass-soft);
    }

    .tm-tab.active {
        color: var(--home-text-hero);
        background: var(--home-glass-strong);
        border-color: var(--home-glass-border);
        box-shadow: var(--home-glass-specular);
    }

    .tm-add-btn {
        height: 26px;
        padding: 0 10px;
        border-radius: var(--home-bento-radius-control);
        border: 1px dashed var(--home-glass-border-strong);
        background: var(--home-glass-soft);
        color: var(--indexos-accent-primary);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.15s ease, background 0.15s ease;
    }

    .tm-add-btn:hover {
        border-style: solid;
        border-color: var(--indexos-accent-primary);
        background: var(--home-glass-strong);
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

    .cd-card {
        position: relative;
        gap: 10px;
        padding: 10px 12px;
        cursor: default;
    }

    .cd-card.is-today {
        border-color: var(--indexos-accent-primary);
        box-shadow: var(--home-glass-specular), 0 0 12px var(--indexos-accent-glow);
    }

    .cd-card.is-past {
        opacity: 0.72;
    }

    .cd-icon {
        width: 28px;
        height: 28px;
        font-size: 14px;
    }

    .cd-date {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        color: var(--home-text-sub);
    }

    .cd-badge {
        display: inline-flex;
        align-items: baseline;
        gap: 2px;
        padding: 2px 8px;
        border-radius: 3px;
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
        flex-shrink: 0;
    }

    .cd-card.is-soon .cd-badge {
        background: rgba(217, 119, 6, 0.14);
        color: var(--indexos-status-warning);
    }

    .cd-card.is-past .cd-badge {
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
    }

    .cd-prefix,
    .cd-unit {
        font-size: 10px;
        opacity: 0.85;
    }

    .cd-num {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 14px;
        font-weight: 700;
    }

    .cd-actions {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        margin-left: 2px;
    }

    .cd-mini-btn {
        width: 20px;
        height: 20px;
        border-radius: 3px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
    }

    .cd-mini-btn:hover {
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

    .cd-mini-btn.danger:hover {
        border-color: var(--indexos-status-error);
        color: var(--indexos-status-error);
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
</style>
