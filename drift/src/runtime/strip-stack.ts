// One (activity, virtualDesktop) pair's full vertical stack of strips: an ordered set of
// independent Strips (each one strip, unchanged), paged between via a Drift-native vertical
// camera. Strips are created lazily in either direction (positive or negative index) and pruned
// once empty and inactive, including strip 0 (docs: 2026-09-01-row-navigation-design,
// 2026-09-02-symmetric-row-stack-design).
//
// Owns the one SharedTicker for every strip it creates — see the "Important Implementation
// Note" in docs/agents/plans/2026-09-01-row-navigation.md for why this can't be left to
// each strip's own Strip constructor. Also drives its own vertical Animator off that same
// ticker, to move the transition camera during strip paging.

import type { Rect, EdgeDirection } from '../core/coordinates';
import { edgeDirection, rectsEqualRounded } from '../core/coordinates';
import { FloatingRows, placedRect } from '../core/floating-rows';
import { createMemoryWindowMarks } from '../core/window-marks';
import type { WindowMarks } from '../core/window-marks';
import type { ColumnAlign } from '../core/window-rules';
import type { Settings } from '../config/settings';
import { debug } from '../debug';
import type { StackSnapshot } from '../debug/snapshot';
import type { WindowAdapter } from '../kwin/window-adapter';
import type { WorkspaceAdapter } from '../kwin/workspace-adapter';
import { combineStripStackSnapshot, type StripStackMinimapSnapshot } from '../ui/minimap';
import { Animator, type Timer } from '../viewport/animator';
import { DwellTimer } from '../utils/dwell-timer';
import { ANIMATION_TICK_MS, SharedTicker } from '../viewport/shared-ticker';
import { NOOP_PULL_INDICATOR, type PullIndicatorOverlay } from '../kwin/pull-indicator-overlay';
import type { AdoptionBuildRow, AdoptionRenderCount } from './adoption-build';
import { Strip, type StripDragHooks } from './strip';
import type { SnapshotLogger } from './state-snapshot';
import { TransientLinks } from './transient-links';

export type StripFactory = (
    area: Rect,
    settings: Settings,
    timer: Timer,
    workspaceAdapter: WorkspaceAdapter,
    transientLinks: TransientLinks,
    pullIndicator: PullIndicatorOverlay,
) => Strip;

export class StripStack {
    private readonly strips = new Map<number, Strip>();
    private readonly stripByWindow = new Map<string, number>();
    private readonly floatingRows = new FloatingRows();
    private readonly floatingWindows = new Map<string, WindowAdapter>();
    private readonly ticker: SharedTicker;
    private readonly verticalAnimator: Animator;
    private activeStripIndex = 0;
    private transitionStrips: [number, number] = [0, 0];
    private transitionExcludeWindowId: string | undefined;
    private cameraY = 0;
    private edgeDwell: DwellTimer<EdgeDirection> | null = null;
    private draggedWindowId: string | null = null;

    constructor(
        private area: Rect,
        private readonly settings: Settings,
        timer: Timer,
        private readonly workspaceAdapter: WorkspaceAdapter,
        private readonly createStrip: StripFactory = (
            area,
            settings,
            timer,
            workspaceAdapter,
            transientLinks,
            pullIndicator,
        ) => new Strip(area, settings, timer, workspaceAdapter, transientLinks, pullIndicator),
        private readonly transientLinks: TransientLinks = new TransientLinks(),
        private readonly onActiveIndexChanged: (index: number, direction: EdgeDirection) => void = () => {},
        private readonly pullIndicator: PullIndicatorOverlay = NOOP_PULL_INDICATOR,
        private readonly onSnapshot: SnapshotLogger = () => {},
        private readonly marks: WindowMarks = createMemoryWindowMarks(),
    ) {
        this.ticker = new SharedTicker(timer, ANIMATION_TICK_MS);
        this.verticalAnimator = new Animator(
            this.ticker.subscribe(),
            () => Date.now(),
            ANIMATION_TICK_MS,
            (cameraY) => this.applyVerticalOffset(cameraY),
        );
        this.strip(0);
    }

