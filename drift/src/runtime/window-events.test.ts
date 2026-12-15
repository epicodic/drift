import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Rect } from '../core/coordinates';
import { DISCARDING_LOG_SINK, startLog } from '../debug';
import type { LogEntry } from '../debug';
import type { WindowAdapter } from '../kwin/window-adapter';
import {
    onFullScreenChanged,
    onMinimizedChanged,
    onWindowGeometryChanged,
    type WindowEventDeps,
} from './window-events';

function fakeWindow(
    id: string,
    frame: Rect,
    overrides: { interactiveResize?: boolean; minimized?: boolean; fullScreen?: boolean } = {},
): WindowAdapter {
    return {
        id,
        resourceClass: 'test-app',
        caption: 'Test Window',
        frameGeometry: () => frame,
        isInteractiveResize: () => overrides.interactiveResize ?? false,
        isMinimized: () => overrides.minimized ?? false,
        isFullScreen: () => overrides.fullScreen ?? false,
    } as unknown as WindowAdapter;
}

function fakeDeps(overrides: Partial<WindowEventDeps> = {}): WindowEventDeps {
    return {
        columnOf: () => 1,
        tileOf: () => null,
        isHidden: () => false,
        isEcho: () => false,
        moveTransients: vi.fn(),
        resizeColumn: vi.fn(),
        resizeTile: vi.fn(() => true),
        hideColumn: vi.fn(),
        showColumn: vi.fn(),
        hideTile: vi.fn(),
        showTile: vi.fn(),
        setFullScreen: vi.fn(),
        render: vi.fn(),
        revealFocused: vi.fn(),
        isFullScreenGeometry: () => false,
        seedMotionFromCurrentGeometry: vi.fn(),
        alignViewportToWindow: vi.fn(),
        ...overrides,
    };
}

