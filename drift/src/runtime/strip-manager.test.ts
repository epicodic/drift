import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../config/settings';
import type { Rect } from '../core/coordinates';
import { createMemoryWindowMarks } from '../core/window-marks';
import type { SnapshotTrigger } from '../debug/snapshot';
import type { WindowAdapter } from '../kwin/window-adapter';
import type { WorkspaceAdapter } from '../kwin/workspace-adapter';
import type { Timer } from '../viewport/animator';
import type { AdoptionBuildStack } from './adoption-build';
import type { StripStack } from './strip-stack';
import { StripManager, type StripStackFactory } from './strip-manager';

const AREA: Rect = { x: 0, y: 0, width: 1280, height: 1000 };
const SETTINGS = { ...DEFAULT_SETTINGS, topMargin: 0, bottomMargin: 0, leftMargin: 0, rightMargin: 0 };

function fakeTimer(): Timer {
    return { start: () => {}, stop: () => {} };
}

function fakeWorkspaceAdapter(activity: string, desktop: string): WorkspaceAdapter {
    return {
        currentActivity: () => activity,
        currentDesktop: () => desktop,
    } as unknown as WorkspaceAdapter;
}

interface FakeStripStack {
    stack: StripStack;
    addWindow: ReturnType<typeof vi.fn>;
    addFloating: ReturnType<typeof vi.fn>;
    isTiled: ReturnType<typeof vi.fn>;
    removeWindow: ReturnType<typeof vi.fn>;
    activateWindow: ReturnType<typeof vi.fn>;
    render: ReturnType<typeof vi.fn>;
    setFocusedColumnWidth: ReturnType<typeof vi.fn>;
    alignFocusedColumn: ReturnType<typeof vi.fn>;
    updateArea: ReturnType<typeof vi.fn>;
    snapshotStack: ReturnType<typeof vi.fn>;
    stripIndexOf: ReturnType<typeof vi.fn>;
    adopt: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
}

function fakeStripStack(): FakeStripStack {
    const addWindow = vi.fn();
    const addFloating = vi.fn();
    const isTiled = vi.fn<(windowId: string) => boolean>(() => false);
    const removeWindow = vi.fn();
    const activateWindow = vi.fn();
    const render = vi.fn();
    const setFocusedColumnWidth = vi.fn();
    const alignFocusedColumn = vi.fn();
    const updateArea = vi.fn();
    const snapshotStack = vi.fn((activity: string, desktop: string) => ({
        activity,
        desktop,
        activeRow: 0,
        rows: [],
    }));
    const stripIndexOf = vi.fn<(windowId: string) => number | null>(() => 0);
    const adopt = vi.fn(() => ({ written: 1, inPlace: 2 }));
    const dispose = vi.fn();
    const stack = {
        addWindow,
        addFloating,
        isTiled,
        removeWindow,
        activateWindow,
        render,
        setFocusedColumnWidth,
        alignFocusedColumn,
        updateArea,
        snapshotStack,
        stripIndexOf,
        adopt,
        dispose,
    } as unknown as StripStack;
    return {
        stack,
        addWindow,
        addFloating,
        isTiled,
        removeWindow,
        activateWindow,
        render,
        setFocusedColumnWidth,
        alignFocusedColumn,
        updateArea,
        snapshotStack,
        stripIndexOf,
        adopt,
        dispose,
    };
}

function recordingFactory(): { factory: StripStackFactory; created: FakeStripStack[]; createdAreas: Rect[] } {
    const created: FakeStripStack[] = [];
    const createdAreas: Rect[] = [];
    const factory: StripStackFactory = (area) => {
        const fake = fakeStripStack();
        created.push(fake);
        createdAreas.push(area);
        return fake.stack;
    };
    return { factory, created, createdAreas };
}

function fakeWin(id: string, transientFor: WindowAdapter | null = null): WindowAdapter {
    return { id, transientFor: () => transientFor } as unknown as WindowAdapter;
}

function makeManager(activity = 'a', desktop = 'd1') {
    const { factory, created } = recordingFactory();
    const manager = new StripManager(AREA, SETTINGS, fakeTimer(), fakeWorkspaceAdapter(activity, desktop), factory);
    return { manager, created };
}