    addWindow(win: WindowAdapter): void {
        win.setSkipTaskbar(false);
        this.marks.remove(win.id, 'skipTaskbar');
        this.activeStrip().addWindow(win, false, this.stripDragHooks());
        this.stripByWindow.set(win.id, this.activeStripIndex);
    }

    /** Assigns a free-floating window to the active row, resting where it is now (docs:
     * 2026-12-16-free-floating-rows-design). */
    addFloating(win: WindowAdapter): void {
        win.setSkipTaskbar(false);
        this.marks.remove(win.id, 'skipTaskbar');
        this.floatingWindows.set(win.id, win);
        this.floatingRows.assign(win.id, this.activeStripIndex, win.frameGeometry());
    }

    /** Whether `windowId` is tiled in this stack (not free-floating). */
    isTiled(windowId: string): boolean {
        return this.stripByWindow.has(windowId);
    }

    /** Builds adopted rows in one pass: no focus, reveal, row-switch OSD, snapshot or animation. Marks
     * follow the rows as after a switch (one batch). Each row renders once at its resting offset.
     * Returns the write counts, or null when the stack already holds windows (then nothing is built). */
    adopt(rows: readonly AdoptionBuildRow[], activeRow: number): AdoptionRenderCount | null {
        if (this.stripByWindow.size > 0 || this.floatingRows.size() > 0) {
            debug('adoption: stack not empty, skipped');
            return null;
        }
        const hooks = this.stripDragHooks();
        for (const row of rows) {
            this.strip(row.index).adoptColumns(row, hooks);
            for (const column of row.columns) {
                for (const tile of column.tiles) {
                    this.stripByWindow.set(tile.win.id, row.index);
                }
            }
            for (const entry of row.floating) {
                this.floatingWindows.set(entry.win.id, entry.win);
                this.floatingRows.assign(entry.win.id, row.index, entry.resting);
            }
        }
        this.strip(activeRow);
        this.verticalAnimator.stop();
        this.activeStripIndex = activeRow;
        this.cameraY = activeRow * this.area.height;
        if (!rows.some((row) => row.index === 0)) {
            this.pruneIfEmpty(0);
        }
        this.marks.batch(() => {
            for (const index of this.strips.keys()) {
                if (index === activeRow) {
                    this.showRow(index);
                } else {
                    this.hideRow(index);
                }
            }
        });
        const count: AdoptionRenderCount = { written: 0, inPlace: 0 };
        for (const [index, strip] of this.strips) {
            const offset = this.restingOffset(this.cameraY, index);
            const rowCount = strip.renderAdopted(offset);
            count.written += rowCount.written;
            count.inPlace += rowCount.inPlace;
            const floatingCount = this.renderFloating(index, offset);
            count.written += floatingCount.written;
            count.inPlace += floatingCount.inPlace;
        }
        return count;
    }

    setFocusedColumnWidth(width: number): void {
        this.activeStrip().setFocusedColumnWidth(width);
    }

    alignFocusedColumn(align: ColumnAlign): void {
        this.activeStrip().alignFocusedColumn(align);
    }

