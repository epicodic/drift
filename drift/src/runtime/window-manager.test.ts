import { describe, expect, it, vi } from 'vitest';
import type { Settings } from '../config/settings';
import { createMemoryWindowMarks } from '../core/window-marks';
import type { WindowAdapter } from '../kwin/window-adapter';
import type { StripManager } from './strip-manager';
import { WindowManager } from './window-manager';

vi.mock('../debug', () => ({ debug: vi.fn() }));

import { debug } from '../debug';

function fakeStripManager() {
    const owners = new Map<string, string>();
    const tiled = new Set<string>();
    const addTo = vi.fn((activity: string, desktop: string, win: WindowAdapter) => {
        owners.set(win.id, `${activity}|${desktop}`);
        tiled.add(win.id);
    });
    const addFloatingTo = vi.fn((activity: string, desktop: string, win: WindowAdapter) =>
        owners.set(win.id, `${activity}|${desktop}`),
    );
    const remove = vi.fn((win: WindowAdapter) => {
        owners.delete(win.id);
        tiled.delete(win.id);
    });
    const isTiled = vi.fn((id: string) => tiled.has(id));
    const activate = vi.fn();
    const ownerOf = vi.fn((id: string) => owners.get(id) ?? null);
    const applyRuleOverrides = vi.fn();
    const keyOf = (activity: string, desktop: string) => `${activity}|${desktop}`;
    const inSameRow = vi.fn<(a: string, b: string) => boolean>(() => false);
    const manager = {
        addTo,
        addFloatingTo,
        isTiled,
        remove,
        activate,
        ownerOf,
        applyRuleOverrides,
        keyOf,
        inSameRow,
    } as unknown as StripManager;
    return { manager, addTo, addFloatingTo, isTiled, remove, activate, ownerOf, applyRuleOverrides, inSameRow };
}

function fakeSettings(floatingLayering = 0, windowRules = '[]'): Settings {
    return { floatingLayering, windowRules } as unknown as Settings;
}

interface FakeWin {
    win: WindowAdapter;
    setAssignment: (assignment: { activity: string; desktop: string } | null) => void;
    fireActivities: () => void;
    fireDesktops: () => void;
    disconnectActivities: ReturnType<typeof vi.fn>;
    disconnectDesktops: ReturnType<typeof vi.fn>;
    setKeepAbove: ReturnType<typeof vi.fn>;
    setKeepBelow: ReturnType<typeof vi.fn>;
    setFullScreen: (value: boolean) => void;
    fireMaximized: (maximized: boolean) => void;
    /** Simulates KWin's `markAsDeleted()`, which runs before it hands focus to the next window. */
    markDeleted: () => void;
}

function fakeWin(
    id: string,
    options: {
        tileable?: boolean;
        assignment?: { activity: string; desktop: string } | null;
        resourceClass?: string;
        caption?: string;
        screenWidth?: number;
        floatable?: boolean;
    } = {},
): FakeWin {
    let deleted = false;
    let fullScreen = false;
    let fullScreenHandler = (): void => {};
    let maximizedHandler: (maximized: boolean) => void = () => {};
    let assignment = options.assignment === undefined ? { activity: 'a', desktop: 'd1' } : options.assignment;
    let activitiesHandler = (): void => {};
    let desktopsHandler = (): void => {};
    const disconnectActivities = vi.fn();
    const disconnectDesktops = vi.fn();
    const win = {
        id,
        isTileable: () => options.tileable ?? true,
        singleAssignment: () => assignment,
        resourceClass: options.resourceClass ?? 'test-app',
        caption: options.caption ?? 'Test Window',
        screenWidth: () => options.screenWidth ?? 1920,
        onActivitiesChanged: (handler: () => void) => {
            activitiesHandler = handler;
            return disconnectActivities;
        },
        onDesktopsChanged: (handler: () => void) => {
            desktopsHandler = handler;
            return disconnectDesktops;
        },
        setKeepAbove: vi.fn(),
        setKeepBelow: vi.fn(),
        keepAbove: () => false,
        keepBelow: () => false,
        isFullScreen: () => fullScreen,
        isFloatable: () => options.floatable ?? false,
        onFullScreenChanged: (handler: () => void) => {
            fullScreenHandler = handler;
            return () => {};
        },
        onMaximizedAboutToChange: (handler: (maximized: boolean) => void) => {
            maximizedHandler = handler;
            return () => {};
        },
        isDeleted: () => deleted,
    } as unknown as WindowAdapter;
    return {
        win,
        setAssignment: (next) => {
            assignment = next;
        },
        fireActivities: () => activitiesHandler(),
        fireDesktops: () => desktopsHandler(),
        disconnectActivities,
        disconnectDesktops,
        setKeepAbove: win.setKeepAbove as ReturnType<typeof vi.fn>,
        setKeepBelow: win.setKeepBelow as ReturnType<typeof vi.fn>,
        setFullScreen: (value: boolean) => {
            fullScreen = value;
            fullScreenHandler();
        },
        fireMaximized: (maximized: boolean) => maximizedHandler(maximized),
        markDeleted: () => {
            deleted = true;
        },
    };
}