describe('StripManager', () => {
    it("hands its onSnapshot recorder to each strip stack as the factory's 8th argument", () => {
        const received: unknown[] = [];
        const factory: StripStackFactory = (...args) => {
            received.push(args[7]);
            return fakeStripStack().stack;
        };
        const triggers: SnapshotTrigger[] = [];
        const manager = new StripManager(
            AREA,
            SETTINGS,
            fakeTimer(),
            fakeWorkspaceAdapter('a', 'd1'),
            factory,
            undefined,
            undefined,
            undefined,
            (trigger) => triggers.push(trigger),
        );

        manager.addTo('a', 'd1', fakeWin('w1'));
        (received[0] as (trigger: SnapshotTrigger) => void)('drag-start');

        expect(triggers).toEqual(['drag-start']);
    });

    it('passes its window marks to every stack it creates', () => {
        const marks = createMemoryWindowMarks();
        const received: unknown[] = [];
        const manager = new StripManager(
            AREA,
            SETTINGS,
            fakeTimer(),
            fakeWorkspaceAdapter('a', 'd1'),
            (...args) => {
                received.push(args[8]);
                return fakeStripStack().stack;
            },
            undefined,
            undefined,
            undefined,
            undefined,
            marks,
        );
        manager.addTo('a', 'd1', fakeWin('w1'));

        expect(received).toEqual([marks]);
    });

    it('snapshotStacks returns one stack per key, split into activity and desktop and sorted by key', () => {
        const { manager } = makeManager();
        manager.addTo('b', 'd1', fakeWin('w1'));
        manager.addTo('a', 'd2', fakeWin('w2'));

        const snapshots = manager.snapshotStacks();

        expect(snapshots.map((s) => [s.activity, s.desktop])).toEqual([
            ['a', 'd2'],
            ['b', 'd1'],
        ]);
    });

    it('routes windows for different (activity, desktop) to separate strip stacks', () => {
        const { manager, created } = makeManager();
        const w1 = fakeWin('w1');
        const w2 = fakeWin('w2');

        manager.addTo('a', 'd1', w1);
        manager.addTo('a', 'd2', w2);

        expect(created).toHaveLength(2);
        expect(created[0].addWindow).toHaveBeenCalledWith(w1);
        expect(created[1].addWindow).toHaveBeenCalledWith(w2);
    });

    it('updateArea fans out to every existing strip stack', () => {
        const { manager, created } = makeManager();
        manager.addTo('a', 'd1', fakeWin('w1'));
        manager.addTo('a', 'd2', fakeWin('w2'));
        const newArea: Rect = { x: 0, y: 40, width: 1280, height: 960 };

        manager.updateArea(newArea);

        expect(created).toHaveLength(2);
        expect(created[0].updateArea).toHaveBeenCalledWith(newArea);
        expect(created[1].updateArea).toHaveBeenCalledWith(newArea);
    });

    it('updateArea remembers the new area for strip stacks created afterward', () => {
        const { factory, createdAreas } = recordingFactory();
        const manager = new StripManager(AREA, SETTINGS, fakeTimer(), fakeWorkspaceAdapter('a', 'd1'), factory);
        const newArea: Rect = { x: 0, y: 40, width: 1280, height: 960 };

        manager.updateArea(newArea);
        manager.addTo('a', 'd1', fakeWin('w1')); // lazily creates a strip stack AFTER the area update

        expect(createdAreas).toEqual([newArea]);
    });

    it('reuses the same strip stack for the same key', () => {
        const { manager, created } = makeManager();

        manager.addTo('a', 'd1', fakeWin('w1'));
        manager.addTo('a', 'd1', fakeWin('w2'));

        expect(created).toHaveLength(1);
        expect(created[0].addWindow).toHaveBeenCalledTimes(2);
    });

    it('activeStripStack follows the workspace current activity and desktop', () => {
        const { manager } = makeManager('a', 'd1');

        const active = manager.activeStripStack();

        expect(manager.stripStackFor('a', 'd1')).toBe(active);
    });

    it('records ownership and routes removal to the owning strip stack', () => {
        const { manager, created } = makeManager();
        const w1 = fakeWin('w1');
        manager.addTo('a', 'd1', w1);

        expect(manager.ownerOf('w1')).toBe('a|d1');

        manager.remove(w1);

        expect(created[0].removeWindow).toHaveBeenCalledWith(w1, false);
        expect(manager.ownerOf('w1')).toBeNull();
    });

    it("asks the owning strip stack to refocus the closed window's row when requested", () => {
        const { manager, created } = makeManager();
        const w1 = fakeWin('w1');
        manager.addTo('a', 'd1', w1);

        manager.remove(w1, true);

        expect(created[0].removeWindow).toHaveBeenCalledWith(w1, true);
    });

    it('inSameRow is true for two windows in the same row of the same strip stack', () => {
        const { manager, created } = makeManager();
        manager.addTo('a', 'd1', fakeWin('w1'));
        manager.addTo('a', 'd1', fakeWin('w2'));
        created[0].stripIndexOf.mockReturnValue(2);

        expect(manager.inSameRow('w1', 'w2')).toBe(true);
    });

    it('inSameRow is false for two windows in different rows of the same strip stack', () => {
        const { manager, created } = makeManager();
        manager.addTo('a', 'd1', fakeWin('w1'));
        manager.addTo('a', 'd1', fakeWin('w2'));
        created[0].stripIndexOf.mockImplementation((id: string) => (id === 'w1' ? 0 : 1));

        expect(manager.inSameRow('w1', 'w2')).toBe(false);
    });

    it('inSameRow is false for windows in different strip stacks or unmanaged windows', () => {
        const { manager } = makeManager();
        manager.addTo('a', 'd1', fakeWin('w1'));
        manager.addTo('a', 'd2', fakeWin('w2'));

        expect(manager.inSameRow('w1', 'w2')).toBe(false);
        expect(manager.inSameRow('w1', 'ghost')).toBe(false);
    });

    it('ignores removal of an unmanaged window', () => {
        const { manager, created } = makeManager();

        expect(() => manager.remove(fakeWin('ghost'))).not.toThrow();
        expect(created).toHaveLength(0);
    });

    it('routes activation to the owning strip stack and reports it as managed', () => {
        const { manager, created } = makeManager();
        const w1 = fakeWin('w1');
        manager.addTo('a', 'd1', w1);

        const result = manager.activate(w1);

        expect(created[0].activateWindow).toHaveBeenCalledWith(w1);
        expect(result).toBe(true);
    });

    it('reports an unmanaged window activation as not managed', () => {
        const { manager, created } = makeManager();

        const result = manager.activate(fakeWin('ghost'));

        expect(created).toHaveLength(0);
        expect(result).toBe(false);
    });

    it("climbs transientFor to activate the strip stack owning a focused dialog's tiled ancestor", () => {
        const { manager, created } = makeManager();
        const parent = fakeWin('w1');
        manager.addTo('a', 'd1', parent);
        const dialog = fakeWin('dialog', parent);

        const result = manager.activate(dialog);

        expect(created[0].activateWindow).toHaveBeenCalledWith(parent);
        expect(result).toBe(true);
    });

    it('climbs multiple transientFor levels to find the owning strip stack', () => {
        const { manager, created } = makeManager();
        const parent = fakeWin('w1');
        manager.addTo('a', 'd1', parent);
        const dialog = fakeWin('dialog', parent);
        const nestedDialog = fakeWin('nested-dialog', dialog);

        const result = manager.activate(nestedDialog);

        expect(created[0].activateWindow).toHaveBeenCalledWith(parent);
        expect(result).toBe(true);
    });

    it('reports a transient window with no tiled ancestor as not managed', () => {
        const { manager, created } = makeManager();
        const untiledParent = fakeWin('floating-parent');
        const dialog = fakeWin('dialog', untiledParent);

        const result = manager.activate(dialog);

        expect(created).toHaveLength(0);
        expect(result).toBe(false);
    });

    it('prunes strip stacks whose activity or desktop disappeared and clears their ownership', () => {
        const { manager, created } = makeManager();
        manager.addTo('a', 'd1', fakeWin('w1'));
        manager.addTo('b', 'd1', fakeWin('w2'));
        const countBefore = created.length;

        manager.prune(new Set(['a']), new Set(['d1']));

        expect(manager.ownerOf('w1')).toBe('a|d1');
        expect(manager.ownerOf('w2')).toBeNull();

        manager.stripStackFor('b', 'd1');
        expect(created.length).toBe(countBefore + 1);
    });

    it('dispose disposes every strip stack', () => {
        const { manager, created } = makeManager();
        manager.addTo('a', 'd1', fakeWin('w1'));
        manager.addTo('b', 'd1', fakeWin('w2'));

        manager.dispose();

        expect(created).toHaveLength(2);
        created.forEach((fake) => expect(fake.dispose).toHaveBeenCalledTimes(1));
    });

    it('prune disposes only the strip stacks it drops', () => {
        const { manager, created } = makeManager();
        manager.addTo('a', 'd1', fakeWin('w1'));
        manager.addTo('b', 'd1', fakeWin('w2'));

        manager.prune(new Set(['a']), new Set(['d1']));

        expect(created[0].dispose).not.toHaveBeenCalled();
        expect(created[1].dispose).toHaveBeenCalledTimes(1);
    });
});