    /** `refocusRow` is set when `win` was the active window when it closed: the row it was in
     * then keeps focus on its own focused window, or on none if it has no window left to focus —
     * closing a window never changes the row (backlog B-18). */
    removeWindow(win: WindowAdapter, refocusRow = false): void {
        const floatingIndex = this.floatingRows.stripOf(win.id);
        if (floatingIndex !== null) {
            this.floatingRows.remove(win.id);
            this.floatingWindows.delete(win.id);
            this.pruneIfEmpty(floatingIndex);
            this.refocusRowAfterClose(floatingIndex, refocusRow);
            return;
        }
        const stripIndex = this.stripByWindow.get(win.id);
        if (stripIndex === undefined) {
            return;
        }
        // A closed/crashed window tears down its signals (SignalManager.destroy(), via
        // Strip.removeWindow) without ever firing interactiveMoveResizeFinished, so
        // onDragFinished never runs for it. Without this, a still-armed edge watch for the
        // now-gone window would keep ticking and re-fire onEdgeDwellFired forever, relocating
        // whatever window happens to be focused in the strip instead (docs:
        // 2026-09-02-cross-row-drag-design).
        if (win.id === this.draggedWindowId) {
            this.endEdgeWatch();
        }
        this.requireStrip(stripIndex).removeWindow(win);
        this.stripByWindow.delete(win.id);
        this.pruneIfEmpty(stripIndex);
        this.refocusRowAfterClose(stripIndex, refocusRow);
    }

    private refocusRowAfterClose(stripIndex: number, refocusRow: boolean): void {
        if (refocusRow && stripIndex === this.activeStripIndex && !this.activeStrip().activateFocused()) {
            this.workspaceAdapter.clearActiveWindow();
        }
    }

    /** Teardown when Drift stops or this stack is pruned: disposes every strip and stops the stack's own
     * vertical animation and edge dwell ticks. Moves no window. */
    dispose(): void {
        this.endEdgeWatch();
        for (const strip of this.strips.values()) {
            strip.dispose();
        }
        this.ticker.stopAll();
    }

    /** The row (strip index) `windowId` lives in, or null if this stack doesn't own it. */
    stripIndexOf(windowId: string): number | null {
        return this.stripByWindow.get(windowId) ?? this.floatingRows.stripOf(windowId);
    }

    render(): void {
        this.activeStrip().render();
    }

    /** Fans a changed work area out to every strip this stack already owns, and remembers it
     * for any strip created lazily afterward (see `Strip.updateArea`). */
    updateArea(area: Rect): void {
        this.area = area;
        for (const strip of this.strips.values()) {
            strip.updateArea(area);
        }
    }

    /** Activates `win` wherever it is, paging to its strip first if it isn't the active one —
     * extends Strip's existing "every focus change triggers a reveal" model up one level, so
     * an off-screen window activated externally (taskbar, Alt-Tab, a notification) doesn't
     * silently take KWin focus while parked off-screen (docs: 2026-09-01-row-navigation-design). */
    activateWindow(win: WindowAdapter): void {
        const floatingIndex = this.floatingRows.stripOf(win.id);
        if (floatingIndex !== null) {
            this.switchToStrip(floatingIndex); // KWin already activated it
            return;
        }
        const stripIndex = this.stripByWindow.get(win.id);
        if (stripIndex === undefined) {
            return;
        }
        this.switchToStrip(stripIndex);
        this.requireStrip(stripIndex).activateWindow(win);
    }

    focusLeft(): void {
        this.activeStrip().focusLeft();
    }

    focusRight(): void {
        this.activeStrip().focusRight();
    }

    focusUp(): boolean {
        return this.activeStrip().focusUp();
    }

    focusDown(): boolean {
        return this.activeStrip().focusDown();
    }

    /** Moves tile focus up within the active strip's stack if it can; otherwise pages to
     * the strip above (docs: unifying in-column and strip navigation onto one key). */
    navigateUp(): void {
        if (!this.focusUp()) {
            this.stripUp();
        }
    }

    /** Moves tile focus down within the active strip's stack if it can; otherwise pages
     * to the strip below. */
    navigateDown(): void {
        if (!this.focusDown()) {
            this.stripDown();
        }
    }

    moveWindowLeft(): void {
        this.activeStrip().moveWindowLeft();
    }

    moveWindowRight(): void {
        this.activeStrip().moveWindowRight();
    }

    absorbRight(): void {
        this.activeStrip().absorbRight();
    }

