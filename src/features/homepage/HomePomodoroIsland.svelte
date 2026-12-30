<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";
    import { ht } from "./home-ui";
    import {
        formatPomodoroClock,
        getPomodoroSnapshot,
        resetPomodoroTimer,
        subscribePomodoro,
        togglePomodoroRun,
        type PomoSnapshot
    } from "./home-pomodoro";

    type DockSlot = "float" | "top" | "doc-bar" | "bottom" | "left" | "right";
    type BarSlot = Exclude<DockSlot, "float">;
    type DisplayMode = "time" | "bar";

    interface SavedDockState {
        slot: DockSlot;
        x?: number;
        y?: number;
    }

    const DOCK_STORAGE_KEY = "index-home-pomo-dock-v2";
    const DISPLAY_STORAGE_KEY = "index-home-pomo-display";
    const BAR_SLOTS: readonly BarSlot[] = ["top", "doc-bar", "bottom", "left", "right"];
    const SNAP_THRESHOLD_PX = 34;

    let snap: PomoSnapshot = getPomodoroSnapshot();
    let pillEl: HTMLDivElement | null = null;

    const initialDock = loadSavedDock();
    let preferredSlot: DockSlot = initialDock.slot;
    let mountedSlot: DockSlot = initialDock.slot;
    let floatX = initialDock.x;
    let floatY = initialDock.y;
    let displayMode: DisplayMode = loadDisplayMode();

    let activePointerId: number | null = null;
    let dragging = false;
    let dragX = 0;
    let dragY = 0;
    let startClientX = 0;
    let startClientY = 0;
    let startRectX = 0;
    let startRectY = 0;
    let suppressNextClick = false;

    let previewSlot: BarSlot | null = null;
    let previewRect: { left: number; top: number; width: number; height: number } | null = null;

    $: progress = snap.totalSeconds > 0
        ? Math.max(0, Math.min(1, 1 - snap.remainingSeconds / snap.totalSeconds))
        : 0;
    $: clockText = formatPomodoroClock(snap.remainingSeconds);
    $: [mmText, ssText] = clockText.split(":");
    $: isBreak = snap.mode === "break";
    $: isPaused = !snap.running;
    $: isFloating = dragging || mountedSlot === "float";
    $: isVertical = !isFloating && (mountedSlot === "left" || mountedSlot === "right");
    $: activePosStyle = dragging
        ? `transform:translate3d(${dragX}px,${dragY}px,0);`
        : mountedSlot === "float"
            ? `transform:translate3d(${floatX}px,${floatY}px,0);`
            : "";

    function defaultFloatPos(): { x: number; y: number } {
        const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
        return { x: Math.max(12, Math.round(vw / 2 - 54)), y: 44 };
    }

    function loadSavedDock(): { slot: DockSlot; x: number; y: number } {
        const def = defaultFloatPos();
        try {
            const raw = localStorage.getItem(DOCK_STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw) as SavedDockState;
                const validSlots: readonly string[] = ["float", ...BAR_SLOTS];
                if (parsed && validSlots.includes(parsed.slot)) {
                    return {
                        slot: parsed.slot,
                        x: typeof parsed.x === "number" && Number.isFinite(parsed.x) ? parsed.x : def.x,
                        y: typeof parsed.y === "number" && Number.isFinite(parsed.y) ? parsed.y : def.y
                    };
                }
            }
        } catch {
            // ignore storage errors
        }
        return { slot: "float", x: def.x, y: def.y };
    }

    function saveDock(slot: DockSlot, x = floatX, y = floatY): void {
        try {
            const payload: SavedDockState = slot === "float" ? { slot, x, y } : { slot };
            localStorage.setItem(DOCK_STORAGE_KEY, JSON.stringify(payload));
        } catch {
            // ignore storage errors
        }
    }

    function loadDisplayMode(): DisplayMode {
        try {
            const raw = localStorage.getItem(DISPLAY_STORAGE_KEY);
            if (raw === "bar" || raw === "time") return raw;
        } catch {
            // ignore storage errors
        }
        return "time";
    }

    function toggleDisplayMode(): void {
        displayMode = displayMode === "time" ? "bar" : "time";
        try {
            localStorage.setItem(DISPLAY_STORAGE_KEY, displayMode);
        } catch {
            // ignore storage errors
        }
    }

    function slotLabel(slot: BarSlot): string {
        if (slot === "top") return ht("顶栏", "Top Bar");
        if (slot === "doc-bar") return ht("页面顶栏", "Page Bar");
        if (slot === "bottom") return ht("底栏", "Status Bar");
        if (slot === "left") return ht("左侧栏", "Left Dock");
        return ht("右侧栏", "Right Dock");
    }

    function isBarVisible(el: HTMLElement | null): el is HTMLElement {
        if (!el || el.classList.contains("fn__none")) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 4 && rect.height > 4;
    }

    function getActivePageTopBar(): HTMLElement | null {
        if (typeof document === "undefined") return null;
        // 1. 若主页浮层可见：解锁态优先面包屑，锁定态挂载到右上角控制胶囊 .index-home-corner-bar
        const homeOverlay = document.querySelector<HTMLElement>(".index-home-overlay:not(.fn__none)");
        if (homeOverlay) {
            const homeBc = homeOverlay.querySelector<HTMLElement>(".protyle:not(.fn__none) > .protyle-breadcrumb");
            if (isBarVisible(homeBc)) return homeBc;
            const cornerBar = homeOverlay.querySelector<HTMLElement>(".protyle:not(.fn__none) > .index-home-corner-bar");
            if (isBarVisible(cornerBar)) return cornerBar;
        }
        // 2. 当前激活窗格的文档面包屑顶栏
        const activeBc = document.querySelector<HTMLElement>(
            '.layout__center .layout__wnd--active .protyle.fn__flex-1:not(.fn__none) > .protyle-breadcrumb'
        );
        if (isBarVisible(activeBc)) return activeBc;
        // 3. 主区任意可见文档面包屑顶栏
        const anyBc = Array.from(
            document.querySelectorAll<HTMLElement>(".layout__center .protyle.fn__flex-1:not(.fn__none) > .protyle-breadcrumb")
        ).find(el => !el.closest(".index-home-overlay") && isBarVisible(el));
        return anyBc || null;
    }

    function getBarElement(slot: BarSlot): HTMLElement | null {
        if (typeof document === "undefined") return null;
        if (slot === "top") return document.getElementById("toolbar");
        if (slot === "doc-bar") return getActivePageTopBar();
        if (slot === "bottom") return document.getElementById("status");
        if (slot === "left") return document.getElementById("dockLeft");
        return document.getElementById("dockRight");
    }

    function clampFloatCoords(x: number, y: number): { x: number; y: number } {
        const w = pillEl?.offsetWidth || 100;
        const h = pillEl?.offsetHeight || 28;
        const maxX = Math.max(8, window.innerWidth - w - 8);
        const maxY = Math.max(8, window.innerHeight - h - 8);
        return {
            x: Math.max(8, Math.min(maxX, Math.round(x))),
            y: Math.max(8, Math.min(maxY, Math.round(y)))
        };
    }

    function mountIntoSlot(slot: DockSlot): void {
        if (!pillEl || dragging) return;

        if (slot === "float") {
            mountedSlot = "float";
            if (pillEl.parentElement !== document.body) {
                document.body.appendChild(pillEl);
            }
            const clamped = clampFloatCoords(floatX, floatY);
            floatX = clamped.x;
            floatY = clamped.y;
            return;
        }

        let targetSlot: BarSlot = slot;
        let bar = getBarElement(targetSlot);
        if (!isBarVisible(bar)) {
            const fallback = BAR_SLOTS.find(s => s !== "doc-bar" && isBarVisible(getBarElement(s)));
            if (!fallback) {
                mountIntoSlot("float");
                return;
            }
            targetSlot = fallback;
            bar = getBarElement(targetSlot);
        }
        mountedSlot = targetSlot;
        if (!bar) return;

        if (targetSlot === "top") {
            const dragSpacer = bar.querySelector<HTMLElement>("#drag");
            if (dragSpacer && dragSpacer.parentElement === bar) {
                if (pillEl.nextElementSibling !== dragSpacer) {
                    bar.insertBefore(pillEl, dragSpacer);
                }
                return;
            }
        } else if (targetSlot === "doc-bar") {
            if (bar.classList.contains("index-home-corner-bar")) {
                if (bar.firstElementChild !== pillEl) {
                    bar.insertBefore(pillEl, bar.firstElementChild);
                }
                return;
            }
            const anchorBtn =
                bar.querySelector<HTMLElement>(':scope > button[data-type="readonly"]') ||
                bar.querySelector<HTMLElement>(':scope > .index-home-breadcrumb-add-btn') ||
                bar.querySelector<HTMLElement>(':scope > button.block__icon');
            if (anchorBtn && anchorBtn.parentElement === bar) {
                if (pillEl.nextElementSibling !== anchorBtn) {
                    bar.insertBefore(pillEl, anchorBtn);
                }
                return;
            }
        } else if (targetSlot === "bottom") {
            const spacer = bar.querySelector<HTMLElement>('[data-statusbar-entry="spacer"], .fn__flex-1');
            if (spacer && spacer.parentElement === bar) {
                if (pillEl.previousElementSibling !== spacer) {
                    bar.insertBefore(pillEl, spacer.nextSibling);
                }
                return;
            }
        } else {
            const spacer = bar.querySelector<HTMLElement>(".dock__item--space");
            if (spacer && spacer.parentElement === bar) {
                if (pillEl.nextElementSibling !== spacer) {
                    bar.insertBefore(pillEl, spacer);
                }
                return;
            }
        }

        if (pillEl.parentElement !== bar) {
            bar.appendChild(pillEl);
        }
    }

    /** 供外部在切换页签/锁态/打开主页时同步「页面顶栏」挂载位置 */
    export function resyncDock(): void {
        if (!snap.islandVisible || dragging || !pillEl) return;
        if (preferredSlot === "doc-bar" || !pillEl.isConnected) {
            mountIntoSlot(preferredSlot);
        }
    }

    function findNearbyBar(clientX: number, clientY: number): { slot: BarSlot; rect: DOMRect } | null {
        let best: { slot: BarSlot; rect: DOMRect } | null = null;
        let bestDist = Infinity;

        for (const slot of BAR_SLOTS) {
            const bar = getBarElement(slot);
            if (!isBarVisible(bar)) continue;
            const rect = bar.getBoundingClientRect();
            const clampedX = Math.max(rect.left, Math.min(rect.right, clientX));
            const clampedY = Math.max(rect.top, Math.min(rect.bottom, clientY));
            const dist = Math.hypot(clientX - clampedX, clientY - clampedY);
            const limit = bar.classList.contains("index-home-corner-bar") ? 46 : SNAP_THRESHOLD_PX;
            if (dist <= limit && dist < bestDist) {
                bestDist = dist;
                best = { slot, rect };
            }
        }
        return best;
    }

    function detachWindowDragListeners(): void {
        window.removeEventListener("pointermove", onWindowPointerMove, true);
        window.removeEventListener("pointerup", onWindowPointerUp, true);
        window.removeEventListener("pointercancel", onWindowPointerUp, true);
    }

    function onPointerDown(ev: PointerEvent): void {
        if (ev.button !== 0 || !pillEl) return;
        const target = ev.target as HTMLElement | null;
        if (target?.closest(".pomo-dock-act")) return;
        ev.preventDefault();
        ev.stopPropagation();
        const rect = pillEl.getBoundingClientRect();
        activePointerId = ev.pointerId;
        dragging = false;
        startClientX = ev.clientX;
        startClientY = ev.clientY;
        startRectX = rect.left;
        startRectY = rect.top;
        dragX = rect.left;
        dragY = rect.top;
        window.addEventListener("pointermove", onWindowPointerMove, true);
        window.addEventListener("pointerup", onWindowPointerUp, true);
        window.addEventListener("pointercancel", onWindowPointerUp, true);
    }

    function onWindowPointerMove(ev: PointerEvent): void {
        if (activePointerId === null || ev.pointerId !== activePointerId || !pillEl) return;
        const dx = ev.clientX - startClientX;
        const dy = ev.clientY - startClientY;
        if (!dragging && Math.hypot(dx, dy) >= 5) {
            dragging = true;
            if (pillEl.parentElement !== document.body) {
                document.body.appendChild(pillEl);
            }
        }
        if (!dragging) return;

        const w = pillEl.offsetWidth || 96;
        const h = pillEl.offsetHeight || 28;
        const maxX = Math.max(4, window.innerWidth - w - 4);
        const maxY = Math.max(4, window.innerHeight - h - 4);
        dragX = Math.max(4, Math.min(maxX, startRectX + dx));
        dragY = Math.max(4, Math.min(maxY, startRectY + dy));

        const hit = findNearbyBar(ev.clientX, ev.clientY);
        if (hit) {
            previewSlot = hit.slot;
            previewRect = {
                left: hit.rect.left,
                top: hit.rect.top,
                width: hit.rect.width,
                height: hit.rect.height
            };
        } else {
            previewSlot = null;
            previewRect = null;
        }
    }

    function onWindowPointerUp(ev: PointerEvent): void {
        if (activePointerId === null || ev.pointerId !== activePointerId) return;
        detachWindowDragListeners();
        const wasDragging = dragging;
        const snapTarget = previewSlot;
        activePointerId = null;
        dragging = false;
        previewSlot = null;
        previewRect = null;

        if (wasDragging) {
            suppressNextClick = true;
            if (snapTarget) {
                preferredSlot = snapTarget;
                saveDock(snapTarget);
                mountIntoSlot(snapTarget);
            } else {
                const clamped = clampFloatCoords(dragX, dragY);
                floatX = clamped.x;
                floatY = clamped.y;
                preferredSlot = "float";
                saveDock("float", floatX, floatY);
                mountIntoSlot("float");
            }
        }
    }

    function onPillClick(ev: MouseEvent): void {
        ev.stopPropagation();
        if (suppressNextClick) {
            suppressNextClick = false;
            return;
        }
        const target = ev.target as HTMLElement | null;
        if (target?.closest(".pomo-dock-act")) return;
        togglePomodoroRun();
    }

    function onWindowResize(): void {
        if (!snap.islandVisible || dragging || mountedSlot !== "float") return;
        const clamped = clampFloatCoords(floatX, floatY);
        floatX = clamped.x;
        floatY = clamped.y;
    }

    let prevVisible = false;
    $: if (snap.islandVisible && !prevVisible) {
        prevVisible = true;
        void tick().then(() => mountIntoSlot(preferredSlot));
    } else if (!snap.islandVisible && prevVisible) {
        prevVisible = false;
        detachWindowDragListeners();
        activePointerId = null;
        dragging = false;
        previewSlot = null;
        previewRect = null;
    }

    onMount(() => {
        const unsub = subscribePomodoro((next) => {
            snap = next;
        });
        window.addEventListener("resize", onWindowResize);
        if (snap.islandVisible) {
            void tick().then(() => mountIntoSlot(preferredSlot));
        }
        return () => {
            unsub();
            window.removeEventListener("resize", onWindowResize);
            detachWindowDragListeners();
            pillEl?.remove();
        };
    });

    onDestroy(() => {
        detachWindowDragListeners();
        pillEl?.remove();
    });