describe('WindowManager', () => {
    it('routes a single-assignment window to its strip', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { assignment: { activity: 'a', desktop: 'd1' } });

        new WindowManager(sm.manager, fakeSettings()).addWindow(win.win);

        expect(sm.addTo).toHaveBeenCalledWith('a', 'd1', win.win);
    });

    it('leaves a sticky window unmanaged', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { assignment: null });

        new WindowManager(sm.manager, fakeSettings()).addWindow(win.win);

        expect(sm.addTo).not.toHaveBeenCalled();
    });

    it('ignores non-tileable windows', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { tileable: false, floatable: false });

        new WindowManager(sm.manager, fakeSettings()).addWindow(win.win);

        expect(sm.addTo).not.toHaveBeenCalled();
    });

    it('moves a managed window when its desktop changes', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { assignment: { activity: 'a', desktop: 'd1' } });
        const manager = new WindowManager(sm.manager, fakeSettings());
        manager.addWindow(win.win);

        win.setAssignment({ activity: 'a', desktop: 'd2' });
        win.fireDesktops();

        expect(sm.remove).toHaveBeenCalledWith(win.win);
        expect(sm.addTo).toHaveBeenLastCalledWith('a', 'd2', win.win);
    });

    it('does nothing when the reassignment key is unchanged', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { assignment: { activity: 'a', desktop: 'd1' } });
        const manager = new WindowManager(sm.manager, fakeSettings());
        manager.addWindow(win.win);
        sm.remove.mockClear();

        win.fireDesktops();

        expect(sm.remove).not.toHaveBeenCalled();
    });

    it('removes a managed window that becomes sticky', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { assignment: { activity: 'a', desktop: 'd1' } });
        const manager = new WindowManager(sm.manager, fakeSettings());
        manager.addWindow(win.win);

        win.setAssignment(null);
        win.fireActivities();

        expect(sm.remove).toHaveBeenCalledWith(win.win);
    });

    it('adds an unmanaged window that becomes single-assignment', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { assignment: null });
        const manager = new WindowManager(sm.manager, fakeSettings());
        manager.addWindow(win.win);

        win.setAssignment({ activity: 'a', desktop: 'd1' });
        win.fireDesktops();

        expect(sm.addTo).toHaveBeenCalledWith('a', 'd1', win.win);
    });

    it('unsubscribes and removes on removeWindow', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { assignment: { activity: 'a', desktop: 'd1' } });
        const manager = new WindowManager(sm.manager, fakeSettings());
        manager.addWindow(win.win);

        manager.removeWindow(win.win);

        expect(win.disconnectActivities).toHaveBeenCalledTimes(1);
        expect(win.disconnectDesktops).toHaveBeenCalledTimes(1);
        expect(sm.remove).toHaveBeenCalledWith(win.win, false);
    });

    it('dispose disconnects every managed window without removing it or touching marks', () => {
        const sm = fakeStripManager();
        const marks = createMemoryWindowMarks();
        const manager = new WindowManager(sm.manager, fakeSettings(), marks);
        const one = fakeWin('w1', { assignment: { activity: 'a', desktop: 'd1' } });
        const two = fakeWin('w2', { assignment: { activity: 'a', desktop: 'd1' } });
        manager.addWindow(one.win);
        manager.addWindow(two.win);
        const markCalls = (['add', 'remove', 'forgetWindow', 'retainOnly', 'batch'] as const).map((name) =>
            vi.spyOn(marks, name),
        );

        expect(manager.dispose()).toBe(2);
        expect(manager.dispose()).toBe(0);

        for (const win of [one, two]) {
            expect(win.disconnectActivities).toHaveBeenCalledTimes(1);
            expect(win.disconnectDesktops).toHaveBeenCalledTimes(1);
        }
        expect(sm.remove).not.toHaveBeenCalled();
        markCalls.forEach((spy) => expect(spy).not.toHaveBeenCalled());
    });

    it('dispose keeps disconnecting the other windows when one disconnect throws', () => {
        const sm = fakeStripManager();
        const manager = new WindowManager(sm.manager, fakeSettings(), createMemoryWindowMarks());
        const one = fakeWin('w1', { assignment: { activity: 'a', desktop: 'd1' } });
        const two = fakeWin('w2', { assignment: { activity: 'a', desktop: 'd1' } });
        manager.addWindow(one.win);
        manager.addWindow(two.win);
        one.disconnectActivities.mockImplementation(() => {
            throw new Error('gone');
        });

        expect(manager.dispose()).toBe(2);
        expect(manager.dispose()).toBe(0);

        expect(two.disconnectActivities).toHaveBeenCalledTimes(1);
        expect(two.disconnectDesktops).toHaveBeenCalledTimes(1);
        expect(one.disconnectActivities).toHaveBeenCalledTimes(1);
        expect(debug).toHaveBeenCalledWith(expect.stringContaining('disconnect failed'));
    });
});