    expel(): void {
        this.activeStrip().expel();
    }

    cycleAlignLeft(): void {
        this.activeStrip().cycleAlignLeft();
    }

    cycleAlignRight(): void {
        this.activeStrip().cycleAlignRight();
    }

    shiftViewportLeft(): void {
        this.activeStrip().shiftViewportLeft();
    }

    shiftViewportRight(): void {
        this.activeStrip().shiftViewportRight();
    }

    focusFirst(): void {
        this.activeStrip().focusFirst();
    }

    focusLast(): void {
        this.activeStrip().focusLast();
    }

    moveWindowToStart(): void {
        this.activeStrip().moveWindowToStart();
    }

    moveWindowToEnd(): void {
        this.activeStrip().moveWindowToEnd();
    }

    shiftViewportToStart(): void {
        this.activeStrip().shiftViewportToStart();
    }

    shiftViewportToEnd(): void {
        this.activeStrip().shiftViewportToEnd();
    }

    increaseColumnWidth(): void {
        this.activeStrip().increaseColumnWidth();
    }

    decreaseColumnWidth(): void {
        this.activeStrip().decreaseColumnWidth();
    }

    increaseWindowHeight(): boolean {
        return this.activeStrip().increaseWindowHeight();
    }

    decreaseWindowHeight(): boolean {
        return this.activeStrip().decreaseWindowHeight();
    }

    stripUp(): void {
        this.switchToStrip(this.activeStripIndex - 1);
        this.activeStrip().activateFocused();
    }

    stripDown(): void {
        this.switchToStrip(this.activeStripIndex + 1);
        this.activeStrip().activateFocused();
    }

    moveWindowToStripAbove(): void {
        if (this.moveActiveFloatingToStrip(this.activeStripIndex - 1)) {
            return;
        }
        if (this.activeStrip().moveTileUp()) {
            return;
        }
        this.moveFocusedTileToStrip(this.activeStripIndex - 1);
    }

    moveWindowToStripBelow(): void {
        if (this.moveActiveFloatingToStrip(this.activeStripIndex + 1)) {
            return;
        }
        if (this.activeStrip().moveTileDown()) {
            return;
        }
        this.moveFocusedTileToStrip(this.activeStripIndex + 1);
    }

    /** Moves the whole focused column — every tile in its stack, kept together — to the
     * strip above and follows it there, regardless of where within the stack focus
     * currently sits (unlike `moveWindowToStripAbove`, which tries an in-stack tile move
     * first). For a single-tile column this is identical to `moveWindowToStripAbove`. An active
     * free-floating window of the active row moves instead. */
    moveColumnToStripAbove(): void {
        if (!this.moveActiveFloatingToStrip(this.activeStripIndex - 1)) {
            this.moveFocusedWindowToStrip(this.activeStripIndex - 1);
        }
    }

    /** Moves the whole focused column to the strip below — see `moveColumnToStripAbove`. An active free-floating
     * window of the active row moves instead. */
    moveColumnToStripBelow(): void {
        if (!this.moveActiveFloatingToStrip(this.activeStripIndex + 1)) {
            this.moveFocusedWindowToStrip(this.activeStripIndex + 1);
        }
    }

    minimapSnapshot(): StripStackMinimapSnapshot {
        const strips = Array.from(this.strips.entries())
            .map(([stripIndex, strip]) => ({ stripIndex, snapshot: strip.minimapSnapshot() }))
            .sort((a, b) => a.stripIndex - b.stripIndex);
        return combineStripStackSnapshot(strips, this.activeStripIndex, this.area.height);
    }

    /** Read-only REQ-7 snapshot of every row of this stack for the diagnostic log. */
    snapshotStack(activity: string, desktop: string): StackSnapshot {
        const rows = Array.from(this.strips.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([index, strip]) => strip.snapshotRow(index, index === this.activeStripIndex));
        return { activity, desktop, activeRow: this.activeStripIndex, rows };
    }

