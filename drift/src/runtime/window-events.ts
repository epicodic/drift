// KWin window-signal handlers, extracted from main.ts's init() closures into pure
// functions that take their dependencies explicitly (a Strip satisfies WindowEventDeps),
// so the guard logic is unit-testable without a live compositor.

import {
    rectsEqualRounded,
    resizedEdge,
    verticalResizedEdge,
    type Rect,
    type ResizeEdge,
    type VerticalResizeEdge,
} from '../core/coordinates';
import { debug, isLogEnabled } from '../debug';
import { formatWindow } from '../debug/log-format';
import type { WindowAdapter } from '../kwin/window-adapter';
import type { TileLocation } from './column-registry';

export interface WindowEventDeps {
    columnOf(windowId: string): number | null;
    tileOf(windowId: string): TileLocation | null;
    isHidden(columnId: number): boolean;
    isEcho(windowId: string, rect: Rect): boolean;
    /** Shifts every transient descendant (dialog/popup) of `windowId` by `(dx, dy)` — called
     * for every real geometry change of a tiled window, including an echo of Drift's own write
     * or a pure move that's otherwise a no-op for this function, since a popup still needs to
     * follow its parent in both of those cases (docs: 2026-09-13-popup-pinning-design). */
    moveTransients(windowId: string, dx: number, dy: number): void;
    resizeColumn(columnId: number, width: number, edge: ResizeEdge): void;
    /** Returns whether the tile actually resized — `false` for a single-tile column, which has
     * no neighbor to take the height from, and must not be treated as a live-tracking resize. */
    resizeTile(columnId: number, tileId: number, height: number, edge: VerticalResizeEdge): boolean;
    hideColumn(columnId: number): void;
    showColumn(columnId: number): void;
    /** Hides/shows one tile's window without collapsing the rest of the column's
     * layout — used instead of hideColumn/showColumn when the window belongs to a
     * multi-tile stack (docs: 2026-09-03-vertical-tiling-design). */
    hideTile(columnId: number, tileId: number): void;
    showTile(columnId: number, tileId: number): void;
    setFullScreen(columnId: number, tileId: number, fullScreen: boolean): void;
    /** `instant`, when true, skips per-column position animation entirely — used for a
     * live interactive resize's neighbors, which must track the cursor with zero lag. */
    render(excludeWindowId?: string, instant?: boolean): void;
    revealFocused(): void;
    /** Whether `win`'s geometry already covers its output's fullscreen area (see workspace-adapter.ts). */
    isFullScreenGeometry(win: WindowAdapter): boolean;
    /** Resyncs `win`'s tile-motion channels (x/y/width/height) to its actual current frame
     * geometry — used after a programmatic jump (e.g. maximize) that Drift intentionally leaves
     * untouched, so a later unrelated render() doesn't see a stale pre-jump target and visibly
     * snap the window back before re-animating it forward. */
    seedMotionFromCurrentGeometry(win: WindowAdapter): void;
    /** Pans the camera instantly (cancelling any in-flight pan) so the layout places `win`'s
     * column exactly where the window's real frame currently is. */
    alignViewportToWindow(win: WindowAdapter): void;
}