describe('WindowManager.activateWindow', () => {
    it('returns true when the strip manager reports the window as managed', () => {
        const sm = fakeStripManager();
        sm.activate.mockReturnValue(true);
        const manager = new WindowManager(sm.manager, fakeSettings());
        const win = fakeWin('w1');

        expect(manager.activateWindow(win.win)).toBe(true);
        expect(sm.activate).toHaveBeenCalledWith(win.win);
    });

    it('returns false when the strip manager reports the window as unmanaged', () => {
        const sm = fakeStripManager();
        sm.activate.mockReturnValue(false);
        const manager = new WindowManager(sm.manager, fakeSettings());
        const win = fakeWin('w1');

        expect(manager.activateWindow(win.win)).toBe(false);
    });

    it('returns false for a null window without calling the strip manager', () => {
        const sm = fakeStripManager();
        const manager = new WindowManager(sm.manager, fakeSettings());

        expect(manager.activateWindow(null)).toBe(false);
        expect(sm.activate).not.toHaveBeenCalled();
    });
});

// KWin closes a window in this order: markAsDeleted(), then activateNextWindow() — which picks
// the next window from its focus chain across the whole desktop, so possibly one in another row,
// and emits windowActivated for it — and only then windowRemoved (B-18).
describe('WindowManager — closing the active window', () => {
    function closeScenario() {
        const sm = fakeStripManager();
        const manager = new WindowManager(sm.manager, fakeSettings());
        const closing = fakeWin('closing');
        const next = fakeWin('next');
        manager.addWindow(closing.win);
        manager.addWindow(next.win);
        manager.activateWindow(closing.win);
        sm.activate.mockClear();
        return { sm, manager, closing, next };
    }

    it("does not follow KWin's hand-off of focus to a window in another row", () => {
        const { sm, manager, closing, next } = closeScenario();

        closing.markDeleted();
        const managed = manager.activateWindow(next.win);

        expect(sm.activate).not.toHaveBeenCalled();
        expect(managed).toBe(false);
    });

    it("follows KWin's hand-off of focus to a window in the same row", () => {
        const { sm, manager, closing, next } = closeScenario();
        sm.inSameRow.mockImplementation((a, b) => a === 'closing' && b === 'next');
        sm.activate.mockReturnValue(true);

        closing.markDeleted();
        const managed = manager.activateWindow(next.win);

        expect(sm.activate).toHaveBeenCalledWith(next.win);
        expect(managed).toBe(true);
    });

    it("leaves KWin's same-row choice in place when the closed window is removed", () => {
        const { sm, manager, closing, next } = closeScenario();
        sm.inSameRow.mockImplementation((a, b) => a === 'closing' && b === 'next');

        closing.markDeleted();
        manager.activateWindow(next.win);
        manager.removeWindow(closing.win);

        expect(sm.remove).toHaveBeenCalledWith(closing.win, false);
    });

    it("refocuses the closed window's row when the active window is removed", () => {
        const { sm, manager, closing, next } = closeScenario();

        closing.markDeleted();
        manager.activateWindow(next.win);
        manager.removeWindow(closing.win);

        expect(sm.remove).toHaveBeenCalledWith(closing.win, true);
    });

    it("refocuses the closed window's row when KWin found no window to hand focus to", () => {
        const { sm, manager, closing } = closeScenario();

        closing.markDeleted();
        manager.activateWindow(null);
        manager.removeWindow(closing.win);

        expect(sm.remove).toHaveBeenCalledWith(closing.win, true);
    });

    it('does not refocus any row when a window that was not active closes', () => {
        const { sm, manager, closing, next } = closeScenario();
        manager.activateWindow(next.win);

        closing.markDeleted();
        manager.removeWindow(closing.win);

        expect(sm.remove).toHaveBeenCalledWith(closing.win, false);
    });

    it('follows activations normally again once the closed window is gone', () => {
        const { sm, manager, closing, next } = closeScenario();
        closing.markDeleted();
        manager.activateWindow(next.win);
        manager.removeWindow(closing.win);

        manager.activateWindow(next.win);

        expect(sm.activate).toHaveBeenCalledWith(next.win);
    });

    it('still follows the hand-off when the closing active window is not tiled (e.g. undocked)', () => {
        const sm = fakeStripManager();
        const manager = new WindowManager(sm.manager, fakeSettings());
        const floating = fakeWin('floating', { tileable: false });
        const next = fakeWin('next');
        manager.addWindow(next.win);
        manager.activateWindow(floating.win);

        floating.markDeleted();
        manager.activateWindow(next.win);

        expect(sm.activate).toHaveBeenCalledWith(next.win);
    });

    describe('with a free-floating dialog', () => {
        function dialogScenario() {
            const sm = fakeStripManager();
            const manager = new WindowManager(sm.manager, fakeSettings());
            const dialog = fakeWin('dialog', { tileable: false, floatable: true });
            const next = fakeWin('next');
            manager.addWindow(dialog.win);
            manager.addWindow(next.win);
            manager.activateWindow(dialog.win);
            sm.activate.mockClear();
            return { sm, manager, dialog, next };
        }

        it('does not follow the hand-off to a window in another row and refocuses the row on removal', () => {
            const { sm, manager, dialog, next } = dialogScenario();

            dialog.markDeleted();
            const managed = manager.activateWindow(next.win);
            manager.removeWindow(dialog.win);

            expect(managed).toBe(false);
            expect(sm.activate).not.toHaveBeenCalled();
            expect(sm.remove).toHaveBeenCalledWith(dialog.win, true);
        });

        it('follows the hand-off to the next window in the same row', () => {
            const { sm, manager, dialog, next } = dialogScenario();
            sm.inSameRow.mockImplementation((a, b) => a === 'dialog' && b === 'next');
            sm.activate.mockReturnValue(true);

            dialog.markDeleted();
            const managed = manager.activateWindow(next.win);

            expect(sm.activate).toHaveBeenCalledWith(next.win);
            expect(managed).toBe(true);
        });
    });
});

