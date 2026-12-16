import { describe, expect, it, vi } from 'vitest';
import type { Settings } from '../config/settings';
import type { Rect } from '../core/coordinates';
import { createMemoryWindowMarks, type WindowMarks } from '../core/window-marks';
import type { WindowAdapter } from '../kwin/window-adapter';
import { adoptRunningWindows } from './adopt-windows';
import type { AdoptionBuildStack } from './adoption-build';
import type { StripManager } from './strip-manager';
import { WindowManager } from './window-manager';

vi.mock('../debug', () => ({ debug: vi.fn() }));

import { debug } from '../debug';

const AREA: Rect = { x: 0, y: 0, width: 1280, height: 1000 };

interface TestWin {
    win: WindowAdapter;
    setSkipTaskbar: ReturnType<typeof vi.fn>;
    setKeepAbove: ReturnType<typeof vi.fn>;
    setKeepBelow: ReturnType<typeof vi.fn>;
    setFrameGeometry: ReturnType<typeof vi.fn>;
    activate: ReturnType<typeof vi.fn>;
}

function testWin(
    id: string,
    options: {
        frame?: Rect;
        skipTaskbar?: boolean;
        tileable?: boolean;
        assignment?: { activity: string; desktop: string } | null;
        resourceClass?: string;
        keepAbove?: boolean;
        floatable?: boolean;
    } = {},
): TestWin {
    let skipTaskbar = options.skipTaskbar ?? false;
    const setSkipTaskbar = vi.fn((value: boolean) => {
        skipTaskbar = value;
    });
    const setKeepAbove = vi.fn();
    const setKeepBelow = vi.fn();
    const setFrameGeometry = vi.fn();
    const activate = vi.fn();
    const assignment = options.assignment === undefined ? { activity: 'a', desktop: 'd1' } : options.assignment;
    const win = {
        id,
        caption: id,
        resourceClass: options.resourceClass ?? 'app',
        keepAbove: () => options.keepAbove ?? false,
        keepBelow: () => false,
        isTileable: () => (options.tileable ?? true) && !skipTaskbar,
        singleAssignment: () => assignment,
        frameGeometry: () => options.frame ?? { x: 0, y: 0, width: 400, height: 1000 },
        isMinimized: () => false,
        screenWidth: () => 1920,
        onActivitiesChanged: () => () => {},
        onDesktopsChanged: () => () => {},
        setSkipTaskbar,
        setKeepAbove,
        setKeepBelow,
        isFullScreen: () => false,
        isFloatable: () => options.floatable ?? false,
        onFullScreenChanged: () => () => {},
        onMaximizedAboutToChange: () => () => {},
        setFrameGeometry,
        activate,
    } as unknown as WindowAdapter;
    return { win, setSkipTaskbar, setKeepAbove, setKeepBelow, setFrameGeometry, activate };
}

function setup(
    wins: TestWin[],
    options: { active?: TestWin | undefined; windowRules?: string; marks?: WindowMarks } = {},
) {
    const marks = options.marks ?? createMemoryWindowMarks();
    const adopt = vi.fn<(stacks: readonly AdoptionBuildStack[]) => { written: number; inPlace: number }>(() => ({
        written: 0,
        inPlace: 0,
    }));
    const addTo = vi.fn();
    const stripManager = {
        adopt,
        addTo,
        ownerOf: () => null,
        remove: vi.fn(),
        applyRuleOverrides: vi.fn(),
    } as unknown as StripManager;
    const settings = { floatingLayering: 0, windowRules: options.windowRules ?? '[]' } as unknown as Settings;
    const windowManager = new WindowManager(stripManager, settings, marks);
    const clearActiveWindow = vi.fn();
    const workspace = {
        windowList: () => wins.map((entry) => entry.win),
        activeWindow: () => options.active?.win ?? null,
        clearActiveWindow,
    };
    const run = (): void => adoptRunningWindows({ workspace, windowManager, stripManager, marks, area: AREA });
    const built = (): AdoptionBuildStack[] => adopt.mock.calls[0]?.[0]?.slice() ?? [];
    const builtIds = (): string[] =>
        built().flatMap((stack) =>
            stack.rows.flatMap((row) => row.columns.flatMap((column) => column.tiles.map((tile) => tile.win.id))),
        );
    const builtFloating = (): [string, number, Rect][] =>
        built().flatMap((stack) =>
            stack.rows.flatMap((row) =>
                row.floating.map((entry) => [entry.win.id, row.index, entry.resting] as [string, number, Rect]),
            ),
        );
    return { run, built, builtIds, builtFloating, adopt, addTo, marks, windowManager, clearActiveWindow };
}