describe('onWindowGeometryChanged', () => {
    it('resizes the column on a non-interactive width change and re-renders', () => {
        const deps = fakeDeps();
        const win = fakeWindow('w1', { x: 0, y: 0, width: 900, height: 600 });

        onWindowGeometryChanged(win, { x: 0, y: 0, width: 800, height: 600 }, deps);

        expect(deps.resizeColumn).toHaveBeenCalledWith(1, 900, 'right');
        expect(deps.render).toHaveBeenCalledTimes(1);
    });

    it('excludes the resized window from render during an interactive resize, without animating its neighbors', () => {
        const deps = fakeDeps();
        const win = fakeWindow('w1', { x: 0, y: 0, width: 900, height: 600 }, { interactiveResize: true });

        onWindowGeometryChanged(win, { x: 0, y: 0, width: 800, height: 600 }, deps);

        expect(deps.render).toHaveBeenCalledWith('w1', true);
    });

    it('reports the left edge when a live border drag moves x', () => {
        const deps = fakeDeps();
        const win = fakeWindow('w1', { x: 60, y: 0, width: 340, height: 600 }, { interactiveResize: true });

        onWindowGeometryChanged(win, { x: 100, y: 0, width: 300, height: 600 }, deps);

        expect(deps.resizeColumn).toHaveBeenCalledWith(1, 340, 'left');
    });

    it('reports the right edge for a non-interactive geometry jump even when x moves (e.g. maximize)', () => {
        const deps = fakeDeps();
        const win = fakeWindow('w1', { x: 0, y: 0, width: 1920, height: 600 });

        onWindowGeometryChanged(win, { x: 300, y: 0, width: 800, height: 600 }, deps);

        expect(deps.resizeColumn).toHaveBeenCalledWith(1, 1920, 'right');
    });

    it('reveals the focused column after a non-interactive resize (e.g. maximize)', () => {
        const deps = fakeDeps();
        const win = fakeWindow('w1', { x: 0, y: 0, width: 1920, height: 600 });

        onWindowGeometryChanged(win, { x: 300, y: 0, width: 800, height: 600 }, deps);

        expect(deps.revealFocused).toHaveBeenCalledTimes(1);
    });

    it('excludes the resized window from render on a non-interactive geometry jump (e.g. maximize), so Drift never animates its own frame on top of the compositor', () => {
        const deps = fakeDeps();
        const win = fakeWindow('w1', { x: 0, y: 0, width: 1920, height: 1080 });

        onWindowGeometryChanged(win, { x: 300, y: 0, width: 800, height: 600 }, deps);

        expect(deps.render).toHaveBeenCalledWith('w1');
    });

    it('resyncs the resized window motion state to its real geometry after a non-interactive jump, so a later render does not snap it back', () => {
        const deps = fakeDeps();
        const win = fakeWindow('w1', { x: 0, y: 0, width: 1920, height: 1080 });

        onWindowGeometryChanged(win, { x: 300, y: 0, width: 800, height: 600 }, deps);

        expect(deps.seedMotionFromCurrentGeometry).toHaveBeenCalledWith(win);
    });

    it('aligns the viewport to the window before re-laying out neighbors on a shrinking jump (restore), so a stale restored x never leaves an overlap and a gap', () => {
        const calls: string[] = [];
        const deps = fakeDeps({
            alignViewportToWindow: vi.fn(() => void calls.push('align')),
            render: vi.fn(() => void calls.push('render')),
        });
        const win = fakeWindow('w1', { x: 692, y: 0, width: 1968, height: 1384 });

        onWindowGeometryChanged(win, { x: 8, y: 0, width: 5120, height: 1384 }, deps);

        expect(deps.alignViewportToWindow).toHaveBeenCalledWith(win);
        expect(calls).toEqual(['align', 'render']);
    });

    it('leaves the viewport untouched on a growing jump (maximize)', () => {
        const deps = fakeDeps();
        const win = fakeWindow('w1', { x: 0, y: 0, width: 1920, height: 1080 });

        onWindowGeometryChanged(win, { x: 300, y: 0, width: 800, height: 600 }, deps);

        expect(deps.alignViewportToWindow).not.toHaveBeenCalled();
    });

    it('skips the resize if the geometry already covers the output (entering fullscreen)', () => {
        // Regression guard: KWin may resize a window to its fullscreen geometry before flipping
        // `fullScreen` / emitting fullScreenChanged, so `win.isFullScreen()` can't be trusted for
        // this specific transition (ported from Karousel's `Clients.isFullScreenGeometry` guard).
        const deps = fakeDeps({ isFullScreenGeometry: () => true });
        const win = fakeWindow('w1', { x: 0, y: 0, width: 1920, height: 1080 });

        onWindowGeometryChanged(win, { x: 0, y: 0, width: 800, height: 600 }, deps);

        expect(deps.resizeColumn).not.toHaveBeenCalled();
        expect(deps.render).not.toHaveBeenCalled();
        expect(deps.revealFocused).not.toHaveBeenCalled();
    });

    it('does not reveal while a live border drag is still in progress', () => {
        const deps = fakeDeps();
        const win = fakeWindow('w1', { x: 60, y: 0, width: 340, height: 600 }, { interactiveResize: true });

        onWindowGeometryChanged(win, { x: 100, y: 0, width: 300, height: 600 }, deps);

        expect(deps.revealFocused).not.toHaveBeenCalled();
    });

    it('ignores a pure move (no width change)', () => {
        const deps = fakeDeps();
        const win = fakeWindow('w1', { x: 50, y: 0, width: 800, height: 600 });

        onWindowGeometryChanged(win, { x: 0, y: 0, width: 800, height: 600 }, deps);

        expect(deps.resizeColumn).not.toHaveBeenCalled();
        expect(deps.render).not.toHaveBeenCalled();
    });

    it("ignores an echo of Drift's own geometry write", () => {
        const deps = fakeDeps({ isEcho: () => true });
        const win = fakeWindow('w1', { x: 0, y: 0, width: 900, height: 600 });

        onWindowGeometryChanged(win, { x: 0, y: 0, width: 800, height: 600 }, deps);

        expect(deps.resizeColumn).not.toHaveBeenCalled();
    });

    it('follows transient children by the position delta even for an otherwise-ignored pure move', () => {
        const deps = fakeDeps();
        const win = fakeWindow('w1', { x: 50, y: 10, width: 800, height: 600 });

        onWindowGeometryChanged(win, { x: 0, y: 0, width: 800, height: 600 }, deps);

        expect(deps.moveTransients).toHaveBeenCalledWith('w1', 50, 10);
    });

    it('follows transient children even when the geometry change is an echo of its own write', () => {
        const deps = fakeDeps({ isEcho: () => true });
        const win = fakeWindow('w1', { x: 50, y: 10, width: 900, height: 600 });

        onWindowGeometryChanged(win, { x: 0, y: 0, width: 800, height: 600 }, deps);

        expect(deps.moveTransients).toHaveBeenCalledWith('w1', 50, 10);
        expect(deps.resizeColumn).not.toHaveBeenCalled();
    });

    it('ignores geometry changes for an unknown or hidden column', () => {
        const win = fakeWindow('w1', { x: 0, y: 0, width: 900, height: 600 });

        onWindowGeometryChanged(win, { x: 0, y: 0, width: 800, height: 600 }, fakeDeps({ columnOf: () => null }));
        onWindowGeometryChanged(win, { x: 0, y: 0, width: 800, height: 600 }, fakeDeps({ isHidden: () => true }));
    });

    it('ignores a fullscreen window entirely (no resize, no render)', () => {
        const deps = fakeDeps();
        const win = fakeWindow('w1', { x: 0, y: 0, width: 1920, height: 1080 }, { fullScreen: true });

        onWindowGeometryChanged(win, { x: 0, y: 0, width: 800, height: 600 }, deps);

        expect(deps.resizeColumn).not.toHaveBeenCalled();
        expect(deps.render).not.toHaveBeenCalled();
    });

    describe('onWindowGeometryChanged — tile height resize', () => {
        it("resizes the tile when a stacked window's height-only change is interactive", () => {
            const win = fakeWindow('w1', { x: 0, y: 0, width: 300, height: 550 }, { interactiveResize: true });
            const deps = fakeDeps({ tileOf: () => ({ columnId: 1, tileId: 2 }) });
            const oldRect = { x: 0, y: 0, width: 300, height: 500 };

            onWindowGeometryChanged(win, oldRect, deps);

            expect(deps.resizeTile).toHaveBeenCalledWith(1, 2, 550, 'bottom');
            expect(deps.render).toHaveBeenCalledWith('w1', true);
        });

        it('does nothing for a height-only change on a plain (non-stacked) column', () => {
            const win = fakeWindow('w1', { x: 0, y: 0, width: 300, height: 550 });
            const deps = fakeDeps({ tileOf: () => null });
            const oldRect = { x: 0, y: 0, width: 300, height: 500 };

            onWindowGeometryChanged(win, oldRect, deps);

            expect(deps.resizeTile).not.toHaveBeenCalled();
            expect(deps.resizeColumn).not.toHaveBeenCalled();
        });

        it('re-renders without excluding the window when the tile resize is rejected (single-tile column)', () => {
            const win = fakeWindow('w1', { x: 0, y: 0, width: 300, height: 550 }, { interactiveResize: true });
            const deps = fakeDeps({ tileOf: () => ({ columnId: 1, tileId: 2 }), resizeTile: vi.fn(() => false) });
            const oldRect = { x: 0, y: 0, width: 300, height: 500 };

            onWindowGeometryChanged(win, oldRect, deps);

            expect(deps.resizeTile).toHaveBeenCalledWith(1, 2, 550, 'bottom');
            expect(deps.render).toHaveBeenCalledWith(undefined, true);
        });

        it('ignores a pure move (neither width nor height changed)', () => {
            const win = fakeWindow('w1', { x: 50, y: 0, width: 300, height: 500 });
            const deps = fakeDeps({ tileOf: () => ({ columnId: 1, tileId: 2 }) });
            const oldRect = { x: 0, y: 0, width: 300, height: 500 };

            onWindowGeometryChanged(win, oldRect, deps);

            expect(deps.resizeTile).not.toHaveBeenCalled();
        });
    });
});