describe('WindowManager.toggleFloating', () => {
    it('does nothing for a null window', () => {
        const sm = fakeStripManager();
        const manager = new WindowManager(sm.manager, fakeSettings());

        manager.toggleFloating(null);

        expect(sm.remove).not.toHaveBeenCalled();
        expect(sm.addTo).not.toHaveBeenCalled();
    });

    it('does nothing for a window Drift does not manage', () => {
        const sm = fakeStripManager();
        const manager = new WindowManager(sm.manager, fakeSettings());
        const win = fakeWin('w1');

        manager.toggleFloating(win.win);

        expect(sm.remove).not.toHaveBeenCalled();
        expect(win.setKeepAbove).not.toHaveBeenCalled();
    });

    it('undocks a docked window: removes it from its strip and keeps it above under floatingKeepAbove', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1');
        const wm = new WindowManager(sm.manager, fakeSettings(1));
        wm.addWindow(win.win);

        wm.toggleFloating(win.win);

        expect(sm.remove).toHaveBeenCalledWith(win.win);
        expect(win.setKeepAbove).toHaveBeenCalledWith(true);
    });

    it('keeps tiled windows below and leaves an undocked one in the normal layer under tiledKeepBelow', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1');
        const wm = new WindowManager(sm.manager, fakeSettings(0));
        wm.addWindow(win.win);
        expect(win.setKeepBelow).toHaveBeenLastCalledWith(true);

        wm.toggleFloating(win.win);

        expect(win.setKeepBelow).toHaveBeenLastCalledWith(false);
        expect(win.setKeepAbove).not.toHaveBeenCalled();
    });

    it('redocks a floating window: re-adds it via its current assignment and clears keepAbove', () => {
        const sm = fakeStripManager();
        const manager = new WindowManager(sm.manager, fakeSettings(1));
        const win = fakeWin('w1', { assignment: { activity: 'a', desktop: 'd1' } });
        manager.addWindow(win.win);
        manager.toggleFloating(win.win); // dock -> undock
        sm.remove.mockClear();
        sm.addTo.mockClear();
        win.setKeepAbove.mockClear();

        win.setAssignment({ activity: 'a', desktop: 'd2' }); // moved activity while floating
        manager.toggleFloating(win.win); // undock -> dock

        expect(sm.addTo).toHaveBeenCalledWith('a', 'd2', win.win);
        expect(win.setKeepAbove).toHaveBeenCalledWith(false);
    });

    it('releases a floating window redocked without a single assignment', () => {
        const sm = fakeStripManager();
        const manager = new WindowManager(sm.manager, fakeSettings(1));
        const win = fakeWin('w1', { assignment: { activity: 'a', desktop: 'd1' } });
        manager.addWindow(win.win);
        manager.toggleFloating(win.win);
        expect(win.setKeepAbove).toHaveBeenLastCalledWith(true);

        win.setAssignment(null);
        manager.toggleFloating(win.win);

        expect(win.setKeepAbove).toHaveBeenLastCalledWith(false);
    });

    it('re-tags a tile as tiled when it returns to a single desktop', () => {
        const sm = fakeStripManager();
        const manager = new WindowManager(sm.manager, fakeSettings(0));
        const win = fakeWin('w1', { assignment: { activity: 'a', desktop: 'd1' } });
        manager.addWindow(win.win);

        win.setAssignment(null);
        win.fireDesktops();
        expect(win.setKeepBelow).toHaveBeenLastCalledWith(false);

        win.setAssignment({ activity: 'a', desktop: 'd2' });
        win.fireDesktops();

        expect(win.setKeepBelow).toHaveBeenLastCalledWith(true);
    });

    it('leaves a real window close cleaning up floating state (no stale redock)', () => {
        const sm = fakeStripManager();
        const manager = new WindowManager(sm.manager, fakeSettings());
        const win = fakeWin('w1', { assignment: { activity: 'a', desktop: 'd1' } });
        manager.addWindow(win.win);
        manager.toggleFloating(win.win); // dock -> undock
        manager.removeWindow(win.win); // real close while floating
        sm.addTo.mockClear();

        manager.toggleFloating(win.win); // should be a no-op now, not a redock

        expect(sm.addTo).not.toHaveBeenCalled();
    });

    it('keeps an undocked window floating, never tiling it, when its desktop changes on its own', () => {
        const sm = fakeStripManager();
        const manager = new WindowManager(sm.manager, fakeSettings());
        const win = fakeWin('w1', { assignment: { activity: 'a', desktop: 'd1' } });
        manager.addWindow(win.win);
        manager.toggleFloating(win.win); // dock -> undock
        sm.remove.mockClear();
        sm.addTo.mockClear();

        win.setAssignment({ activity: 'a', desktop: 'd2' });
        win.fireDesktops();

        expect(sm.addTo).not.toHaveBeenCalled();
        expect(sm.addFloatingTo).toHaveBeenLastCalledWith('a', 'd2', win.win);
    });
});