describe('StripManager.applyRuleOverrides', () => {
    it('applies a width override to the strip stack owning the window', () => {
        const { manager, created } = makeManager();
        const win = fakeWin('w1');
        manager.addTo('a', 'd1', win);

        manager.applyRuleOverrides(win, { width: 900 });

        expect(created[0].setFocusedColumnWidth).toHaveBeenCalledWith(900);
        expect(created[0].alignFocusedColumn).not.toHaveBeenCalled();
    });

    it('applies an align override to the strip stack owning the window', () => {
        const { manager, created } = makeManager();
        const win = fakeWin('w1');
        manager.addTo('a', 'd1', win);

        manager.applyRuleOverrides(win, { align: 'left' });

        expect(created[0].alignFocusedColumn).toHaveBeenCalledWith('left');
        expect(created[0].setFocusedColumnWidth).not.toHaveBeenCalled();
    });

    it('does nothing for a window with no owning strip stack', () => {
        const { manager, created } = makeManager();

        manager.applyRuleOverrides(fakeWin('unowned'), { width: 900 });

        expect(created).toHaveLength(0);
    });

    it('applies both width and align from the same call', () => {
        const { manager, created } = makeManager();
        const win = fakeWin('w1');
        manager.addTo('a', 'd1', win);

        manager.applyRuleOverrides(win, { width: 900, align: 'left' });

        expect(created[0].setFocusedColumnWidth).toHaveBeenCalledWith(900);
        expect(created[0].alignFocusedColumn).toHaveBeenCalledWith('left');
    });
});