</script>

{#if dragging && previewRect && previewSlot}
    <div
        class="index-pomo-dock-preview"
        class:is-break={isBreak}
        style={`left:${previewRect.left}px;top:${previewRect.top}px;width:${previewRect.width}px;height:${previewRect.height}px;`}
        aria-hidden="true"
    >
        <span class="index-pomo-dock-preview-label">{slotLabel(previewSlot)}</span>
    </div>
{/if}

{#if snap.islandVisible}
    <!-- svelte-ignore a11y-click-events-have-key-events -->
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <div
        bind:this={pillEl}
        class="index-pomo-island"
        class:is-float={isFloating}
        class:is-vertical={isVertical}
        class:is-doc-bar={!isFloating && mountedSlot === "doc-bar"}
        class:is-bar-mode={displayMode === "bar"}
        class:is-break={isBreak}
        class:is-paused={isPaused}
        class:is-dragging={dragging}
        data-dock-slot={mountedSlot}
        style={activePosStyle}
        title={`${isBreak ? ht("短休息", "Break") : ht("专注中", "Focus")} ${clockText} · ${
            snap.running
                ? ht("点击暂停 · 拖拽自由悬浮或靠近边缘栏吸附", "Click to pause · Drag to float or snap near any bar")
                : ht("点击继续 · 拖拽自由悬浮或靠近边缘栏吸附", "Click to resume · Drag to float or snap near any bar")
        }`}
        on:pointerdown={onPointerDown}
        on:click={onPillClick}
    >
        <span class="pomo-dock-dot" aria-hidden="true"></span>
        <span class="pomo-dock-emoji" aria-hidden="true">{isBreak ? "☕" : "🍅"}</span>

        {#if displayMode === "bar"}
            <span class="pomo-inline-track" class:is-vertical={isVertical} aria-label={clockText}>
                <span
                    class="pomo-inline-fill"
                    style={isVertical
                        ? `height:${(progress * 100).toFixed(2)}%;`
                        : `width:${(progress * 100).toFixed(2)}%;`}
                ></span>
            </span>
        {:else if isVertical}
            <span class="pomo-dock-vclock">
                <span>{mmText}</span>
                <span class="pomo-dock-vsec">{ssText}</span>
            </span>
        {:else}
            <span class="pomo-dock-clock">{clockText}</span>
        {/if}

        <span class="pomo-dock-controls">
            <button
                type="button"
                class="pomo-dock-act"
                on:click|stopPropagation={toggleDisplayMode}
                title={displayMode === "time"
                    ? ht("切换为进度条模式", "Switch to progress bar")
                    : ht("切换为倒计时模式", "Switch to countdown clock")}
                aria-label={displayMode === "time"
                    ? ht("切换为进度条模式", "Switch to progress bar")
                    : ht("切换为倒计时模式", "Switch to countdown clock")}
            >
                {#if displayMode === "time"}
                    <!-- 进度条图标 -->
                    <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">
                        <rect x="1" y="4" width="10" height="4" rx="2" />
                        <rect x="2.2" y="5.1" width="5" height="1.8" rx="0.9" fill="currentColor" stroke="none" />
                    </svg>
                {:else}
                    <!-- 倒计时时钟图标 -->
                    <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <circle cx="6" cy="6" r="4.5" />
                        <path d="M6 3.6V6.2L7.7 7.3" />
                    </svg>
                {/if}
            </button>
            <button
                type="button"
                class="pomo-dock-act"
                on:click|stopPropagation={togglePomodoroRun}
                title={snap.running ? ht("暂停", "Pause") : ht("继续", "Resume")}
                aria-label={snap.running ? ht("暂停", "Pause") : ht("继续", "Resume")}
            >
                {#if snap.running}
                    <svg viewBox="0 0 12 12" width="10" height="10" fill="currentColor" aria-hidden="true">
                        <rect x="2" y="1.8" width="2.8" height="8.4" rx="0.8" />
                        <rect x="7.2" y="1.8" width="2.8" height="8.4" rx="0.8" />
                    </svg>
                {:else}
                    <svg viewBox="0 0 12 12" width="10" height="10" fill="currentColor" aria-hidden="true">
                        <path d="M3 1.8L10.2 6L3 10.2Z" />
                    </svg>
                {/if}
            </button>
            <button
                type="button"
                class="pomo-dock-act is-reset"
                on:click|stopPropagation={resetPomodoroTimer}
                title={ht("结束并隐藏", "Reset & hide")}
                aria-label={ht("结束并隐藏", "Reset & hide")}
            >
                <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                    <path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" />
                </svg>
            </button>
        </span>

        {#if displayMode === "time"}
            <span class="pomo-dock-bar" aria-hidden="true">
                <span
                    class="pomo-dock-bar-fill"
                    style={isVertical
                        ? `height:${(progress * 100).toFixed(2)}%;`
                        : `width:${(progress * 100).toFixed(2)}%;`}
                ></span>
            </span>
        {/if}
    </div>
{/if}

<style>
    /* 嵌入态：原生融入 #toolbar / .protyle-breadcrumb / .index-home-corner-bar / #status / #dockLeft / #dockRight */
    .index-pomo-island {
        position: relative;
        z-index: 2;
        box-sizing: border-box;
        align-self: center;
        height: 22px;
        margin: 0 10px 0 8px;
        padding: 0 9px;
        border-radius: 6px;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        flex-shrink: 0;
        white-space: nowrap;
        background: color-mix(in srgb, var(--b3-theme-on-surface, #0f172a) 6%, transparent);
        border: 1px solid color-mix(in srgb, var(--b3-theme-on-surface, #0f172a) 11%, transparent);
        color: var(--b3-theme-on-surface, #0f172a);
        user-select: none;
        touch-action: none;
        cursor: grab;
        overflow: hidden;
        -webkit-app-region: no-drag;
        transition: background 140ms ease, border-color 140ms ease, box-shadow 140ms ease;
    }

    .index-pomo-island.is-doc-bar {
        height: 22px;
        margin: 0 4px 0 3px;
        padding: 0 8px;
    }

    .index-pomo-island:hover {
        background: color-mix(in srgb, var(--b3-theme-on-surface, #0f172a) 10%, transparent);
        border-color: color-mix(in srgb, var(--b3-theme-on-surface, #0f172a) 18%, transparent);
    }

    /* 正常悬浮态（默认）与拖拽态 */
    .index-pomo-island.is-float {
        position: fixed;
        top: 0;
        left: 0;
        z-index: 2050;
        height: 28px;
        margin: 0;
        padding: 0 10px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--b3-theme-surface, #ffffff) 84%, transparent);
        border: 1px solid color-mix(in srgb, var(--b3-border-color, rgba(15, 23, 42, 0.14)) 78%, transparent);
        box-shadow: 0 6px 20px rgba(15, 23, 42, 0.14), 0 1px 2px rgba(15, 23, 42, 0.08);
        backdrop-filter: blur(14px) saturate(1.35);
        -webkit-backdrop-filter: blur(14px) saturate(1.35);
    }

    .index-pomo-island.is-dragging {
        z-index: 2060;
        cursor: grabbing;
        background: color-mix(in srgb, var(--b3-theme-surface, #ffffff) 92%, transparent);
        border-color: rgba(239, 68, 68, 0.52);
        box-shadow: 0 12px 28px rgba(15, 23, 42, 0.22);
    }

    .index-pomo-island.is-break.is-dragging {
        border-color: rgba(16, 185, 129, 0.52);
    }

    /* 左右侧栏垂直形态 */
    .index-pomo-island.is-vertical {
        height: auto;
        width: 28px;
        margin: 4px auto;
        padding: 6px 2px;
        flex-direction: column;
        justify-content: center;
        gap: 4px;
        border-radius: 7px;
    }

    /* 拖拽接近栏位时的高亮预览 */
    .index-pomo-dock-preview {
        position: fixed;
        z-index: 2055;
        pointer-events: none;
        border-radius: 6px;
        display: flex;
        align-items: center;
        justify-content: center;
        background: rgba(239, 68, 68, 0.14);
        box-shadow: inset 0 0 0 2px rgba(239, 68, 68, 0.55);
        transition: all 110ms ease;
    }

    .index-pomo-dock-preview.is-break {
        background: rgba(16, 185, 129, 0.14);
        box-shadow: inset 0 0 0 2px rgba(16, 185, 129, 0.55);
    }

    .index-pomo-dock-preview-label {
        padding: 1px 7px;
        border-radius: 999px;
        background: rgba(239, 68, 68, 0.9);
        color: #ffffff;
        font-size: 10px;
        font-weight: 700;
        letter-spacing: 0.02em;
        white-space: nowrap;
        box-shadow: 0 2px 6px rgba(15, 23, 42, 0.2);
    }

    .index-pomo-dock-preview.is-break .index-pomo-dock-preview-label {
        background: rgba(16, 185, 129, 0.92);
    }

    .pomo-dock-dot {
        width: 5px;
        height: 5px;
        border-radius: 999px;
        background: #ef4444;
        flex-shrink: 0;
        animation: pomo-dock-pulse 1.8s ease-in-out infinite;
    }

    .index-pomo-island.is-break .pomo-dock-dot {
        background: #10b981;
    }

    .index-pomo-island.is-paused .pomo-dock-dot {
        background: #f59e0b;
        animation: none;
        opacity: 0.8;
    }

    @keyframes pomo-dock-pulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.42; transform: scale(0.84); }
    }

    .pomo-dock-emoji {
        font-size: 11px;
        line-height: 1;
    }

    .pomo-dock-clock {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11.5px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        letter-spacing: 0.02em;
        line-height: 1;
    }

    .pomo-dock-vclock {
        display: flex;
        flex-direction: column;
        align-items: center;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        line-height: 1.05;
    }

    .pomo-dock-vsec {
        font-size: 9.5px;
        opacity: 0.72;
    }

    .index-pomo-island.is-paused .pomo-dock-clock,
    .index-pomo-island.is-paused .pomo-dock-vclock {
        opacity: 0.7;
    }

    /* 进度条展示模式 */
    .pomo-inline-track {
        width: 54px;
        height: 6px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--b3-theme-on-surface, #0f172a) 13%, transparent);
        overflow: hidden;
        flex-shrink: 0;
        display: flex;
        align-items: stretch;
    }

    .pomo-inline-track.is-vertical {
        width: 6px;
        height: 40px;
        flex-direction: column;
        justify-content: flex-end;
    }

    .pomo-inline-fill {
        display: block;
        width: 100%;
        height: 100%;
        border-radius: 999px;
        background: #ef4444;
        transition: width 260ms linear, height 260ms linear;
    }

    .index-pomo-island.is-break .pomo-inline-fill {
        background: #10b981;
    }

    .index-pomo-island.is-paused .pomo-inline-fill {
        opacity: 0.65;
    }

    .pomo-dock-controls {
        display: inline-flex;
        align-items: center;
        gap: 1px;
        max-width: 0;
        opacity: 0;
        overflow: hidden;
        transition: max-width 150ms ease, max-height 150ms ease, opacity 130ms ease, margin 140ms ease;
    }

    .index-pomo-island:not(.is-vertical):hover .pomo-dock-controls,
    .index-pomo-island:not(.is-vertical).is-paused .pomo-dock-controls {
        max-width: 64px;
        opacity: 1;
        margin-left: 2px;
    }

    .index-pomo-island.is-vertical .pomo-dock-controls {
        flex-direction: column;
        max-width: none;
        max-height: 0;
    }

    .index-pomo-island.is-vertical:hover .pomo-dock-controls,
    .index-pomo-island.is-vertical.is-paused .pomo-dock-controls {
        max-height: 64px;
        opacity: 1;
        margin-top: 2px;
    }

    .pomo-dock-act {
        width: 18px;
        height: 18px;
        padding: 0;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--b3-theme-on-surface-light, #64748b);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
        transition: background 120ms ease, color 120ms ease;
    }

    .pomo-dock-act:hover {
        background: color-mix(in srgb, var(--b3-theme-on-surface, #0f172a) 12%, transparent);
        color: var(--b3-theme-on-surface, #0f172a);
    }

    .pomo-dock-act.is-reset:hover {
        color: #ef4444;
    }

    /* 倒计时模式下的底部 / 侧边 2px 极细进度线 */
    .pomo-dock-bar {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 2px;
        background: color-mix(in srgb, var(--b3-theme-on-surface, #0f172a) 8%, transparent);
        pointer-events: none;
    }

    .index-pomo-island.is-float .pomo-dock-bar {
        left: 10px;
        right: 10px;
        border-radius: 999px;
    }

    .index-pomo-island.is-vertical .pomo-dock-bar {
        top: 0;
        bottom: 0;
        left: 0;
        right: auto;
        width: 2px;
        height: auto;
    }

    .pomo-dock-bar-fill {
        display: block;
        height: 100%;
        width: 100%;
        background: #ef4444;
        transition: width 260ms linear, height 260ms linear;
    }

    .index-pomo-island.is-break .pomo-dock-bar-fill {
        background: #10b981;
    }

    @media (prefers-reduced-motion: reduce) {
        .index-pomo-island,
        .pomo-dock-dot,
        .pomo-dock-controls,
        .pomo-dock-bar-fill,
        .pomo-inline-fill,
        .index-pomo-dock-preview {
            transition: none;
            animation: none;
        }
    }
</style>
