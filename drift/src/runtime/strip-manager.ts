// Owns one StripStack per (activity, virtualDesktop) pair and tracks which strip stack
// owns each window. Grids always span all screens, so screen is not part of the key.
// activeStripStack() follows the workspace's current activity/desktop; strip stacks are
// created lazily and pruned when their activity or desktop disappears.

import type { EdgeDirection, Rect } from '../core/coordinates';
import { createMemoryWindowMarks } from '../core/window-marks';
import type { WindowMarks } from '../core/window-marks';
import type { WindowRuleOverrides } from '../core/window-rules';
import type { Settings } from '../config/settings';
import type { StackSnapshot } from '../debug/snapshot';
import type { WindowAdapter } from '../kwin/window-adapter';
import type { WorkspaceAdapter } from '../kwin/workspace-adapter';
import type { Timer } from '../viewport/animator';
import { NOOP_PULL_INDICATOR, type PullIndicatorOverlay } from '../kwin/pull-indicator-overlay';
import type { AdoptionBuildStack, AdoptionRenderCount } from './adoption-build';
import type { SnapshotLogger } from './state-snapshot';
import { StripStack } from './strip-stack';
import { TransientLinks } from './transient-links';

export type StripStackFactory = (
    area: Rect,
    settings: Settings,
    timer: Timer,
    workspaceAdapter: WorkspaceAdapter,
    transientLinks: TransientLinks,
    onActiveIndexChanged: (index: number, direction: EdgeDirection) => void,
    pullIndicator: PullIndicatorOverlay,
    onSnapshot: SnapshotLogger,
    marks: WindowMarks,
) => StripStack;

export class StripManager {
    private readonly stacks = new Map<string, StripStack>();
    private readonly ownerByWindow = new Map<string, string>();

    constructor(
        private area: Rect,
        private readonly settings: Settings,
        private readonly timer: Timer,
        private readonly workspaceAdapter: WorkspaceAdapter,
        // undefined skips StripStack's own createStrip parameter positionally so it falls back to
        // its default, while still supplying transientLinks/pullIndicator (the parameters after it).
        private readonly createStripStack: StripStackFactory = (
            area,
            settings,
            timer,
            workspaceAdapter,
            transientLinks,
            onActiveIndexChanged,
            pullIndicator,
            onSnapshot,
            marks,
        ) =>
            new StripStack(
                area,
                settings,
                timer,
                workspaceAdapter,
                undefined,
                transientLinks,
                onActiveIndexChanged,
                pullIndicator,
                onSnapshot,
                marks,
            ),
        private readonly transientLinks: TransientLinks = new TransientLinks(),
        private readonly onActiveIndexChanged: (index: number, direction: EdgeDirection) => void = () => {},
        private readonly pullIndicator: PullIndicatorOverlay = NOOP_PULL_INDICATOR,
        private readonly onSnapshot: SnapshotLogger = () => {},
        private readonly marks: WindowMarks = createMemoryWindowMarks(),
    ) {}

    keyOf(activity: string, desktop: string): string {
        return `${activity}|${desktop}`;
    }

    /** Read-only REQ-7 snapshot of every stack (sorted by key) for the diagnostic log. */
    snapshotStacks(): StackSnapshot[] {
        return Array.from(this.stacks.entries())
            .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
            .map(([key, stack]) => {
                const split = key.indexOf('|');
                return stack.snapshotStack(key.slice(0, split), key.slice(split + 1));
            });
    }

    stripStackFor(activity: string, desktop: string): StripStack {
        return this.stack(this.keyOf(activity, desktop));
    }

    activeStripStack(): StripStack {
        return this.stripStackFor(this.workspaceAdapter.currentActivity(), this.workspaceAdapter.currentDesktop());
    }

    ownerOf(windowId: string): string | null {
        return this.ownerByWindow.get(windowId) ?? null;
    }

    addTo(activity: string, desktop: string, win: WindowAdapter): void {
        const key = this.keyOf(activity, desktop);
        this.stack(key).addWindow(win);
        this.ownerByWindow.set(win.id, key);
    }

    /** Assigns a free-floating window to the active row of its activity+desktop stack. */
    addFloatingTo(activity: string, desktop: string, win: WindowAdapter): void {
        const key = this.keyOf(activity, desktop);
        this.stack(key).addFloating(win);
        this.ownerByWindow.set(win.id, key);
    }

    /** Whether `windowId` is tiled (owned and not free-floating). */
    isTiled(windowId: string): boolean {
        const key = this.ownerByWindow.get(windowId);
        return key !== undefined && (this.stacks.get(key)?.isTiled(windowId) ?? false);
    }

    /** Builds the adopted stacks and records their windows' owners; returns the summed write counts.
     * Owners are recorded for every window the strip stack holds, even when its build throws part-way,
     * so those windows can still be removed or moved. */
    adopt(stacks: readonly AdoptionBuildStack[]): AdoptionRenderCount {
        const total: AdoptionRenderCount = { written: 0, inPlace: 0 };
        for (const build of stacks) {
            const key = this.keyOf(build.activity, build.desktop);
            const stack = this.stack(key);
            try {
                const count = stack.adopt(build.rows, build.activeRow);
                if (count !== null) {
                    total.written += count.written;
                    total.inPlace += count.inPlace;
                }
            } finally {
                this.recordAdoptedOwners(stack, key, build);
            }
        }
        return total;
    }

