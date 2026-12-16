import { describe, expect, it, vi } from 'vitest';
import { createMemoryWindowMarks } from '../core/window-marks';
import type { WindowAdapter } from '../kwin/window-adapter';
import { Layering } from './layering';

function fakeWin(id: string, fullScreen = false) {
    const state = { fullScreen, keepAbove: false, keepBelow: false };
    const setKeepBelow = vi.fn((value: boolean) => {
        state.keepBelow = value;
    });
    const setKeepAbove = vi.fn((value: boolean) => {
        state.keepAbove = value;
    });
    const win = {
        id,
        isFullScreen: () => state.fullScreen,
        keepAbove: () => state.keepAbove,
        keepBelow: () => state.keepBelow,
        setKeepBelow,
        setKeepAbove,
    } as unknown as WindowAdapter;
    return { win, state, setKeepBelow, setKeepAbove };
}

describe('Layering', () => {
    it('sets and marks keepBelow on a tiled window under tiledKeepBelow', () => {
        const marks = createMemoryWindowMarks();
        const w = fakeWin('w');

        new Layering('tiledKeepBelow', marks).assign(w.win, 'tiled');

        expect(w.setKeepBelow).toHaveBeenCalledWith(true);
        expect(marks.has('w', 'keepBelow')).toBe(true);
        expect(w.setKeepAbove).not.toHaveBeenCalled();
    });

    it('sets and marks keepAbove on a floating window under floatingKeepAbove', () => {
        const marks = createMemoryWindowMarks();
        const w = fakeWin('w');

        new Layering('floatingKeepAbove', marks).assign(w.win, 'floating');

        expect(w.setKeepAbove).toHaveBeenCalledWith(true);
        expect(marks.has('w', 'keepAbove')).toBe(true);
    });

    it('swaps flags when the role changes', () => {
        const marks = createMemoryWindowMarks();
        const w = fakeWin('w');
        const layering = new Layering('tiledKeepBelow', marks);

        layering.assign(w.win, 'tiled');
        layering.assign(w.win, 'floating');

        expect(w.setKeepBelow).toHaveBeenLastCalledWith(false);
        expect(marks.has('w', 'keepBelow')).toBe(false);
    });

    it('does not write a flag that is already marked', () => {
        const marks = createMemoryWindowMarks();
        marks.add('w', 'keepBelow');
        const w = fakeWin('w');

        new Layering('tiledKeepBelow', marks).assign(w.win, 'tiled');

        expect(w.setKeepBelow).not.toHaveBeenCalled();
    });

    it('never clears a flag Drift did not set', () => {
        const marks = createMemoryWindowMarks();
        const w = fakeWin('w');

        new Layering('tiledKeepBelow', marks).assign(w.win, 'floating');

        expect(w.setKeepAbove).not.toHaveBeenCalled();
        expect(w.setKeepBelow).not.toHaveBeenCalled();
    });

    it('lifts keepBelow while a tiled window is fullscreen and restores it after', () => {
        const marks = createMemoryWindowMarks();
        const w = fakeWin('w');
        const layering = new Layering('tiledKeepBelow', marks);
        layering.assign(w.win, 'tiled');

        w.state.fullScreen = true;
        layering.refresh(w.win);
        expect(w.setKeepBelow).toHaveBeenLastCalledWith(false);

        w.state.fullScreen = false;
        layering.refresh(w.win);
        expect(w.setKeepBelow).toHaveBeenLastCalledWith(true);
    });

    it('lifts keepBelow while a tiled window is maximized', () => {
        const marks = createMemoryWindowMarks();
        const w = fakeWin('w');
        const layering = new Layering('tiledKeepBelow', marks);
        layering.assign(w.win, 'tiled');

        layering.setMaximized(w.win, true);
        expect(w.setKeepBelow).toHaveBeenLastCalledWith(false);

        layering.setMaximized(w.win, false);
        expect(w.setKeepBelow).toHaveBeenLastCalledWith(true);
    });

    it('release clears Drift flags and forgets the role', () => {
        const marks = createMemoryWindowMarks();
        const w = fakeWin('w');
        const layering = new Layering('tiledKeepBelow', marks);
        layering.assign(w.win, 'tiled');

        layering.release(w.win);
        layering.refresh(w.win);

        expect(w.setKeepBelow).toHaveBeenLastCalledWith(false);
        expect(w.setKeepBelow).toHaveBeenCalledTimes(2);
        expect(marks.has('w', 'keepBelow')).toBe(false);
    });

    it('clearStale clears marked flags on windows without a role only', () => {
        const marks = createMemoryWindowMarks();
        marks.add('stale', 'keepAbove');
        marks.add('kept', 'keepBelow');
        const stale = fakeWin('stale');
        const kept = fakeWin('kept');
        const layering = new Layering('tiledKeepBelow', marks);
        layering.assign(kept.win, 'tiled');

        layering.clearStale([stale.win, kept.win]);

        expect(stale.setKeepAbove).toHaveBeenCalledWith(false);
        expect(marks.has('stale', 'keepAbove')).toBe(false);
        expect(marks.has('kept', 'keepBelow')).toBe(true);
    });

    it('does not set keepBelow over a keepAbove the user set', () => {
        const marks = createMemoryWindowMarks();
        const w = fakeWin('w');
        w.state.keepAbove = true;

        new Layering('tiledKeepBelow', marks).assign(w.win, 'tiled');

        expect(w.setKeepBelow).not.toHaveBeenCalled();
        expect(marks.has('w', 'keepBelow')).toBe(false);
    });

    it('does not set keepAbove over a keepBelow the user set', () => {
        const marks = createMemoryWindowMarks();
        const w = fakeWin('w');
        w.state.keepBelow = true;

        new Layering('floatingKeepAbove', marks).assign(w.win, 'floating');

        expect(w.setKeepAbove).not.toHaveBeenCalled();
        expect(marks.has('w', 'keepAbove')).toBe(false);
    });

    it('replaces its own keepAbove with keepBelow when a window becomes tiled', () => {
        const marks = createMemoryWindowMarks();
        const w = fakeWin('w');
        const layering = new Layering('floatingKeepAbove', marks);
        layering.assign(w.win, 'floating');

        new Layering('tiledKeepBelow', marks).assign(w.win, 'tiled');

        expect(w.setKeepAbove).toHaveBeenLastCalledWith(false);
        expect(w.state.keepBelow).toBe(true);
        expect(marks.has('w', 'keepBelow')).toBe(true);
        expect(marks.has('w', 'keepAbove')).toBe(false);
    });
});