    /** The currently active strip's permanent index — what `strip-identity.ts`'s
     * `stripLabel`/`stripHue` derive a strip's label/color from (docs:
     * 2026-09-14-strip-navigation-hints-design). */
    activeIndex(): number {
        return this.activeStripIndex;
    }

    private activeStrip(): Strip {
        return this.strip(this.activeStripIndex);
    }

    /** Strip 0 is created eagerly as the stack's starting position; every strip, in either
     * direction, is created lazily on first access after that. */
    private strip(index: number): Strip {
        let strip = this.strips.get(index);
        if (strip === undefined) {
            strip = this.createStrip(
                this.area,
                this.settings,
                this.ticker.subscribe(),
                this.workspaceAdapter,
                this.transientLinks,
                this.pullIndicator,
            );
            this.strips.set(index, strip);
        }
        return strip;
    }

    private switchToStrip(newIndex: number, excludeWindowId?: string): void {
        if (newIndex === this.activeStripIndex) {
            return;
        }
        this.onSnapshot('row-switch-before');
        this.applyStripSwitch(newIndex, excludeWindowId);
        this.onSnapshot('row-switch-after');
    }

    /** Performs the switch to `newIndex`, which must differ from the active index. */
    private applyStripSwitch(newIndex: number, excludeWindowId?: string): void {
        const oldIndex = this.activeStripIndex;
        if (!this.verticalAnimator.isAnimating()) {
            this.captureResting(oldIndex);
        }
        this.strip(newIndex); // ensure the target strip exists before anything below touches it
        this.activeStripIndex = newIndex;
        this.onActiveIndexChanged(newIndex, newIndex > oldIndex ? 'below' : 'above');
        const fromCameraY = this.verticalAnimator.isAnimating() ? this.cameraY : oldIndex * this.area.height;
        // Prime the incoming strip's remembered offset to its pre-transition resting position
        // immediately, synchronously — before any other code (e.g. addWindow, called right
        // after this returns in moveFocusedWindowToStrip) can render into it at the wrong (0)
        // offset. The animator's own ticks take over from here once it starts below.
        this.strips.get(newIndex)?.render(excludeWindowId, true, this.restingOffset(fromCameraY, newIndex));
        this.snapRestingStrips(oldIndex, newIndex);
        this.marks.batch(() => {
            this.hideRow(oldIndex);
            this.showRow(newIndex);
        });
        // Must be set before verticalAnimator.animate(): animate() can finish synchronously
        // (calling applyVerticalOffset immediately) when durationMs <= 0, and applyVerticalOffset
        // reads transitionStrips/transitionExcludeWindowId — reordering these lines would render
        // the wrong strip pair (or fail to exclude a mid-drag window) on that first frame.
        this.transitionStrips = [oldIndex, newIndex];
        this.transitionExcludeWindowId = excludeWindowId;
        this.verticalAnimator.animate(fromCameraY, newIndex * this.area.height, this.settings.animationDurationMs);
        // Leaving an unpopulated strip prunes it, so plain navigation never accumulates empty strips.
        this.pruneIfEmpty(oldIndex);
    }

    /** Hides a parked row's tiles and free-floating windows from the taskbar and records Drift's mark on each
     * (ADR-1). */
    private hideRow(index: number): void {
        const strip = this.strips.get(index);
        if (strip !== undefined) {
            strip.setSkipTaskbar(true);
            for (const windowId of strip.windowIds()) {
                this.marks.add(windowId, 'skipTaskbar');
            }
        }
        for (const windowId of this.floatingRows.idsIn(index)) {
            this.floatingWindows.get(windowId)?.setSkipTaskbar(true);
            this.marks.add(windowId, 'skipTaskbar');
        }
    }