describe('WindowManager — window rules', () => {
    it('floats a window matched by a float:true rule instead of tiling it', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { resourceClass: 'firefox' });
        const settings = fakeSettings(1, '[{"class":"firefox","float":true}]');

        new WindowManager(sm.manager, settings).addWindow(win.win);

        expect(sm.addTo).not.toHaveBeenCalled();
        expect(win.setKeepAbove).toHaveBeenCalledWith(true);
    });

    it('does not set keepAbove for a floated rule window under tiledKeepBelow', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { resourceClass: 'firefox' });
        const settings = fakeSettings(0, '[{"class":"firefox","float":true}]');

        new WindowManager(sm.manager, settings).addWindow(win.win);

        expect(win.setKeepAbove).not.toHaveBeenCalled();
        expect(win.setKeepBelow).not.toHaveBeenCalled();
    });

    it('resizes a newly tiled window via a matched width rule', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { resourceClass: 'slack' });
        const settings = fakeSettings(1, '[{"class":"slack","width":900}]');

        new WindowManager(sm.manager, settings).addWindow(win.win);

        expect(sm.addTo).toHaveBeenCalledWith('a', 'd1', win.win);
        expect(sm.applyRuleOverrides).toHaveBeenCalledWith(win.win, { width: 900 });
    });

    it("resolves a percentage width against the window's current screen width", () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { resourceClass: 'slack', screenWidth: 1920 });
        const settings = fakeSettings(1, '[{"class":"slack","width":"50%"}]');

        new WindowManager(sm.manager, settings).addWindow(win.win);

        expect(sm.applyRuleOverrides).toHaveBeenCalledWith(win.win, { width: 960 });
    });

    it('applies an align rule via the strip manager', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { resourceClass: 'code' });
        const settings = fakeSettings(1, '[{"class":"code","align":"left"}]');

        new WindowManager(sm.manager, settings).addWindow(win.win);

        expect(sm.applyRuleOverrides).toHaveBeenCalledWith(win.win, { align: 'left' });
    });

    it('combines width and align overrides from the same rule into one call', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { resourceClass: 'code' });
        const settings = fakeSettings(1, '[{"class":"code","width":900,"align":"left"}]');

        new WindowManager(sm.manager, settings).addWindow(win.win);

        expect(sm.applyRuleOverrides).toHaveBeenCalledWith(win.win, { width: 900, align: 'left' });
    });

    it('does not call applyRuleOverrides when the matched rule sets neither width nor align', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { resourceClass: 'firefox' });
        const settings = fakeSettings(1, '[{"class":"firefox"}]');

        new WindowManager(sm.manager, settings).addWindow(win.win);

        expect(sm.applyRuleOverrides).not.toHaveBeenCalled();
    });

    it('logs a debug message when a matched rule sets screen, without moving anything', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { resourceClass: 'steam' });
        const settings = fakeSettings(1, '[{"class":"steam","screen":1}]');

        new WindowManager(sm.manager, settings).addWindow(win.win);

        expect(sm.addTo).toHaveBeenCalledWith('a', 'd1', win.win);
        expect(debug).toHaveBeenCalledWith(expect.stringContaining('screen'));
        expect(debug).toHaveBeenCalledWith(expect.stringContaining('win=w1 class=steam title="Test Window"'));
    });

    it('still logs the screen debug message when the same rule also floats the window', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { resourceClass: 'steam' });
        const settings = fakeSettings(1, '[{"class":"steam","float":true,"screen":1}]');

        new WindowManager(sm.manager, settings).addWindow(win.win);

        expect(sm.addTo).not.toHaveBeenCalled();
        expect(debug).toHaveBeenCalledWith(expect.stringContaining('screen'));
    });

    it('never applies width/align overrides to a window floated by the same rule', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { resourceClass: 'steam' });
        const settings = fakeSettings(1, '[{"class":"steam","float":true,"width":900,"align":"left"}]');

        new WindowManager(sm.manager, settings).addWindow(win.win);

        expect(sm.applyRuleOverrides).not.toHaveBeenCalled();
    });

    it('leaves an unmatched window untouched', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { resourceClass: 'other-app' });
        const settings = fakeSettings(1, '[{"class":"firefox","float":true}]');

        new WindowManager(sm.manager, settings).addWindow(win.win);

        expect(sm.addTo).toHaveBeenCalledWith('a', 'd1', win.win);
        expect(win.setKeepAbove).not.toHaveBeenCalled();
        expect(sm.applyRuleOverrides).not.toHaveBeenCalled();
    });

    it('logs parse warnings via debug at construction', () => {
        const sm = fakeStripManager();
        const settings = fakeSettings(1, 'not json');

        new WindowManager(sm.manager, settings);

        expect(debug).toHaveBeenCalledWith(expect.stringContaining('invalid JSON'));
    });
});

