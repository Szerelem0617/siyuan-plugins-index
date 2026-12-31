<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import HomeModalShell from "../HomeModalShell.svelte";
    import { ht, openNativeEmojiPicker } from "../home-ui";
    import { formatDateKey as formatYMD } from "../home-utils";
    import { decodeDocIcon } from "../home-queries";
    import { homeWidgetPrefsStore, type TimeMilestoneItem, type TimeProgressPrefs } from "../home-widget-prefs";

    type FilterMode = "all" | "cycle" | "milestone";

    interface ProgressBarRow {
        key: string;
        kind: "cycle" | "milestone";
        icon?: string;
        label: string;
        percent: number;
        detail: string;
        tone: "normal" | "soon" | "today" | "past";
        milestone?: TimeMilestoneItem;
    }

    const PAGE_SIZE = 4;

    const initialPrefs = homeWidgetPrefsStore.getTimeProgress();
    let showDay = initialPrefs.showDay;
    let showWeek = initialPrefs.showWeek;
    let showMonth = initialPrefs.showMonth;
    let showYear = initialPrefs.showYear;
    let showLife = initialPrefs.showLife;
    let birthYear = initialPrefs.birthYear;
    let lifeExpectancy = initialPrefs.lifeExpectancy;
    let milestones: TimeMilestoneItem[] = initialPrefs.milestones;

    function applyPrefs(prefs: TimeProgressPrefs): void {
        showDay = prefs.showDay;
        showWeek = prefs.showWeek;
        showMonth = prefs.showMonth;
        showYear = prefs.showYear;
        showLife = prefs.showLife;
        birthYear = prefs.birthYear;
        lifeExpectancy = prefs.lifeExpectancy;
        milestones = prefs.milestones;
    }

    let filter: FilterMode = "all";
    let page = 0;
    let now = new Date();
    let timer: ReturnType<typeof setInterval> | null = null;

    // 周期配置弹窗态
    let settingsOpen = false;
    let dDay = showDay;
    let dWeek = showWeek;
    let dMonth = showMonth;
    let dYear = showYear;
    let dLife = showLife;
    let dBirthYear = birthYear;
    let dLifeExpectancy = lifeExpectancy;

    // 节点编辑弹窗态
    let milestoneModalOpen = false;
    let editingId: string | null = null;
    let formTitle = "";
    let formIcon = "🎯";
    let formStartDate = "";
    let formTargetDate = "";
    let formError = "";

    function parseYMD(str: string): number {
        const parts = str.split("-").map(Number);
        if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return NaN;
        return new Date(parts[0], parts[1] - 1, parts[2]).getTime();
    }

    function clampPct(v: number): number {
        return Math.max(0, Math.min(100, v));
    }

    function emitChange(): void {
        homeWidgetPrefsStore.setTimeProgress({
            showDay,
            showWeek,
            showMonth,
            showYear,
            showLife,
            birthYear,
            lifeExpectancy,
            milestones
        });
    }

    $: cycleRows = (() => {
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
            list.push({ key: "cycle:day", kind: "cycle", label: ht("今日", "Today"), percent: pct, detail: ht(`余 ${remH}h ${remM}m`, `${remH}h ${remM}m left`), tone: "normal" });
        }
        if (showWeek) {
            const dayIdx = (now.getDay() + 6) % 7;
            const start = new Date(y, m, d - dayIdx).getTime();
            const end = start + 7 * 86400000;
            const pct = clampPct(((now.getTime() - start) / (end - start)) * 100);
            const remD = Math.max(0, Math.ceil((end - now.getTime()) / 86400000));
            list.push({ key: "cycle:week", kind: "cycle", label: ht("本周", "Week"), percent: pct, detail: ht(`余 ${remD} 天`, `${remD}d left`), tone: "normal" });
        }
        if (showMonth) {
            const start = new Date(y, m, 1).getTime();
            const end = new Date(y, m + 1, 1).getTime();
            const pct = clampPct(((now.getTime() - start) / (end - start)) * 100);
            const remD = Math.max(0, Math.ceil((end - now.getTime()) / 86400000));
            list.push({ key: "cycle:month", kind: "cycle", label: ht(`${m + 1} 月`, `Month ${m + 1}`), percent: pct, detail: ht(`余 ${remD} 天`, `${remD}d left`), tone: "normal" });
        }
        if (showYear) {
            const start = new Date(y, 0, 1).getTime();
            const end = new Date(y + 1, 0, 1).getTime();
            const pct = clampPct(((now.getTime() - start) / (end - start)) * 100);
            const remD = Math.max(0, Math.ceil((end - now.getTime()) / 86400000));
            list.push({ key: "cycle:year", kind: "cycle", label: ht(`${y} 年`, String(y)), percent: pct, detail: ht(`余 ${remD} 天`, `${remD}d left`), tone: "normal" });
        }
        if (showLife) {
            const start = new Date(birthYear, 0, 1).getTime();
            const end = new Date(birthYear + lifeExpectancy, 0, 1).getTime();
            const pct = clampPct(((now.getTime() - start) / (end - start)) * 100);
            const age = Math.max(0, y - birthYear);
            list.push({ key: "cycle:life", kind: "cycle", label: ht("人生", "Life"), percent: pct, detail: ht(`${age} / ${lifeExpectancy} 岁`, `${age} / ${lifeExpectancy} yr`), tone: "normal" });
        }
        return list;
    })();

    $: milestoneRows = (() => {
        const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const nowMs = now.getTime();
        return milestones
            .map((ms) => {
                const targetMs = parseYMD(ms.targetDate);
                const startMs = parseYMD(ms.startDate);
                const diffDays = Number.isFinite(targetMs) ? Math.round((targetMs - todayStart) / 86400000) : 0;
                const span = Number.isFinite(targetMs) && Number.isFinite(startMs) ? targetMs - startMs : 0;
                const pct = !Number.isFinite(targetMs)
                    ? 0
                    : span <= 0
                        ? (todayStart >= targetMs ? 100 : 0)
                        : clampPct(((nowMs - startMs) / span) * 100);
                const tone: ProgressBarRow["tone"] =
                    diffDays === 0 ? "today" : diffDays > 0 && diffDays <= 7 ? "soon" : diffDays < 0 ? "past" : "normal";
                const detail =
                    diffDays === 0
                        ? ht("就是今天", "Today")
                        : diffDays > 0
                            ? ht(`余 ${diffDays} 天`, `${diffDays}d left`)
                            : ht(`已过 ${Math.abs(diffDays)} 天`, `${Math.abs(diffDays)}d ago`);
                return {
                    diffDays,
                    row: {
                        key: `ms:${ms.id}`,
                        kind: "milestone" as const,
                        icon: ms.icon || "🎯",
                        label: ms.title,
                        percent: pct,
                        detail,
                        tone,
                        milestone: ms
                    }
                };
            })
            .sort((a, b) => {
                const aPast = a.diffDays < 0 ? 1 : 0;
                const bPast = b.diffDays < 0 ? 1 : 0;
                if (aPast !== bPast) return aPast - bPast;
                return a.diffDays - b.diffDays;
            });
    })();

    // 「全部」视图将进行中的自定义节点置顶，紧跟周期进度，已过节点顺延
    $: activeRows = (() => {
        if (filter === "cycle") return cycleRows;
        if (filter === "milestone") return milestoneRows.map(x => x.row);
        const upcomingMs = milestoneRows.filter(x => x.diffDays >= 0).map(x => x.row);
        const pastMs = milestoneRows.filter(x => x.diffDays < 0).map(x => x.row);
        return [...upcomingMs, ...cycleRows, ...pastMs];
    })();

    $: totalPages = Math.max(1, Math.ceil(activeRows.length / PAGE_SIZE));
    $: if (page >= totalPages) page = totalPages - 1;
    $: visibleRows = activeRows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

    function setFilter(next: FilterMode): void {
        if (filter === next) return;
        filter = next;
        page = 0;
    }

    export function openSettings(): void {
        dDay = showDay;
        dWeek = showWeek;
        dMonth = showMonth;
        dYear = showYear;
        dLife = showLife;
        dBirthYear = birthYear;
        dLifeExpectancy = lifeExpectancy;
        settingsOpen = true;
    }

    function saveSettings(): void {
        showDay = dDay;
        showWeek = dWeek;
        showMonth = dMonth;
        showYear = dYear;
        showLife = dLife;
        if (!showDay && !showWeek && !showMonth && !showYear && !showLife) {
            showDay = true;
        }
        birthYear = Math.max(1920, Math.min(2030, Math.floor(Number(dBirthYear) || 1998)));
        lifeExpectancy = Math.max(40, Math.min(120, Math.floor(Number(dLifeExpectancy) || 85)));
        settingsOpen = false;
        emitChange();
    }

    export function openAddMilestoneModal(): void {
        const today = new Date();
        const future = new Date(today);
        future.setDate(future.getDate() + 14);
        editingId = null;
        formTitle = "";
        formIcon = "🎯";
        formStartDate = formatYMD(today);
        formTargetDate = formatYMD(future);
        formError = "";
        milestoneModalOpen = true;
    }

    function openEditMilestoneModal(ms: TimeMilestoneItem): void {
        editingId = ms.id;
        formTitle = ms.title;
        formIcon = ms.icon || "🎯";
        formStartDate = ms.startDate;
        formTargetDate = ms.targetDate;
        formError = "";
        milestoneModalOpen = true;
    }

    function saveMilestone(): void {
        const title = formTitle.trim();
        const startDate = formStartDate.trim();
        const targetDate = formTargetDate.trim();
        if (!title) {
            formError = ht("请输入节点名称", "Please enter a milestone name");
            return;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
            formError = ht("请选择有效的起止日期", "Please select valid dates");
            return;
        }
        if (parseYMD(targetDate) < parseYMD(startDate)) {
            formError = ht("目标日期不能早于起始日期", "Target date cannot be earlier than start date");
            return;
        }
        const entry: TimeMilestoneItem = {
            id: editingId || `ms-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            title,
            startDate,
            targetDate,
            icon: formIcon.trim() || "🎯"
        };
        milestones = editingId
            ? milestones.map(m => (m.id === editingId ? entry : m))
            : [...milestones, entry];
        milestoneModalOpen = false;
        emitChange();
    }

    function deleteMilestone(id: string): void {
        milestones = milestones.filter(m => m.id !== id);
        if (editingId === id) milestoneModalOpen = false;
        emitChange();
    }

    function pickIcon(ev: MouseEvent): void {
        openNativeEmojiPicker(ev, (raw) => {
            formIcon = raw ? decodeDocIcon(raw).text : "🎯";
        }, true);
    }

    export function refresh(): void {
        now = new Date();
    }

    onMount(() => {
        const unsub = homeWidgetPrefsStore.subscribe(() => {
            applyPrefs(homeWidgetPrefsStore.getTimeProgress());
        });
        void homeWidgetPrefsStore.init().then(() => {
            applyPrefs(homeWidgetPrefsStore.getTimeProgress());
        });
        timer = setInterval(() => {
            now = new Date();
        }, 60_000);
        return unsub;
    });

    onDestroy(() => {
        if (timer) clearInterval(timer);
    });
</script>

<div class="tp-wrap">
    <div class="tp-toolbar">
        <div class="tp-filter" role="tablist">
            <button type="button" role="tab" class="tp-filter-btn" class:active={filter === "all"} aria-selected={filter === "all"} on:click={() => setFilter("all")}>
                {ht("全部", "All")}
            </button>
            <button type="button" role="tab" class="tp-filter-btn" class:active={filter === "cycle"} aria-selected={filter === "cycle"} on:click={() => setFilter("cycle")}>
                {ht("周期", "Cycles")}
            </button>
            <button type="button" role="tab" class="tp-filter-btn" class:active={filter === "milestone"} aria-selected={filter === "milestone"} on:click={() => setFilter("milestone")}>
                {ht("节点", "Nodes")}{#if milestones.length > 0}<span class="tp-count">{milestones.length}</span>{/if}
            </button>
        </div>

        <div class="tp-toolbar-right">
            <button
                type="button"
                class="tp-add-btn"
                on:click={openAddMilestoneModal}
                title={ht("添加带起止进度的里程碑节点", "Add milestone progress bar")}
            >
                {ht("+ 节点", "+ Node")}
            </button>
            <button
                type="button"
                class="tp-cfg-btn"
                on:click={openSettings}
                title={ht("配置显示的周期进度维度", "Configure time cycle bars")}
                aria-label={ht("配置周期进度", "Configure time cycles")}
            >
                ✎
            </button>
            {#if totalPages > 1}
                <div class="tp-pager">
                    <button type="button" class="tp-page-btn" disabled={page === 0} on:click={() => { page -= 1; }} aria-label={ht("上一页", "Previous")}>‹</button>
                    <span class="tp-page-num">{page + 1}/{totalPages}</span>
                    <button type="button" class="tp-page-btn" disabled={page >= totalPages - 1} on:click={() => { page += 1; }} aria-label={ht("下一页", "Next")}>›</button>
                </div>
            {/if}
        </div>
    </div>

    <div class="tp-stage">
        {#if visibleRows.length === 0}
            <div class="tp-empty">
                {ht("暂无里程碑节点，点击上方「+ 节点」创建带起止进度的目标", "No milestones yet — click '+ Node' above")}
            </div>
        {:else}
            <div class="tp-list">
                {#each visibleRows as row (row.key)}
                    <div class="tp-row" class:is-soon={row.tone === "soon"} class:is-today={row.tone === "today"} class:is-past={row.tone === "past"}>
                        <div class="tp-row-meta">
                            <span class="tp-label">
                                {#if row.icon}<span class="tp-icon">{row.icon}</span>{/if}
                                <span class="tp-label-text" title={row.milestone ? `${row.label} (${row.milestone.startDate} → ${row.milestone.targetDate})` : row.label}>
                                    {row.label}
                                </span>
                            </span>
                            <span class="tp-nums">
                                <span class="tp-detail">{row.detail}</span>
                                <span class="tp-pct">{row.percent.toFixed(1)}%</span>
                                {#if row.milestone}
                                    <span class="tp-row-actions">
                                        <button type="button" class="tp-mini-btn" on:click={() => row.milestone && openEditMilestoneModal(row.milestone)} title={ht("编辑", "Edit")}>✎</button>
                                        <button type="button" class="tp-mini-btn danger" on:click={() => row.milestone && deleteMilestone(row.milestone.id)} title={ht("删除", "Delete")}>×</button>
                                    </span>
                                {/if}
                            </span>
                        </div>
                        <div class="tp-track">
                            <div class="tp-fill" style={`width:${row.percent.toFixed(2)}%;`}></div>
                        </div>
                    </div>
                {/each}
            </div>
        {/if}
    </div>
</div>

{#if settingsOpen}
    <HomeModalShell title={ht("周期进度配置", "Time Cycle Settings")} compact on:close={() => { settingsOpen = false; }}>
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
            <button type="button" class="index-pill-btn" on:click={() => { settingsOpen = false; }}>{ht("取消", "Cancel")}</button>
            <button type="button" class="index-pill-btn primary" on:click={saveSettings}>{ht("保存", "Save")}</button>
        </div>
    </HomeModalShell>
{/if}

{#if milestoneModalOpen}
    <HomeModalShell title={editingId ? ht("编辑里程碑节点", "Edit Milestone") : ht("添加里程碑节点", "Add Milestone")} compact on:close={() => { milestoneModalOpen = false; }}>
        <div class="ms-name-row">
            <div class="index-home-field">
                <span class="index-home-label">{ht("图标", "Icon")}</span>
                <button type="button" class="index-icon-pick-btn" on:click={pickIcon} title={ht("选择图标", "Pick icon")}>
                    {formIcon}
                </button>
            </div>
            <div class="index-home-field grow">
                <label class="index-home-label" for="tp-ms-title">{ht("节点名称", "Name")}</label>
                <input
                    id="tp-ms-title"
                    type="text"
                    class="index-glass-input"
                    placeholder={ht("如 v2.0 正式发布 / 期末考试", "e.g. Launch Day / Exam")}
                    bind:value={formTitle}
                />
            </div>
        </div>

        <div class="num-row">
            <label class="index-home-field">
                <span class="index-home-label">{ht("起始日期", "Start Date")}</span>
                <input type="date" class="index-glass-input" bind:value={formStartDate} />
            </label>
            <label class="index-home-field">
                <span class="index-home-label">{ht("目标日期", "Target Date")}</span>
                <input type="date" class="index-glass-input" bind:value={formTargetDate} />
            </label>
        </div>

        {#if formError}
            <div class="index-form-error">{formError}</div>
        {/if}

        <div class="index-home-modal-footer">
            {#if editingId}
                <button type="button" class="index-pill-btn danger" on:click={() => editingId && deleteMilestone(editingId)}>
                    {ht("删除", "Delete")}
                </button>
            {:else}
                <div></div>
            {/if}
            <div class="index-home-actions">
                <button type="button" class="index-pill-btn" on:click={() => { milestoneModalOpen = false; }}>{ht("取消", "Cancel")}</button>
                <button type="button" class="index-pill-btn primary" on:click={saveMilestone}>{ht("保存", "Save")}</button>
            </div>
        </div>
    </HomeModalShell>
{/if}

<style>
    .tp-wrap {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
    }

    .tp-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        height: 28px;
    }

    .tp-filter {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 2px;
        border-radius: 7px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
    }

    .tp-filter-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 22px;
        padding: 0 8px;
        border: none;
        border-radius: 5px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.14s ease, color 0.14s ease;
    }

    .tp-filter-btn.active {
        background: var(--home-glass-strong);
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .tp-count {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        opacity: 0.85;
    }

    .tp-toolbar-right {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
    }

    .tp-add-btn {
        height: 24px;
        padding: 0 8px;
        border-radius: 6px;
        border: 1px dashed var(--deck-border-tint, var(--home-glass-border-strong));
        background: var(--home-glass-soft);
        color: var(--deck-chip-text, var(--index-accent-primary));
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease;
    }

    .tp-add-btn:hover {
        border-style: solid;
        border-color: var(--deck-accent, var(--index-accent-primary));
        background: var(--home-glass-strong);
    }

    .tp-cfg-btn {
        width: 24px;
        height: 24px;
        padding: 0;
        border: 1px solid var(--home-glass-border);
        border-radius: 6px;
        background: var(--home-glass-strong);
        color: var(--home-text-sub);
        font-size: 11px;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
        transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
    }

    .tp-cfg-btn:hover {
        border-color: var(--deck-accent, var(--index-accent-primary));
        background: var(--home-glass-hover);
        color: var(--home-text-hero);
    }

    .tp-pager {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        height: 24px;
        padding: 0 3px;
        border-radius: 7px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
    }

    .tp-page-btn {
        width: 20px;
        height: 18px;
        padding: 0;
        border: none;
        border-radius: 5px;
        background: transparent;
        color: var(--home-text-hero);
        font-size: 13px;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
    }

    .tp-page-btn:hover:not(:disabled) {
        background: var(--home-glass-strong);
        color: var(--deck-chip-text, var(--index-accent-primary));
    }

    .tp-page-btn:disabled {
        opacity: 0.32;
        cursor: default;
    }

    .tp-page-num {
        min-width: 24px;
        text-align: center;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        font-weight: 600;
        color: var(--home-text-sub);
        font-variant-numeric: tabular-nums;
    }

    .tp-stage {
        flex: 1;
        min-height: 113px;
        display: flex;
        flex-direction: column;
    }

    .tp-empty {
        flex: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }

    .tp-list {
        flex: 1;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 6px;
    }

    .tp-row {
        display: flex;
        flex-direction: column;
        gap: 3px;
        height: 24px;
        justify-content: center;
    }

    .tp-row.is-past {
        opacity: 0.62;
    }

    .tp-row-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 11.5px;
        line-height: 1.25;
    }

    .tp-label {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        min-width: 0;
        font-weight: 600;
        color: var(--home-text-hero);
    }

    .tp-icon {
        font-size: 11.5px;
        flex-shrink: 0;
    }

    .tp-label-text {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .tp-nums {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        flex-shrink: 0;
        font-variant-numeric: tabular-nums;
    }

    .tp-detail {
        font-size: 10.5px;
        color: var(--home-text-sub);
    }

    .tp-row.is-soon .tp-detail,
    .tp-row.is-today .tp-detail {
        color: var(--index-status-warning);
        font-weight: 600;
    }

    .tp-pct {
        font-size: 11px;
        font-weight: 700;
        color: var(--deck-chip-text, var(--index-accent-primary));
        min-width: 38px;
        text-align: right;
    }

    .tp-row-actions {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        opacity: 0;
        transition: opacity 0.14s ease;
    }

    .tp-row:hover .tp-row-actions,
    .tp-row:focus-within .tp-row-actions {
        opacity: 1;
    }

    .tp-mini-btn {
        width: 16px;
        height: 16px;
        padding: 0;
        border-radius: 3px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 10px;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
    }

    .tp-mini-btn:hover {
        border-color: var(--deck-accent, var(--index-accent-primary));
        color: var(--deck-chip-text, var(--index-accent-primary));
    }

    .tp-mini-btn.danger:hover {
        border-color: var(--index-status-error);
        color: var(--index-status-error);
    }

    .tp-track {
        width: 100%;
        height: 5px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        overflow: hidden;
    }

    .tp-fill {
        height: 100%;
        border-radius: 999px;
        background: linear-gradient(
            90deg,
            color-mix(in srgb, var(--deck-accent, var(--index-accent-primary)) 45%, transparent) 0%,
            var(--deck-accent, var(--index-accent-primary)) 100%
        );
        transition: width 0.35s ease;
    }

    .tp-row.is-soon .tp-fill,
    .tp-row.is-today .tp-fill {
        background: linear-gradient(90deg, rgba(245, 158, 11, 0.72) 0%, #EA580C 100%);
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

    .ms-name-row {
        display: flex;
        align-items: flex-end;
        gap: 10px;
    }

    .grow {
        flex: 1;
        min-width: 0;
    }
</style>