describe('StripManager.adopt', () => {
    function buildStack(desktop: string, id: string): AdoptionBuildStack {
        return {
            activity: 'a',
            desktop,
            activeRow: 0,
            rows: [
                {
                    index: 0,
                    focusWindowId: null,
                    floating: [],
                    columns: [{ width: 400, align: null, tiles: [{ win: fakeWin(id), height: 1000 }] }],
                },
            ],
        };
    }

    it('routes each stack to its strip stack and records owners', () => {
        const { manager, created } = makeManager();
        const first = buildStack('d1', 'w1');
        const second = buildStack('d2', 'w2');

        const count = manager.adopt([first, second]);

        expect(created).toHaveLength(2);
        expect(created[0].adopt).toHaveBeenCalledWith(first.rows, 0);
        expect(created[1].adopt).toHaveBeenCalledWith(second.rows, 0);
        expect(manager.ownerOf('w1')).toBe('a|d1');
        expect(manager.ownerOf('w2')).toBe('a|d2');
        expect(count).toEqual({ written: 2, inPlace: 4 });
    });

    it('records the owner of a floating entry in a build row', () => {
        const { manager, created } = makeManager();
        manager.stripStackFor('a', 'd1');
        created[0].stripIndexOf.mockImplementation((id: string) => (id === 'f' ? 1 : null));
        const build: AdoptionBuildStack = {
            activity: 'a',
            desktop: 'd1',
            activeRow: 1,
            rows: [
                {
                    index: 1,
                    focusWindowId: null,
                    columns: [],
                    floating: [{ win: fakeWin('f'), resting: { x: 0, y: 0, width: 100, height: 100 } }],
                },
            ],
        };

        manager.adopt([build]);

        expect(manager.ownerOf('f')).toBe('a|d1');
    });

    it('records no owner for a skipped stack', () => {
        const { manager, created } = makeManager();
        manager.stripStackFor('a', 'd1');
        created[0].adopt.mockReturnValue(null);
        created[0].stripIndexOf.mockReturnValue(null);

        expect(manager.adopt([buildStack('d1', 'w1')])).toEqual({ written: 0, inPlace: 0 });
        expect(manager.ownerOf('w1')).toBeNull();
    });

    it('records owners of windows a failing build already placed', () => {
        const { manager, created } = makeManager();
        manager.stripStackFor('a', 'd1');
        created[0].adopt.mockImplementation(() => {
            throw new Error('render failed');
        });
        created[0].stripIndexOf.mockImplementation((id: string) => (id === 'w1' ? 0 : null));

        expect(() => manager.adopt([buildStack('d1', 'w1')])).toThrow('render failed');
        expect(manager.ownerOf('w1')).toBe('a|d1');
    });
});

describe('StripManager free-floating windows', () => {
    it('addFloatingTo routes to the stack for the activity and desktop and records the owner', () => {
        const { manager, created } = makeManager();
        const win = fakeWin('f');

        manager.addFloatingTo('a', 'd1', win);

        expect(created[0].addFloating).toHaveBeenCalledWith(win);
        expect(manager.ownerOf('f')).toBe('a|d1');
    });

    it('isTiled asks the owning stack and is false for unknown windows', () => {
        const { manager, created } = makeManager();
        manager.addTo('a', 'd1', fakeWin('t'));
        created[0].isTiled.mockReturnValue(true);

        expect(manager.isTiled('t')).toBe(true);
        expect(manager.isTiled('unknown')).toBe(false);
    });
});