describe('WindowManager undock marks', () => {
    it('marks a window the user undocks and unmarks it on redock', () => {
        const sm = fakeStripManager();
        const marks = createMemoryWindowMarks();
        const wm = new WindowManager(sm.manager, fakeSettings(), marks);
        const { win } = fakeWin('w1');
        wm.addWindow(win);

        wm.toggleFloating(win);
        expect(marks.has('w1', 'undocked')).toBe(true);

        wm.toggleFloating(win);
        expect(marks.has('w1', 'undocked')).toBe(false);
    });

    it('marks the undock under either layering', () => {
        const sm = fakeStripManager();
        const marks = createMemoryWindowMarks();
        const wm = new WindowManager(sm.manager, fakeSettings(0), marks);
        const { win } = fakeWin('w1');
        wm.addWindow(win);

        wm.toggleFloating(win);

        expect(marks.has('w1', 'undocked')).toBe(true);
    });

    it('lifts keepBelow from a tiled window while it is fullscreen or maximized', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1');
        new WindowManager(sm.manager, fakeSettings(0)).addWindow(win.win);

        win.setFullScreen(true);
        expect(win.setKeepBelow).toHaveBeenLastCalledWith(false);
        win.setFullScreen(false);
        expect(win.setKeepBelow).toHaveBeenLastCalledWith(true);

        win.fireMaximized(true);
        expect(win.setKeepBelow).toHaveBeenLastCalledWith(false);
    });

    it('clears keepBelow when a tiled window moves onto every desktop', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1');
        new WindowManager(sm.manager, fakeSettings(0)).addWindow(win.win);

        win.setAssignment(null);
        win.fireDesktops();

        expect(win.setKeepBelow).toHaveBeenLastCalledWith(false);
    });

    it('does not mark a window floated by a rule', () => {
        const sm = fakeStripManager();
        const marks = createMemoryWindowMarks();
        const wm = new WindowManager(sm.manager, fakeSettings(1, '[{"class":"floaty","float":true}]'), marks);
        const { win } = fakeWin('w1', { resourceClass: 'floaty' });

        wm.addWindow(win);

        expect(marks.has('w1', 'undocked')).toBe(false);
    });

    it('forgets both marks when a window closes, managed or not', () => {
        const sm = fakeStripManager();
        const marks = createMemoryWindowMarks();
        const wm = new WindowManager(sm.manager, fakeSettings(), marks);
        const managed = fakeWin('w1').win;
        wm.addWindow(managed);
        marks.add('w1', 'skipTaskbar');
        marks.add('w1', 'undocked');
        marks.add('w2', 'skipTaskbar');

        wm.removeWindow(managed);
        wm.removeWindow(fakeWin('w2', { tileable: false }).win);

        expect(marks.has('w1', 'skipTaskbar')).toBe(false);
        expect(marks.has('w1', 'undocked')).toBe(false);
        expect(marks.has('w2', 'skipTaskbar')).toBe(false);
    });
});