    /** Shows the active row's tiles and free-floating windows in the taskbar and clears Drift's mark on each. */
    private showRow(index: number): void {
        const strip = this.strips.get(index);
        if (strip !== undefined) {
            strip.setSkipTaskbar(false);
            for (const windowId of strip.windowIds()) {
                this.marks.remove(windowId, 'skipTaskbar');
            }
        }
        for (const windowId of this.floatingRows.idsIn(index)) {
            this.floatingWindows.get(windowId)?.setSkipTaskbar(false);
            this.marks.remove(windowId, 'skipTaskbar');
        }
    }

    private applyVerticalOffset(cameraY: number): void {
        this.cameraY = cameraY;
        for (const stripIndex of this.transitionStrips) {
            const offset = this.restingOffset(cameraY, stripIndex);
            this.strips.get(stripIndex)?.render(this.transitionExcludeWindowId, false, offset);
            this.renderFloating(stripIndex, offset, this.transitionExcludeWindowId);
        }
    }

    /** The real-pixel vertical offset for the strip at `stripIndex` given the camera is
     * currently at `cameraY`. */
    private restingOffset(cameraY: number, stripIndex: number): number {
        return cameraY - stripIndex * this.area.height;
    }

    /** Snaps every strip except the outgoing/incoming pair straight to its resting offset
     * relative to the new active strip — those strips are off-screen the whole transition, so
     * jumping directly to the final position (rather than animating) is visually identical
     * and avoids a per-tick render for strips nobody can see move. */
    private snapRestingStrips(oldIndex: number, newIndex: number): void {
        const targetCameraY = newIndex * this.area.height;
        for (const [stripIndex, strip] of this.strips) {
            if (stripIndex === oldIndex || stripIndex === newIndex) {
                continue;
            }
            strip.render(undefined, true, this.restingOffset(targetCameraY, stripIndex));
            this.renderFloating(stripIndex, this.restingOffset(targetCameraY, stripIndex));
        }
    }

    /** Remembers where each free-floating window of the row being left rests: Drift never moves them while
     * their row is active, so the live frame is the resting rect, including any move the user made. */
    private captureResting(stripIndex: number): void {
        for (const windowId of this.floatingRows.idsIn(stripIndex)) {
            const win = this.floatingWindows.get(windowId);
            if (win !== undefined) {
                this.floatingRows.setResting(windowId, win.frameGeometry());
            }
        }
    }

    /** Places the free-floating windows of `stripIndex` for `verticalOffsetY`, carrying their transient children
     * along. Skips `excludeWindowId` and windows already in place. Returns how many it moved and how many were
     * already in place. */
    private renderFloating(
        stripIndex: number,
        verticalOffsetY: number,
        excludeWindowId?: string,
    ): { written: number; inPlace: number } {
        let written = 0;
        let inPlace = 0;
        for (const windowId of this.floatingRows.idsIn(stripIndex)) {
            const win = this.floatingWindows.get(windowId);
            const resting = this.floatingRows.resting(windowId);
            if (win === undefined || resting === null || windowId === excludeWindowId) {
                continue;
            }
            const before = win.frameGeometry();
            const rect = placedRect(resting, verticalOffsetY);
            if (rectsEqualRounded(before, rect)) {
                inPlace++;
                continue;
            }
            win.setFrameGeometry(rect);
            this.transientLinks.moveChildren(windowId, rect.x - before.x, rect.y - before.y);
            written++;
        }
        return { written, inPlace };
    }

    /** Moves the KWin-active window to `targetIndex` and follows it, when it is free-floating in the active row.
     * It stays where it is on screen: it rests at its current frame and is excluded from the transition. */
    private moveActiveFloatingToStrip(targetIndex: number): boolean {
        const active = this.workspaceAdapter.activeWindow();
        if (active === null || this.floatingRows.stripOf(active.id) !== this.activeStripIndex) {
            return false;
        }
        this.floatingRows.setResting(active.id, active.frameGeometry());
        this.floatingRows.moveTo(active.id, targetIndex);
        this.switchToStrip(targetIndex, active.id);
        return true;
    }