describe('onMinimizedChanged', () => {
    it('hides the tile when the window is minimized', () => {
        const deps = fakeDeps({ tileOf: () => ({ columnId: 1, tileId: 2 }) });
        const win = fakeWindow('w1', { x: 0, y: 0, width: 800, height: 600 }, { minimized: true });

        onMinimizedChanged(win, deps);

        expect(deps.hideTile).toHaveBeenCalledWith(1, 2);
        expect(deps.render).toHaveBeenCalledTimes(1);
    });

    it('reveals the focused column after minimizing, so collapsing the gap cannot scroll it out of view', () => {
        const deps = fakeDeps({ tileOf: () => ({ columnId: 1, tileId: 2 }) });
        const win = fakeWindow('w1', { x: 0, y: 0, width: 800, height: 600 }, { minimized: true });

        onMinimizedChanged(win, deps);

        expect(deps.revealFocused).toHaveBeenCalledTimes(1);
    });

    it('shows the tile when the window is restored', () => {
        const deps = fakeDeps({ tileOf: () => ({ columnId: 1, tileId: 2 }) });
        const win = fakeWindow('w1', { x: 0, y: 0, width: 800, height: 600 }, { minimized: false });

        onMinimizedChanged(win, deps);

        expect(deps.showTile).toHaveBeenCalledWith(1, 2);
    });

    it('does not reveal on restore — restoring must not move the camera (design decision)', () => {
        const deps = fakeDeps({ tileOf: () => ({ columnId: 1, tileId: 2 }) });
        const win = fakeWindow('w1', { x: 0, y: 0, width: 800, height: 600 }, { minimized: false });

        onMinimizedChanged(win, deps);

        expect(deps.revealFocused).not.toHaveBeenCalled();
    });
});