    private recordAdoptedOwners(stack: StripStack, key: string, build: AdoptionBuildStack): void {
        for (const row of build.rows) {
            for (const column of row.columns) {
                for (const tile of column.tiles) {
                    if (stack.stripIndexOf(tile.win.id) !== null) {
                        this.ownerByWindow.set(tile.win.id, key);
                    }
                }
            }
            for (const entry of row.floating) {
                if (stack.stripIndexOf(entry.win.id) !== null) {
                    this.ownerByWindow.set(entry.win.id, key);
                }
            }
        }
    }

    /** Applies a matched window rule's width/align overrides to the column that owns
     * `win` — called once, immediately after `addTo`, from `WindowManager.addWindow`
     * (docs: 2026-09-06-window-rules-design). */
    applyRuleOverrides(win: WindowAdapter, overrides: WindowRuleOverrides): void {
        const key = this.ownerByWindow.get(win.id);
        if (key === undefined) {
            return;
        }
        const stack = this.stacks.get(key);
        if (stack === undefined) {
            return;
        }
        if (overrides.width !== undefined) {
            stack.setFocusedColumnWidth(overrides.width);
        }
        if (overrides.align !== undefined) {
            stack.alignFocusedColumn(overrides.align);
        }
    }

    /** Whether both windows are managed and live in the same row of the same strip stack. */
    inSameRow(aId: string, bId: string): boolean {
        const key = this.ownerByWindow.get(aId);
        if (key === undefined || key !== this.ownerByWindow.get(bId)) {
            return false;
        }
        const stack = this.stacks.get(key);
        const row = stack?.stripIndexOf(aId) ?? null;
        return row !== null && row === stack?.stripIndexOf(bId);
    }

    /** `refocusRow`: see `StripStack.removeWindow`. */
    remove(win: WindowAdapter, refocusRow = false): void {
        const key = this.ownerByWindow.get(win.id);
        if (key === undefined) {
            return;
        }
        this.stacks.get(key)?.removeWindow(win, refocusRow);
        this.ownerByWindow.delete(win.id);
    }

    /** Routes activation to the strip stack that owns `win`, if any. When `win` itself is
     * untracked (e.g. a transient dialog KWin redirected focus to), climbs `transientFor()`
     * to find its tiled ancestor — matching Karousel's ClientManager.findTiledWindowOfClient
     * — so focusing a window whose child dialog steals focus still scrolls to the right strip.
     * Returns whether an owning strip stack was found — used to gate the focus-flash highlight
     * to managed windows only (docs: 2026-09-05-focus-flash-highlight-design). */
    activate(win: WindowAdapter): boolean {
        const owned = this.findOwned(win);
        if (owned === null) {
            return false;
        }
        const key = this.ownerByWindow.get(owned.id);
        this.stacks.get(key!)?.activateWindow(owned);
        return true;
    }

    private findOwned(win: WindowAdapter): WindowAdapter | null {
        if (this.ownerByWindow.has(win.id)) {
            return win;
        }
        const parent = win.transientFor();
        return parent === null ? null : this.findOwned(parent);
    }

    renderActive(): void {
        this.activeStripStack().render();
    }

    /** Fans a changed work area out to every strip stack already created, and remembers it
     * for any strip stack created lazily afterward (see `StripStack.updateArea`). */
    updateArea(area: Rect): void {
        this.area = area;
        for (const stack of this.stacks.values()) {
            stack.updateArea(area);
        }
    }

    /** Teardown when Drift stops: disposes every strip stack. Moves no window and touches no mark. */
    dispose(): void {
        for (const stack of this.stacks.values()) {
            stack.dispose();
        }
    }

    prune(validActivities: ReadonlySet<string>, validDesktops: ReadonlySet<string>): void {
        for (const key of Array.from(this.stacks.keys())) {
            const [activity, desktop] = key.split('|');
            if (validActivities.has(activity) && validDesktops.has(desktop)) {
                continue;
            }
            this.stacks.get(key)?.dispose();
            this.stacks.delete(key);
            for (const [windowId, owner] of Array.from(this.ownerByWindow)) {
                if (owner === key) {
                    this.ownerByWindow.delete(windowId);
                }
            }
        }
    }

    private stack(key: string): StripStack {
        let stack = this.stacks.get(key);
        if (stack === undefined) {
            stack = this.createStripStack(
                this.area,
                this.settings,
                this.timer,
                this.workspaceAdapter,
                this.transientLinks,
                this.onActiveIndexChanged,
                this.pullIndicator,
                this.onSnapshot,
                this.marks,
            );
            this.stacks.set(key, stack);
        }
        return stack;
    }
}