describe('WindowManager adoption admission', () => {
    it('ignores a window that is not tileable', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { tileable: false });

        expect(new WindowManager(sm.manager, fakeSettings()).admitForAdoption(win.win)).toEqual({ kind: 'ignored' });
    });

    it('reports a tile candidate with its assignment and rule, without placing it', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { resourceClass: 'slack' });
        const wm = new WindowManager(sm.manager, fakeSettings(1, '[{"class":"slack","width":900}]'));

        const admission = wm.admitForAdoption(win.win);

        expect(admission.kind).toBe('tile');
        if (admission.kind === 'tile') {
            expect(admission.assignment).toEqual({ activity: 'a', desktop: 'd1' });
            expect(admission.rule?.width).toBe(900);
        }
        expect(sm.addTo).not.toHaveBeenCalled();
        expect(sm.applyRuleOverrides).not.toHaveBeenCalled();
    });

    it('reports an unassigned window and keeps it managed for a later assignment', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { assignment: null });
        const wm = new WindowManager(sm.manager, fakeSettings());

        expect(wm.admitForAdoption(win.win)).toEqual({ kind: 'unassigned' });
        win.setAssignment({ activity: 'a', desktop: 'd2' });
        win.fireDesktops();
        expect(sm.addTo).toHaveBeenCalledWith('a', 'd2', win.win);
    });

    it('floats a window matched by a float rule, without a mark', () => {
        const sm = fakeStripManager();
        const marks = createMemoryWindowMarks();
        const win = fakeWin('w1', { resourceClass: 'floaty' });
        const wm = new WindowManager(sm.manager, fakeSettings(1, '[{"class":"floaty","float":true}]'), marks);

        expect(wm.admitForAdoption(win.win)).toEqual({ kind: 'float', assignment: { activity: 'a', desktop: 'd1' } });
        expect(win.setKeepAbove).toHaveBeenCalledWith(true);
        expect(marks.has('w1', 'undocked')).toBe(false);
        expect(sm.addTo).not.toHaveBeenCalled();
    });

    it('manages an admitted window once: a later addWindow is a no-op', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1');
        const wm = new WindowManager(sm.manager, fakeSettings());

        wm.admitForAdoption(win.win);
        wm.addWindow(win.win);

        expect(sm.addTo).not.toHaveBeenCalled();
    });

    it('registers a marked undocked window without touching keepAbove, and redocks it on toggle', () => {
        const sm = fakeStripManager();
        const marks = createMemoryWindowMarks();
        marks.add('w1', 'undocked');
        const win = fakeWin('w1');
        const wm = new WindowManager(sm.manager, fakeSettings(), marks);

        expect(wm.adoptUndocked(win.win)).toEqual({
            kind: 'float',
            assignment: { activity: 'a', desktop: 'd1' },
        });
        expect(win.setKeepAbove).not.toHaveBeenCalled();
        expect(sm.addTo).not.toHaveBeenCalled();
        expect(marks.has('w1', 'undocked')).toBe(true);

        wm.addWindow(win.win);
        expect(sm.addTo).not.toHaveBeenCalled();

        wm.toggleFloating(win.win);
        expect(sm.addTo).toHaveBeenCalledWith('a', 'd1', win.win);
        expect(win.setKeepBelow).toHaveBeenCalledWith(true);
        expect(win.setKeepAbove).not.toHaveBeenCalled();
        expect(marks.has('w1', 'undocked')).toBe(false);
    });

    it('does not register an undocked window that is not tileable', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { tileable: false });

        expect(new WindowManager(sm.manager, fakeSettings()).adoptUndocked(win.win)).toEqual({
            kind: 'ignored',
        });
    });
});