describe('adoptRunningWindows', () => {
    it('adopts windows of two desktops into two stacks', () => {
        const w1 = testWin('w1');
        const w2 = testWin('w2', { assignment: { activity: 'a', desktop: 'd2' } });
        const t = setup([w1, w2]);

        t.run();

        expect(t.adopt).toHaveBeenCalledTimes(1);
        expect(
            t
                .built()
                .map((stack) => stack.desktop)
                .sort(),
        ).toEqual(['d1', 'd2']);
        expect(t.builtIds().sort()).toEqual(['w1', 'w2']);
    });

    it('repairs a hidden-row window before classifying it and adopts it in its row', () => {
        const marks = createMemoryWindowMarks();
        marks.add('w2', 'skipTaskbar');
        const w1 = testWin('w1');
        const w2 = testWin('w2', { skipTaskbar: true, frame: { x: 0, y: 1000, width: 400, height: 1000 } });
        const t = setup([w1, w2], { marks });

        t.run();

        expect(w2.setSkipTaskbar).toHaveBeenCalledWith(false);
        expect(marks.has('w2', 'skipTaskbar')).toBe(false);
        expect(t.built()[0].rows.map((row) => row.index)).toEqual([0, 1]);
        expect(t.builtIds()).toContain('w2');
    });

    it('leaves an app-set skipTaskbar window alone and unmanaged', () => {
        const w1 = testWin('w1', { skipTaskbar: true });
        const t = setup([w1]);

        t.run();

        expect(w1.setSkipTaskbar).not.toHaveBeenCalled();
        expect(t.builtIds()).toEqual([]);
    });

    it('drops marks of windows that no longer exist', () => {
        const marks = createMemoryWindowMarks();
        marks.add('gone', 'skipTaskbar');
        marks.add('gone2', 'undocked');
        const t = setup([testWin('w1')], { marks });

        t.run();

        expect(marks.has('gone', 'skipTaskbar')).toBe(false);
        expect(marks.has('gone2', 'undocked')).toBe(false);
    });

    it('keeps a marked undocked window floating with keepAbove untouched, redockable by the toggle', () => {
        const marks = createMemoryWindowMarks();
        marks.add('w3', 'undocked');
        const w3 = testWin('w3', { keepAbove: true });
        const t = setup([testWin('w1'), w3], { marks });

        t.run();

        expect(t.builtIds()).not.toContain('w3');
        expect(w3.setKeepAbove).not.toHaveBeenCalled();
        expect(w3.setFrameGeometry).not.toHaveBeenCalled();
        expect(marks.has('w3', 'undocked')).toBe(true);

        t.windowManager.toggleFloating(w3.win);
        expect(t.addTo).toHaveBeenCalledWith('a', 'd1', w3.win);
        expect(w3.setKeepBelow).not.toHaveBeenCalled();
        expect(w3.setKeepAbove).not.toHaveBeenCalled();
        expect(marks.has('w3', 'undocked')).toBe(false);
    });

    it('adopts an untileable floatable window into the row band of its geometry with a band-0 resting rect', () => {
        const t1 = testWin('t1');
        const dlg = testWin('dlg', {
            tileable: false,
            floatable: true,
            frame: { x: 100, y: 1100, width: 400, height: 300 },
        });
        const t = setup([t1, dlg]);

        t.run();

        expect(t.builtFloating()).toEqual([['dlg', 1, { x: 100, y: 100, width: 400, height: 300 }]]);
        expect(t.builtIds()).toEqual(['t1']);
    });

    it('adopts an undock-marked window as floating in its row', () => {
        const marks = createMemoryWindowMarks();
        marks.add('u', 'undocked');
        const u = testWin('u', { frame: { x: 0, y: 0, width: 400, height: 300 } });
        const t = setup([u], { marks });

        t.run();

        expect(t.builtFloating()).toEqual([['u', 0, { x: 0, y: 0, width: 400, height: 300 }]]);
    });

    it('adopts an undock-marked window that is no longer tileable as floating when it is floatable, and drops the mark', () => {
        const marks = createMemoryWindowMarks();
        marks.add('u', 'undocked');
        const u = testWin('u', {
            tileable: false,
            floatable: true,
            frame: { x: 10, y: 1020, width: 400, height: 300 },
        });
        const t = setup([u], { marks });

        t.run();

        expect(t.builtFloating()).toEqual([['u', 1, { x: 10, y: 20, width: 400, height: 300 }]]);
        expect(marks.has('u', 'undocked')).toBe(false);
    });

    it('clears a stale keepAbove mark on a window that is no longer managed', () => {
        const marks = createMemoryWindowMarks();
        marks.add('gone', 'keepAbove');
        const gone = testWin('gone', { tileable: false, floatable: false });
        const t = setup([gone], { marks });

        t.run();

        expect(gone.setKeepAbove).toHaveBeenCalledWith(false);
        expect(marks.has('gone', 'keepAbove')).toBe(false);
    });

    it('keeps keepBelow on an adopted tile without rewriting it', () => {
        const marks = createMemoryWindowMarks();
        marks.add('t1', 'keepBelow');
        const t1 = testWin('t1');
        const t = setup([t1], { marks });

        t.run();

        expect(marks.has('t1', 'keepBelow')).toBe(true);
        expect(t1.setKeepBelow).not.toHaveBeenCalled();
    });

    it('gives the undocked mark precedence over a float rule', () => {
        const marks = createMemoryWindowMarks();
        marks.add('w1', 'undocked');
        const w1 = testWin('w1', { resourceClass: 'floaty' });
        const t = setup([w1], { marks, windowRules: '[{"class":"floaty","float":true}]' });

        t.run();

        expect(w1.setKeepAbove).not.toHaveBeenCalled();
        expect(marks.has('w1', 'undocked')).toBe(true);
    });

    it('floats a window matched by a float rule as on open, without a mark', () => {
        const w1 = testWin('w1', { resourceClass: 'floaty' });
        const t = setup([w1], { windowRules: '[{"class":"floaty","float":true}]' });

        t.run();

        expect(t.builtIds()).toEqual([]);
        expect(w1.setKeepAbove).not.toHaveBeenCalled();
        expect(t.marks.has('w1', 'undocked')).toBe(false);
    });

    it('adopts a user keep-above window without a mark as a tile', () => {
        const t = setup([testWin('w1', { keepAbove: true })]);

        t.run();

        expect(t.builtIds()).toEqual(['w1']);
    });

    it('leaves ineligible and multi-desktop windows unmanaged', () => {
        const transient = testWin('t', { tileable: false });
        const sticky = testWin('s', { assignment: null });
        const t = setup([transient, sticky]);

        t.run();
        t.windowManager.addWindow(sticky.win);

        expect(t.builtIds()).toEqual([]);
        expect(t.addTo).not.toHaveBeenCalled();
    });

    it('manages an enumerated window once when windowAdded reports it again', () => {
        const w1 = testWin('w1');
        const t = setup([w1]);

        t.run();
        t.windowManager.addWindow(w1.win);

        expect(t.addTo).not.toHaveBeenCalled();
    });

    it("makes the active window's row active and focuses it, without activating anything", () => {
        const w1 = testWin('w1');
        const w2 = testWin('w2', { frame: { x: 0, y: 1000, width: 400, height: 1000 } });
        const t = setup([w1, w2], { active: w2 });

        t.run();

        const [stack] = t.built();
        expect(stack.activeRow).toBe(1);
        expect(stack.rows.find((row) => row.index === 1)?.focusWindowId).toBe('w2');
        expect(stack.rows.find((row) => row.index === 0)?.focusWindowId).toBeNull();
        expect(w1.activate).not.toHaveBeenCalled();
        expect(w2.activate).not.toHaveBeenCalled();
        expect(t.clearActiveWindow).not.toHaveBeenCalled();
    });

    it('keeps the on-screen row active when the active window is unmanaged or absent', () => {
        const w1 = testWin('w1', { frame: { x: 0, y: 1000, width: 400, height: 1000 } });
        const unmanaged = testWin('u', { tileable: false });
        for (const active of [unmanaged, undefined]) {
            const t = setup([w1, unmanaged], { active });

            t.run();

            const [stack] = t.built();
            expect(stack.activeRow).toBe(0);
            expect(stack.rows.every((row) => row.focusWindowId === null)).toBe(true);
            expect(unmanaged.activate).not.toHaveBeenCalled();
            expect(t.clearActiveWindow).not.toHaveBeenCalled();
        }
    });

    it('applies a width rule over the inferred width and carries an align rule to the column', () => {
        const slack = testWin('slack', { resourceClass: 'slack' });
        const code = testWin('code', { resourceClass: 'code', frame: { x: 500, y: 0, width: 400, height: 1000 } });
        const t = setup([slack, code], {
            windowRules: '[{"class":"slack","width":900},{"class":"code","align":"left"}]',
        });

        t.run();

        const columns = t.built()[0].rows[0].columns;
        expect(columns.find((column) => column.tiles[0].win.id === 'slack')?.width).toBe(900);
        expect(columns.find((column) => column.tiles[0].win.id === 'code')?.align).toBe('left');
    });

    it('does all mark changes in one batch', () => {
        const inner = createMemoryWindowMarks();
        inner.add('w1', 'skipTaskbar');
        let batches = 0;
        const marks: WindowMarks = {
            ...inner,
            batch: (run) => {
                batches++;
                inner.batch(run);
            },
        };
        const t = setup([testWin('w1', { skipTaskbar: true })], { marks });

        t.run();

        expect(batches).toBe(1);
    });

    it('builds nothing when the window list is empty', () => {
        const t = setup([]);

        t.run();

        expect(t.built()).toEqual([]);
    });

    it('logs how each floating window was admitted', () => {
        const marks = createMemoryWindowMarks();
        marks.add('u', 'undocked');
        marks.add('s', 'undocked');
        const t = setup(
            [
                testWin('u'),
                testWin('s', { tileable: false, floatable: true }),
                testWin('f', { tileable: false, floatable: true }),
            ],
            { marks },
        );

        t.run();

        const lines = vi.mocked(debug).mock.calls.map((call) => String(call[0]));
        expect(lines.some((line) => line.startsWith('adoption: undocked '))).toBe(true);
        expect(lines.some((line) => line.startsWith('adoption: float (stale undock mark dropped) '))).toBe(true);
        expect(lines.some((line) => line.startsWith('adoption: float '))).toBe(true);
    });

    it('drops the undock mark of a window that ends up ignored', () => {
        const marks = createMemoryWindowMarks();
        marks.add('g', 'undocked');
        const t = setup([testWin('g', { tileable: false, floatable: false })], { marks });

        t.run();

        expect(marks.has('g', 'undocked')).toBe(false);
    });

    it('logs a summary line', () => {
        const marks = createMemoryWindowMarks();
        marks.add('w2', 'skipTaskbar');
        const t = setup([testWin('w1'), testWin('w2', { skipTaskbar: true })], { marks });

        t.run();

        expect(debug).toHaveBeenCalledWith(expect.stringContaining('adoption: windows=2 skipTaskbarRepaired=1'));
        expect(debug).toHaveBeenCalledWith(expect.stringContaining('adoption: render written=0 inPlace=0'));
    });
});