export function onWindowGeometryChanged(win: WindowAdapter, oldReal: Rect, deps: WindowEventDeps): void {
    if (win.isFullScreen()) {
        return; // Drift never resizes columns/tiles or re-lays-out for a fullscreen window.
    }
    const columnId = deps.columnOf(win.id);
    if (columnId === null || deps.isHidden(columnId)) {
        return;
    }
    const newReal = win.frameGeometry();
    if (rectsEqualRounded(oldReal, newReal)) {
        return;
    }
    deps.moveTransients(win.id, Math.round(newReal.x - oldReal.x), Math.round(newReal.y - oldReal.y));
    if (deps.isEcho(win.id, newReal)) {
        return;
    }
    if (Math.round(newReal.width) === Math.round(oldReal.width)) {
        if (Math.round(newReal.height) === Math.round(oldReal.height)) {
            return; // pure move: neither dimension changed
        }
        const location = deps.tileOf(win.id);
        if (location === null) {
            return; // height-only change on a plain (non-stacked) column: still ignored
        }
        const edge = verticalResizedEdge(oldReal, newReal);
        // Part of the diagnostic log (story 001): built only when logging is on, since this runs on every
        // interactive-resize geometry change.
        if (isLogEnabled()) {
            debug(
                `onWindowGeometryChanged: height-resize ${formatWindow(win)} ` +
                    `col=${location.columnId}/tile${location.tileId} ` +
                    `old=(${oldReal.x.toFixed(0)},${oldReal.y.toFixed(0)},` +
                    `${oldReal.width.toFixed(0)},${oldReal.height.toFixed(0)}) ` +
                    `new=(${newReal.x.toFixed(0)},${newReal.y.toFixed(0)},` +
                    `${newReal.width.toFixed(0)},${newReal.height.toFixed(0)})`,
            );
        }
        const resized = deps.resizeTile(location.columnId, location.tileId, Math.round(newReal.height), edge);
        // A rejected resize (e.g. a single-tile column, which has no neighbor to take the
        // height from) leaves the model untouched while KWin has already applied the drag to
        // the window's real geometry — don't exclude it here, or nothing snaps it back until
        // some unrelated render() happens later (docs: reported height-restore bug).
        deps.render(resized ? win.id : undefined, true);
        return;
    }
    if (win.isInteractiveResize()) {
        // A live border drag can tell us the left edge genuinely moved, and needs to render
        // immediately (excluding itself, and skipping neighbor animation) to track the pointer
        // without stutter.
        if (isLogEnabled()) {
            debug(`onWindowGeometryChanged: width-resize ${formatWindow(win)} col=${columnId}`);
        }
        deps.resizeColumn(columnId, Math.round(newReal.width), resizedEdge(oldReal, newReal));
        deps.render(win.id, true);
        return;
    }
    // This can be the compositor resizing the frame to cover the screen as the *first* step of
    // entering fullscreen, before it flips `fullScreen` / emits fullScreenChanged (the two
    // events' relative order isn't guaranteed) — `win.isFullScreen()` above cannot be trusted for
    // this specific transition. Check the geometry's shape instead of the live property.
    if (deps.isFullScreenGeometry(win)) {
        return;
    }
    // A programmatic jump (maximize, quick-tile, snap) reports whatever x the compositor chose
    // for the new size, which is meaningless as a drag direction and would otherwise corrupt the
    // strip's origin — treat it as a right-edge resize that leaves the column's own virtual x
    // untouched.
    if (isLogEnabled()) {
        debug(
            `onWindowGeometryChanged: programmatic-jump ${formatWindow(win)} col=${columnId} ` +
                `old=(${oldReal.x.toFixed(0)},${oldReal.y.toFixed(0)},` +
                `${oldReal.width.toFixed(0)},${oldReal.height.toFixed(0)}) ` +
                `new=(${newReal.x.toFixed(0)},${newReal.y.toFixed(0)},` +
                `${newReal.width.toFixed(0)},${newReal.height.toFixed(0)})`,
        );
    }
    deps.resizeColumn(columnId, Math.round(newReal.width), 'right');
    if (Math.round(newReal.width) < Math.round(oldReal.width)) {
        // A shrinking jump is a restore (from maximize / quick-tile / snap): the compositor puts
        // the window back at its *saved* absolute x, but the camera has panned since (e.g. the
        // reveal after the maximize), so the layout would put the neighbors where the window used
        // to be — overlapping it on one side with a gap on the other. Drift never moves the
        // window; it moves the camera so the layout lines up with it (returning the view to
        // where it was before the maximize). Growing jumps keep the camera untouched.
        deps.alignViewportToWindow(win);
    }
    // Exclude the window itself: the compositor already placed it (this is its own maximize/
    // quick-tile/snap transition), so Drift must not also animate its frame geometry on top —
    // doing so fought the compositor's own animation and could leave the window not fully
    // maximized or visibly shifted (reported bug). Only neighbors pushed by the resize animate.
    deps.render(win.id);
    // The excluded tile's motion channels didn't track this jump, so resync them to the window's
    // real post-jump geometry now — otherwise the next unrelated render() sees a stale pre-jump
    // target and visibly snaps the window back before re-animating it forward.
    deps.seedMotionFromCurrentGeometry(win);
    // A programmatic resize (e.g. maximize) can grow a column out of view without any focus
    // change to trigger a reveal — re-check now, not just on the next focus switch.
    deps.revealFocused();
}

export function onMinimizedChanged(win: WindowAdapter, deps: WindowEventDeps): void {
    const location = deps.tileOf(win.id);
    if (location === null) {
        return;
    }
    if (win.isMinimized()) {
        deps.hideTile(location.columnId, location.tileId);
        deps.render();
        // Collapsing the hidden tile's gap can slide a still-visible neighbor out from
        // under the (unchanged) viewport offset — re-check now, not just on the next focus
        // switch. Restoring deliberately skips this: it must not move the camera (docs:
        // 2026-08-30-minimized-windows-design).
        deps.revealFocused();
    } else {
        deps.showTile(location.columnId, location.tileId);
        deps.render();
    }
}

export function onFullScreenChanged(win: WindowAdapter, deps: WindowEventDeps): void {
    const location = deps.tileOf(win.id);
    if (location === null) {
        return;
    }
    deps.setFullScreen(location.columnId, location.tileId, win.isFullScreen());
    deps.render();
}