describe('WindowManager free-floating windows', () => {
    it('adds an untileable floatable window to its row in the floating layer', () => {
        const sm = fakeStripManager();
        const win = fakeWin('dlg', { tileable: false, floatable: true });

        new WindowManager(sm.manager, fakeSettings(1)).addWindow(win.win);

        expect(sm.addFloatingTo).toHaveBeenCalledWith('a', 'd1', win.win);
        expect(sm.addTo).not.toHaveBeenCalled();
        expect(win.setKeepAbove).toHaveBeenCalledWith(true);
    });

    it('still ignores an untileable window that is not floatable', () => {
        const sm = fakeStripManager();
        const win = fakeWin('osd', { tileable: false, floatable: false });

        new WindowManager(sm.manager, fakeSettings()).addWindow(win.win);

        expect(sm.addFloatingTo).not.toHaveBeenCalled();
    });

    it('adds a rule-floated window to its row', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1', { resourceClass: 'pavucontrol' });
        const rules = JSON.stringify([{ class: 'pavucontrol', float: true }]);

        new WindowManager(sm.manager, fakeSettings(0, rules)).addWindow(win.win);

        expect(sm.addFloatingTo).toHaveBeenCalledWith('a', 'd1', win.win);
    });

    it('undock moves a tiled window into its row as floating; redock tiles it again', () => {
        const sm = fakeStripManager();
        const win = fakeWin('w1');
        const wm = new WindowManager(sm.manager, fakeSettings());
        wm.addWindow(win.win);

        wm.toggleFloating(win.win);
        expect(sm.addFloatingTo).toHaveBeenCalledWith('a', 'd1', win.win);

        wm.toggleFloating(win.win);
        expect(sm.remove).toHaveBeenCalledTimes(2);
        expect(sm.addTo).toHaveBeenCalledTimes(2);
    });

    it('does not undock an untileable floating window', () => {
        const sm = fakeStripManager();
        const win = fakeWin('dlg', { tileable: false, floatable: true });
        const wm = new WindowManager(sm.manager, fakeSettings());
        wm.addWindow(win.win);

        wm.toggleFloating(win.win);

        expect(sm.remove).not.toHaveBeenCalled();
    });

    it('moves a floating window to the stack of its new desktop', () => {
        const sm = fakeStripManager();
        const win = fakeWin('dlg', { tileable: false, floatable: true });
        new WindowManager(sm.manager, fakeSettings()).addWindow(win.win);

        win.setAssignment({ activity: 'a', desktop: 'd2' });
        win.fireDesktops();

        expect(sm.remove).toHaveBeenCalledWith(win.win);
        expect(sm.addFloatingTo).toHaveBeenLastCalledWith('a', 'd2', win.win);
    });

    it('releases a floating window that lands on every desktop', () => {
        const sm = fakeStripManager();
        const win = fakeWin('dlg', { tileable: false, floatable: true });
        new WindowManager(sm.manager, fakeSettings(1)).addWindow(win.win);

        win.setAssignment(null);
        win.fireDesktops();

        expect(sm.remove).toHaveBeenCalledWith(win.win);
        expect(win.setKeepAbove).toHaveBeenLastCalledWith(false);
    });
});