    private moveFocusedWindowToStrip(
        targetIndex: number,
        options: { excludeWindowId?: string; initiallyDragging?: boolean; initiallyFreed?: boolean } = {},
    ): void {
        const windows = this.requireStrip(this.activeStripIndex).detachFocusedColumn();
        this.addWindowsToStrip(windows, targetIndex, options);
    }

    /** The single-tile counterpart to `moveFocusedWindowToStrip`, used by the keyboard
     * Meta+Ctrl+Up/Down shortcut: only the one focused window crosses strips — peeled off
     * the edge of a stack — leaving any stack-mates behind in the source strip. */
    private moveFocusedTileToStrip(targetIndex: number): void {
        const win = this.requireStrip(this.activeStripIndex).detachFocusedTile();
        this.addWindowsToStrip(win === null ? [] : [win], targetIndex);
    }

    /** Shared tail for both cross-strip moves above: re-adds already-detached `windows` to
     * `targetIndex`, as one stacked column when there's more than one. No-op for an empty
     * array (nothing was detached — no focused column, or nothing to peel off). */
    private addWindowsToStrip(
        windows: WindowAdapter[],
        targetIndex: number,
        options: { excludeWindowId?: string; initiallyDragging?: boolean; initiallyFreed?: boolean } = {},
    ): void {
        if (windows.length === 0) {
            return;
        }
        for (const win of windows) {
            this.stripByWindow.delete(win.id);
        }
        // If this emptied the source strip, switchToStrip's trailing pruneIfEmpty(oldIndex) removes it —
        // no separate cleanup needed here. Must run before addWindow so the target strip's remembered
        // offset is primed to its correct resting position before anything renders into it.
        // The snapshot pair is emitted here, not via switchToStrip, so `after` follows the adds.
        const switching = targetIndex !== this.activeStripIndex;
        if (switching) {
            this.onSnapshot('row-switch-before');
            this.applyStripSwitch(targetIndex, options.excludeWindowId);
        }
        const targetStrip = this.strip(targetIndex);
        // A stacked column's tiles stay stacked as one column in the target strip via
        // addWindowStack; the single-window case keeps using addWindow directly (equivalent,
        // but matches the far more common call shape 1:1).
        if (windows.length === 1) {
            targetStrip.addWindow(
                windows[0],
                options.initiallyDragging ?? false,
                this.stripDragHooks(),
                options.initiallyFreed ?? false,
            );
        } else {
            targetStrip.addWindowStack(
                windows,
                options.initiallyDragging ?? false,
                this.stripDragHooks(),
                options.initiallyFreed ?? false,
            );
        }
        for (const win of windows) {
            this.stripByWindow.set(win.id, targetIndex);
        }
        if (switching) {
            this.onSnapshot('row-switch-after');
        }
    }

    /** Hooks passed to every `Strip.addWindow` call so a live drag's vertical position keeps
     * feeding this stack's edge watch across a mid-drag reparent (docs:
     * 2026-09-02-cross-row-drag-design). A fresh object every call, but `beginEdgeWatch` is only
     * ever actually invoked once per continuous drag: `registerDragReorder`'s `initiallyDragging`
     * flag (set on the reparented window's new connection) means the new strip's copy of these
     * hooks never sees its own `onDragStarted` fire — only `onDragTick`/`onDragFinished` do, so
     * `this.edgeDwell`/`this.draggedWindowId` (armed once, on the original strip) keep tracking the
     * same window straight through the reparent instead of being reset. */
    private stripDragHooks(): StripDragHooks {
        return {
            onDragStarted: (win) => {
                this.beginEdgeWatch(win);
                this.onSnapshot('drag-start');
            },
            onDragTick: () => this.updateEdgeWatch(),
            onDragFinished: () => {
                this.endEdgeWatch();
                this.onSnapshot('drag-end');
            },
        };
    }