describe('onFullScreenChanged', () => {
    it('marks the column fullscreen and re-renders when the window enters fullscreen', () => {
        const deps = fakeDeps({ tileOf: () => ({ columnId: 1, tileId: 2 }) });
        const win = fakeWindow('w1', { x: 0, y: 0, width: 1920, height: 1080 }, { fullScreen: true });

        onFullScreenChanged(win, deps);

        expect(deps.setFullScreen).toHaveBeenCalledWith(1, 2, true);
        expect(deps.render).toHaveBeenCalledTimes(1);
    });

    it('unmarks the column and re-renders when the window leaves fullscreen', () => {
        const deps = fakeDeps({ tileOf: () => ({ columnId: 1, tileId: 2 }) });
        const win = fakeWindow('w1', { x: 0, y: 0, width: 800, height: 600 }, { fullScreen: false });

        onFullScreenChanged(win, deps);

        expect(deps.setFullScreen).toHaveBeenCalledWith(1, 2, false);
        expect(deps.render).toHaveBeenCalledTimes(1);
    });

    it('does nothing when the window is not registered to any tile', () => {
        const deps = fakeDeps({ tileOf: () => null });
        const win = fakeWindow('w1', { x: 0, y: 0, width: 1920, height: 1080 }, { fullScreen: true });

        onFullScreenChanged(win, deps);

        expect(deps.setFullScreen).not.toHaveBeenCalled();
    });
});

describe('onWindowGeometryChanged log entries', () => {
    afterEach(() => {
        startLog({ enabled: false, version: '0', sink: DISCARDING_LOG_SINK });
    });

    it('carries the full window identity', () => {
        const entries: LogEntry[] = [];
        startLog({ enabled: true, version: '0', sink: { write: (e: LogEntry) => void entries.push(e) } });
        const win = fakeWindow('w1', { x: 0, y: 0, width: 900, height: 600 });

        onWindowGeometryChanged(win, { x: 0, y: 0, width: 800, height: 600 }, fakeDeps());

        const entry = entries.find((e) => e.message.startsWith('onWindowGeometryChanged:'));
        expect(entry?.message).toContain('win=w1 class=test-app title="Test Window"');
    });

    it('reads no identity when logging is off', () => {
        let identityReads = 0;
        const win = fakeWindow('w1', { x: 0, y: 0, width: 900, height: 600 });
        Object.defineProperty(win, 'caption', {
            get: () => {
                identityReads += 1;
                return 'Test Window';
            },
        });

        onWindowGeometryChanged(win, { x: 0, y: 0, width: 800, height: 600 }, fakeDeps());

        expect(identityReads).toBe(0);
    });
});