    /** Starts watching `win`'s vertical position for an edge-dwell trigger. Stops any prior
     * watch first as defensive hardening — `onDragStarted` firing at most once per continuous
     * drag is the load-bearing invariant that keeps `this.edgeDwell` tracking the same window
     * across a mid-drag reparent (see `stripDragHooks`), so this should never actually find a
     * live watch to stop, but a leaked, orphaned timer if that invariant is ever violated
     * elsewhere is silent and hard to diagnose. */
    private beginEdgeWatch(win: WindowAdapter): void {
        this.edgeDwell?.stop();
        this.draggedWindowId = win.id;
        this.edgeDwell = new DwellTimer<EdgeDirection>(
            this.ticker.subscribe(),
            () => Date.now(),
            ANIMATION_TICK_MS,
            this.settings.stripDragDwellMs,
            (direction) => this.onEdgeDwellFired(direction),
        );
    }

    /** Feeds the mouse pointer's current vertical position to the armed edge watch on every drag
     * tick — the pointer, not the dragged window's own frame geometry, since the window is
     * typically grabbed away from its center (e.g. near the titlebar), so relying on the
     * window's edge either overshoots (its far edge crosses well before the pointer does) or
     * never crosses at all. Keeps working across a mid-drag strip reparent — see `stripDragHooks`'
     * doc comment — even though it's a different Strip's connection calling in before and
     * after. */
    private updateEdgeWatch(): void {
        this.edgeDwell?.update(
            edgeDirection(this.workspaceAdapter.cursorPos().y, this.area, this.settings.stripDragEdgeBorderPx),
        );
    }

    /** Disarms the edge watch unconditionally — used both when the drag itself ends normally
     * (via `onDragFinished`) and when the watched window disappears out from under it (closed
     * or crashed mid-drag; see `removeWindow`, which is the only other caller). */
    private endEdgeWatch(): void {
        this.edgeDwell?.stop();
        this.edgeDwell = null;
        this.draggedWindowId = null;
    }

    /** Relocates the dragged window into the strip above/below once the edge dwell elapses —
     * reuses the exact same `moveFocusedWindowToStrip` machinery as the keyboard shortcuts,
     * reached here via a live-drag callback chain instead of a keypress. */
    private onEdgeDwellFired(direction: EdgeDirection): void {
        if (this.draggedWindowId === null) {
            return;
        }
        const targetIndex = direction === 'above' ? this.activeStripIndex - 1 : this.activeStripIndex + 1;
        // updateEdgeWatch — the only thing that can ever lead here — is only forwarded to at all
        // once either `dragPanEnabled` is off (drag.ts gates onDragTick on `!deps.dragPanEnabled
        // || freed`) or the drag is already freed. In the first case `freed`'s value never
        // affects behavior anyway (drag.ts's pin gate is `dragPanEnabled && !freed`, which never
        // pins when `dragPanEnabled` is off) — so initiallyFreed: true is safe here
        // unconditionally, not just a default, whichever disjunct got us here (docs:
        // 2026-09-12-drag-pan-dwell-design).
        this.moveFocusedWindowToStrip(targetIndex, {
            excludeWindowId: this.draggedWindowId,
            initiallyDragging: true,
            initiallyFreed: true,
        });
    }

    private requireStrip(index: number): Strip {
        const strip = this.strips.get(index);
        if (strip === undefined) {
            throw new Error(`Unknown strip index: ${index}`);
        }
        return strip;
    }

    private pruneIfEmpty(index: number): void {
        if (index === this.activeStripIndex) {
            return; // you can't prune the strip you're standing in
        }
        const strip = this.strips.get(index);
        if (strip === undefined || !strip.isEmpty() || this.floatingRows.idsIn(index).length > 0) {
            return;
        }
        this.strips.delete(index);
    }
}
