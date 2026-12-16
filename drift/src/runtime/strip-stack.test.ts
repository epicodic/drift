import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../config/settings';
import type { EdgeDirection, Rect } from '../core/coordinates';
import { createMemoryWindowMarks } from '../core/window-marks';
import type { WindowMarks } from '../core/window-marks';
import type { SnapshotTrigger } from '../debug/snapshot';
import type { WindowAdapter } from '../kwin/window-adapter';
import type { WorkspaceAdapter } from '../kwin/workspace-adapter';
import { stripHue, stripLabel } from '../ui/strip-identity';
import type { Timer } from '../viewport/animator';
import type { AdoptionBuildRow } from './adoption-build';
import type { StripDragHooks, Strip } from './strip';
import { StripStack, type StripFactory } from './strip-stack';
import type { TransientLinks } from './transient-links';

const AREA: Rect = { x: 0, y: 0, width: 1280, height: 1000 };
const SETTINGS = { ...DEFAULT_SETTINGS, topMargin: 0, bottomMargin: 0, leftMargin: 0, rightMargin: 0 };

class ManualTimer implements Timer {
    private onTick: (() => void) | null = null;

    start(_intervalMs: number, onTick: () => void): void {
        this.onTick = onTick;
    }

    stop(): void {
        this.onTick = null;
    }

    fire(): void {
        this.onTick?.();
    }
}

function fakeTimer(): ManualTimer {
    return new ManualTimer();
}

interface FakeWorkspaceAdapter extends WorkspaceAdapter {
    cursor: { x: number; y: number };
    active: WindowAdapter | null;
}

/** `cursor` starts within `AREA`'s bounds and can be mutated by a test to simulate the pointer
 * moving past the top/bottom edge during a drag (docs: 2026-09-02-cross-row-drag-design). */
function fakeWorkspaceAdapter(): FakeWorkspaceAdapter {
    const adapter = {
        cursor: { x: 0, y: 500 },
        active: null as WindowAdapter | null,
        clearActiveWindow: vi.fn(),
        cursorPos(): { x: number; y: number } {
            return adapter.cursor;
        },
        activeWindow(): WindowAdapter | null {
            return adapter.active;
        },
    };
    return adapter as unknown as FakeWorkspaceAdapter;
}

interface FakeStrip {
    strip: Strip;
    addWindow: ReturnType<typeof vi.fn>;
    addWindowStack: ReturnType<typeof vi.fn>;
    removeWindow: ReturnType<typeof vi.fn>;
    activateWindow: ReturnType<typeof vi.fn>;
    render: ReturnType<typeof vi.fn>;
    focusLeft: ReturnType<typeof vi.fn>;
    focusRight: ReturnType<typeof vi.fn>;
    focusUp: ReturnType<typeof vi.fn>;
    focusDown: ReturnType<typeof vi.fn>;
    activateFocused: ReturnType<typeof vi.fn>;
    absorbRight: ReturnType<typeof vi.fn>;
    expel: ReturnType<typeof vi.fn>;
    moveTileUp: ReturnType<typeof vi.fn>;
    moveTileDown: ReturnType<typeof vi.fn>;
    cycleAlignLeft: ReturnType<typeof vi.fn>;
    cycleAlignRight: ReturnType<typeof vi.fn>;
    shiftViewportLeft: ReturnType<typeof vi.fn>;
    shiftViewportRight: ReturnType<typeof vi.fn>;
    focusFirst: ReturnType<typeof vi.fn>;
    focusLast: ReturnType<typeof vi.fn>;
    moveWindowToStart: ReturnType<typeof vi.fn>;
    moveWindowToEnd: ReturnType<typeof vi.fn>;
    shiftViewportToStart: ReturnType<typeof vi.fn>;
    shiftViewportToEnd: ReturnType<typeof vi.fn>;
    increaseColumnWidth: ReturnType<typeof vi.fn>;
    decreaseColumnWidth: ReturnType<typeof vi.fn>;
    increaseWindowHeight: ReturnType<typeof vi.fn>;
    decreaseWindowHeight: ReturnType<typeof vi.fn>;
    minimapSnapshot: ReturnType<typeof vi.fn>;
    snapshotRow: ReturnType<typeof vi.fn>;
    detachFocusedColumn: ReturnType<typeof vi.fn>;
    detachFocusedTile: ReturnType<typeof vi.fn>;
    isEmpty: ReturnType<typeof vi.fn>;
    setSkipTaskbar: ReturnType<typeof vi.fn>;
    windowIds: ReturnType<typeof vi.fn>;
    setFocusedColumnWidth: ReturnType<typeof vi.fn>;
    alignFocusedColumn: ReturnType<typeof vi.fn>;
    updateArea: ReturnType<typeof vi.fn>;
    adoptColumns: ReturnType<typeof vi.fn>;
    renderAdopted: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
}

function fakeStrip(): FakeStrip {
    const fns = {
        addWindow: vi.fn(),
        addWindowStack: vi.fn(),
        removeWindow: vi.fn(),
        activateWindow: vi.fn(),
        render: vi.fn(),
        focusLeft: vi.fn(),
        focusRight: vi.fn(),
        focusUp: vi.fn(),
        focusDown: vi.fn(),
        activateFocused: vi.fn(),
        absorbRight: vi.fn(),
        expel: vi.fn(),
        moveTileUp: vi.fn(() => false),
        moveTileDown: vi.fn(() => false),
        cycleAlignLeft: vi.fn(),
        cycleAlignRight: vi.fn(),
        shiftViewportLeft: vi.fn(),
        shiftViewportRight: vi.fn(),
        focusFirst: vi.fn(),
        focusLast: vi.fn(),
        moveWindowToStart: vi.fn(),
        moveWindowToEnd: vi.fn(),
        shiftViewportToStart: vi.fn(),
        shiftViewportToEnd: vi.fn(),
        increaseColumnWidth: vi.fn(),
        decreaseColumnWidth: vi.fn(),
        increaseWindowHeight: vi.fn(() => false),
        decreaseWindowHeight: vi.fn(() => false),
        minimapSnapshot: vi.fn(() => ({
            columns: [],
            viewport: { offset: 0, width: AREA.width, contentLeft: 0, contentWidth: 0 },
            gridHeight: AREA.height,
        })),
        snapshotRow: vi.fn((index: number, active: boolean) => ({ index, active })),
        detachFocusedColumn: vi.fn(() => []),
        detachFocusedTile: vi.fn(() => null),
        isEmpty: vi.fn(() => true),
        setSkipTaskbar: vi.fn(),
        windowIds: vi.fn((): string[] => []),
        setFocusedColumnWidth: vi.fn(),
        alignFocusedColumn: vi.fn(),
        updateArea: vi.fn(),
        adoptColumns: vi.fn(),
        renderAdopted: vi.fn(() => ({ written: 1, inPlace: 1 })),
        dispose: vi.fn(),
    };
    fns.adoptColumns.mockImplementation((row: AdoptionBuildRow) => {
        fns.windowIds.mockReturnValue(row.columns.flatMap((column) => column.tiles.map((tile) => tile.win.id)));
    });
    const strip = { ...fns } as unknown as Strip;
    return { strip, ...fns };
}

function recordingFactory(): { factory: StripFactory; created: FakeStrip[]; createdAreas: Rect[] } {
    const created: FakeStrip[] = [];
    const createdAreas: Rect[] = [];
    const factory: StripFactory = (area) => {
        const fake = fakeStrip();
        created.push(fake);
        createdAreas.push(area);
        return fake.strip;
    };
    return { factory, created, createdAreas };
}

/** Pulls the `StripDragHooks` StripStack passed into a `fake.addWindow` call, so a test can
 * simulate a live drag by invoking them directly (docs: 2026-09-02-cross-row-drag-design). */
function capturedStripDragHooks(fake: FakeStrip): StripDragHooks {
    const lastCall = fake.addWindow.mock.calls[fake.addWindow.mock.calls.length - 1];
    return lastCall[2] as StripDragHooks;
}

function fakeWin(id: string, rect: Rect = { x: 0, y: 0, width: 400, height: 1000 }): WindowAdapter {
    return { id, setSkipTaskbar: vi.fn(), frameGeometry: () => rect } as unknown as WindowAdapter;
}

/** A free-floating window fake that tracks its frame. */
function floatingWin(id: string, rect: Rect = { x: 100, y: 100, width: 400, height: 300 }) {
    let frame = rect;
    const setFrameGeometry = vi.fn((next: Rect) => {
        frame = next;
    });
    const setSkipTaskbar = vi.fn();
    const win = {
        id,
        setSkipTaskbar,
        setFrameGeometry,
        frameGeometry: () => frame,
    } as unknown as WindowAdapter;
    return { win, setFrameGeometry, setSkipTaskbar, frame: () => frame };
}

function makeStack(
    settingsOverride: Partial<typeof SETTINGS> = {},
    onActiveIndexChanged?: (index: number, direction: EdgeDirection) => void,
    onSnapshot?: (trigger: SnapshotTrigger) => void,
    marks?: WindowMarks,
    transientLinks?: TransientLinks,
) {
    const { factory, created } = recordingFactory();
    const timer = fakeTimer();
    const workspaceAdapter = fakeWorkspaceAdapter();
    const stack = new StripStack(
        AREA,
        { ...SETTINGS, ...settingsOverride },
        timer,
        workspaceAdapter,
        factory,
        transientLinks,
        onActiveIndexChanged,
        undefined,
        onSnapshot,
        marks,
    );
    return { stack, created, timer, workspaceAdapter };
}

/** Real in-memory marks that also log the mark calls in order, batch boundaries included. */
function trackedMarks(): { marks: WindowMarks; log: string[] } {
    const inner = createMemoryWindowMarks();
    const log: string[] = [];
    const marks: WindowMarks = {
        ...inner,
        add: (id, mark) => {
            log.push(`add ${id} ${mark}`);
            inner.add(id, mark);
        },
        remove: (id, mark) => {
            log.push(`remove ${id} ${mark}`);
            inner.remove(id, mark);
        },
        batch: (run) => {
            log.push('batch');
            inner.batch(run);
            log.push('end');
        },
    };
    return { marks, log };
}

describe('StripStack skipTaskbar marks', () => {
    it('marks the old row and unmarks the new row of a switch in one batch', () => {
        const { marks, log } = trackedMarks();
        marks.add('c', 'skipTaskbar');
        const { stack, created } = makeStack({}, undefined, undefined, marks);
        // Both rows hold windows, so leaving either one won't prune it.
        created[0].isEmpty.mockReturnValue(false);
        stack.stripDown(); // creates row 1 inside the switch
        created[1].isEmpty.mockReturnValue(false);
        created[1].windowIds.mockReturnValue(['a', 'b']);
        created[0].windowIds.mockReturnValue(['c']);
        log.length = 0;

        stack.stripUp(); // leaves row 1 ('a', 'b') and enters row 0 ('c')

        expect(created[1].setSkipTaskbar).toHaveBeenLastCalledWith(true);
        expect(created[0].setSkipTaskbar).toHaveBeenLastCalledWith(false);
        expect(log).toEqual(['batch', 'add a skipTaskbar', 'add b skipTaskbar', 'remove c skipTaskbar', 'end']);
        expect(marks.has('a', 'skipTaskbar')).toBe(true);
        expect(marks.has('c', 'skipTaskbar')).toBe(false);
    });

    it('unmarks a window that enters the active row through addWindow', () => {
        const { marks } = trackedMarks();
        marks.add('a', 'skipTaskbar');
        const { stack } = makeStack({}, undefined, undefined, marks);

        stack.addWindow(fakeWin('a'));

        expect(marks.has('a', 'skipTaskbar')).toBe(false);
    });

    it('records nothing when the target row is already active', () => {
        const { marks, log } = trackedMarks();
        const { stack } = makeStack({}, undefined, undefined, marks);
        const win = fakeWin('a');
        stack.addWindow(win);
        log.length = 0;

        stack.activateWindow(win); // same row: switchToStrip returns early

        expect(log).toEqual([]);
    });
});

describe('StripStack snapshot triggers', () => {
    function recordingStack() {
        const calls: { trigger: SnapshotTrigger; active: number; addedToRow1: number }[] = [];
        const made = makeStack({}, undefined, (trigger) =>
            calls.push({
                trigger,
                active: made.stack.activeIndex(),
                addedToRow1: made.created[1]?.addWindow.mock.calls.length ?? 0,
            }),
        );
        return { ...made, calls };
    }

    it('stripDown records row-switch-before then row-switch-after around the index change', () => {
        const { stack, calls } = recordingStack();

        stack.stripDown();

        expect(calls.map((c) => [c.trigger, c.active])).toEqual([
            ['row-switch-before', 0],
            ['row-switch-after', 1],
        ]);
    });

    it('records a before/after pair for every index change and nothing in between', () => {
        const { stack, calls } = recordingStack();

        stack.stripDown();
        stack.stripUp();

        expect(calls.map((c) => [c.trigger, c.active])).toEqual([
            ['row-switch-before', 0],
            ['row-switch-after', 1],
            ['row-switch-before', 1],
            ['row-switch-after', 0],
        ]);
    });

    it('records nothing for a move with nothing to move', () => {
        const { stack, calls } = recordingStack();

        stack.moveWindowToStripBelow();

        expect(calls).toEqual([]);
    });

    it('records nothing when activating a window already in the active row', () => {
        const { stack, calls } = recordingStack();
        const win = fakeWin('w1');
        stack.addWindow(win);

        stack.activateWindow(win);

        expect(calls).toEqual([]);
    });

    it('moveWindowToStripBelow records after only once the window has been added to the new row', () => {
        const { stack, created, calls } = recordingStack();
        created[0].detachFocusedTile.mockReturnValue(fakeWin('w1'));

        stack.moveWindowToStripBelow();

        expect(calls).toEqual([
            { trigger: 'row-switch-before', active: 0, addedToRow1: 0 },
            { trigger: 'row-switch-after', active: 1, addedToRow1: 1 },
        ]);
    });

    it('records drag-start and drag-end from the drag hooks, but not drag-end on removeWindow', () => {
        const { stack, created, calls } = recordingStack();
        const win = fakeWin('w1');
        stack.addWindow(win);
        const hooks = capturedStripDragHooks(created[0]);

        hooks.onDragStarted?.(win);
        hooks.onDragFinished?.();
        expect(calls.map((c) => c.trigger)).toEqual(['drag-start', 'drag-end']);

        calls.length = 0;
        hooks.onDragStarted?.(win);
        stack.removeWindow(win);
        expect(calls.map((c) => c.trigger)).toEqual(['drag-start']);
    });
});

describe('StripStack', () => {
    it('snapshotStack lists rows sorted by index and marks only the active row', () => {
        const { stack, created } = makeStack();
        created[0].isEmpty.mockReturnValue(false);
        stack.stripDown();

        const snapshot = stack.snapshotStack('act', 'desk');

        expect(snapshot.activity).toBe('act');
        expect(snapshot.desktop).toBe('desk');
        expect(snapshot.activeRow).toBe(stack.activeIndex());
        expect(snapshot.rows.map((row) => row.index)).toEqual([0, 1]);
        expect(snapshot.rows.map((row) => row.active)).toEqual([false, true]);
    });

    it('creates strip 0 eagerly', () => {
        const { created } = makeStack();
        expect(created).toHaveLength(1);
    });

    it('updateArea fans out to every existing strip', () => {
        const { stack, created } = makeStack();
        created[0].isEmpty.mockReturnValue(false); // keeps strip 0 alive once we leave it
        stack.stripDown(); // creates a second strip
        const newArea: Rect = { x: 0, y: 40, width: 1280, height: 960 };

        stack.updateArea(newArea);

        expect(created).toHaveLength(2);
        expect(created[0].updateArea).toHaveBeenCalledWith(newArea);
        expect(created[1].updateArea).toHaveBeenCalledWith(newArea);
    });

    it('updateArea remembers the new area for strips created afterward', () => {
        const { factory, createdAreas } = recordingFactory();
        const stack = new StripStack(AREA, SETTINGS, fakeTimer(), fakeWorkspaceAdapter(), factory);
        const newArea: Rect = { x: 0, y: 40, width: 1280, height: 960 };

        stack.updateArea(newArea);
        stack.stripDown(); // lazily creates a second strip AFTER the area update

        expect(createdAreas).toEqual([AREA, newArea]);
    });

    it('routes addWindow to the active strip (strip 0 initially)', () => {
        const { stack, created } = makeStack();
        const win = fakeWin('w1');

        stack.addWindow(win);

        expect(created[0].addWindow).toHaveBeenCalledWith(win, false, expect.any(Object));
    });

    it('clears skipTaskbar on a window entering a strip via addWindow (regression)', () => {
        // A window carrying skipTaskbar: true from a parked strip (switchToStrip only toggles it on
        // its own two strips) can land in a brand-new strip via a cross-desktop/activity move
        // (WindowManager.reassign does a plain remove() then addTo()) — without this, it stays
        // permanently hidden from the taskbar even though its new strip is fully visible.
        const { stack } = makeStack();
        const win = fakeWin('w1');

        stack.addWindow(win);

        expect(win.setSkipTaskbar).toHaveBeenCalledWith(false);
    });

    it('routes removeWindow to the strip that owns the window', () => {
        const { stack, created } = makeStack();
        const win = fakeWin('w1');
        stack.addWindow(win);

        stack.removeWindow(win);

        expect(created[0].removeWindow).toHaveBeenCalledWith(win);
    });

    it('ignores removeWindow for an unowned window', () => {
        const { stack, created } = makeStack();

        expect(() => stack.removeWindow(fakeWin('ghost'))).not.toThrow();
        expect(created[0].removeWindow).not.toHaveBeenCalled();
    });

    it('hands each strip a ticker.subscribe() handle, not the raw timer', () => {
        const rawTimer = fakeTimer();
        const receivedTimers: Timer[] = [];
        const factory: StripFactory = (_area, _settings, timer) => {
            receivedTimers.push(timer);
            return fakeStrip().strip;
        };

        new StripStack(AREA, SETTINGS, rawTimer, fakeWorkspaceAdapter(), factory);

        expect(receivedTimers).toHaveLength(1);
        expect(receivedTimers[0]).not.toBe(rawTimer);
    });

    it('delegates render, focusLeft/Right, cycleAlign, shiftViewport, and minimapSnapshot to the active strip', () => {
        const { stack, created } = makeStack();

        stack.render();
        stack.focusLeft();
        stack.focusRight();
        stack.cycleAlignLeft();
        stack.cycleAlignRight();
        stack.shiftViewportLeft();
        stack.shiftViewportRight();
        const snapshot = stack.minimapSnapshot();

        expect(created[0].render).toHaveBeenCalled();
        expect(created[0].focusLeft).toHaveBeenCalled();
        expect(created[0].focusRight).toHaveBeenCalled();
        expect(created[0].cycleAlignLeft).toHaveBeenCalled();
        expect(created[0].cycleAlignRight).toHaveBeenCalled();
        expect(created[0].shiftViewportLeft).toHaveBeenCalled();
        expect(created[0].shiftViewportRight).toHaveBeenCalled();
        expect(created[0].minimapSnapshot).toHaveBeenCalled();
        expect(snapshot.strips).toEqual([{ stripIndex: 0, label: stripLabel(0), hue: stripHue(0), columns: [] }]);
        expect(snapshot.viewport).toEqual({
            stripIndex: 0,
            offset: 0,
            width: AREA.width,
            contentLeft: 0,
            contentWidth: 0,
        });
        expect(snapshot.stripPitch).toBe(AREA.height);
    });

    it('delegates focusFirst/Last, moveWindowToStart/End, shiftViewportToStart/End to the active strip', () => {
        const { stack, created } = makeStack();

        stack.focusFirst();
        stack.focusLast();
        stack.moveWindowToStart();
        stack.moveWindowToEnd();
        stack.shiftViewportToStart();
        stack.shiftViewportToEnd();
        stack.increaseColumnWidth();
        stack.decreaseColumnWidth();
        stack.increaseWindowHeight();
        stack.decreaseWindowHeight();

        expect(created[0].focusFirst).toHaveBeenCalled();
        expect(created[0].focusLast).toHaveBeenCalled();
        expect(created[0].moveWindowToStart).toHaveBeenCalled();
        expect(created[0].moveWindowToEnd).toHaveBeenCalled();
        expect(created[0].shiftViewportToStart).toHaveBeenCalled();
        expect(created[0].shiftViewportToEnd).toHaveBeenCalled();
        expect(created[0].increaseColumnWidth).toHaveBeenCalled();
        expect(created[0].decreaseColumnWidth).toHaveBeenCalled();
        expect(created[0].increaseWindowHeight).toHaveBeenCalled();
        expect(created[0].decreaseWindowHeight).toHaveBeenCalled();
    });

    it('dispose disposes every strip and stops its own timers', () => {
        const { stack, created, timer } = makeStack();

        stack.dispose();
        timer.fire();

        created.forEach((fake) => expect(fake.dispose).toHaveBeenCalledTimes(1));
        created.forEach((fake) => expect(fake.render).not.toHaveBeenCalled());
    });
});

describe('StripStack strip paging', () => {
    it('stripUp pages into a new strip -1 when at strip 0', () => {
        const { stack, created } = makeStack();

        stack.stripUp();
        stack.render();

        expect(created).toHaveLength(2); // strip 0 and the newly created strip -1
        expect(created[1].render).toHaveBeenCalled(); // render() now targets strip -1
        expect(created[0].render).not.toHaveBeenCalled();
    });

    it('stripUp hands real KWin focus to the destination strip, not the strip left behind', () => {
        const { stack, created } = makeStack();

        stack.stripUp();

        expect(created[1].activateFocused).toHaveBeenCalledTimes(1);
        expect(created[0].activateFocused).not.toHaveBeenCalled();
    });

    it('stripDown creates strip 1 and makes it active', () => {
        const { stack, created } = makeStack();

        stack.stripDown();
        stack.render();

        expect(created).toHaveLength(2);
        expect(created[1].render).toHaveBeenCalled(); // render() now targets strip 1
        expect(created[0].render).not.toHaveBeenCalled();
    });

    it('stripDown hands real KWin focus to the destination strip, not the strip left behind', () => {
        const { stack, created } = makeStack();

        stack.stripDown();

        expect(created[1].activateFocused).toHaveBeenCalledTimes(1);
        expect(created[0].activateFocused).not.toHaveBeenCalled();
    });

    it('stripUp after stripDown returns to strip 0', () => {
        const { stack, created } = makeStack();
        created[0].isEmpty.mockReturnValue(false); // has a window, so leaving it won't prune it
        stack.stripDown();

        stack.stripUp();
        stack.render();

        expect(created[0].render).toHaveBeenCalled();
    });

    it('stripDown after stripUp returns to strip 0', () => {
        const { stack, created } = makeStack();
        created[0].isEmpty.mockReturnValue(false); // has a window, so leaving it won't prune it
        stack.stripUp(); // strip 0 -> strip -1

        stack.stripDown();
        stack.render();

        expect(created[0].render).toHaveBeenCalled();
    });

    it('activeIndex starts at 0 and tracks stripUp/stripDown', () => {
        const { stack } = makeStack();
        expect(stack.activeIndex()).toBe(0);

        stack.stripUp();
        expect(stack.activeIndex()).toBe(-1);

        stack.stripDown();
        expect(stack.activeIndex()).toBe(0);

        stack.stripDown();
        expect(stack.activeIndex()).toBe(1);
    });

    it('calls onActiveIndexChanged with the new index and direction whenever the active strip changes', () => {
        const onActiveIndexChanged = vi.fn();
        const { stack } = makeStack({}, onActiveIndexChanged);

        stack.stripDown();
        expect(onActiveIndexChanged).toHaveBeenCalledWith(1, 'below');

        stack.stripUp();
        expect(onActiveIndexChanged).toHaveBeenCalledWith(0, 'above');
    });

    it('animates the vertical transition, rendering both the outgoing and incoming strip on each tick', () => {
        const { stack, created, timer } = makeStack({ animationDurationMs: 100 });
        created[0].isEmpty.mockReturnValue(false); // has a window, so leaving it won't prune it

        stack.stripDown();
        timer.fire();

        expect(created[0].render).toHaveBeenCalledWith(undefined, false, expect.any(Number));
        expect(created[1].render).toHaveBeenCalledWith(undefined, false, expect.any(Number));
    });

    it('sets skipTaskbar(true) on the outgoing strip and skipTaskbar(false) on the incoming strip', () => {
        const { stack, created } = makeStack();

        stack.stripDown();

        expect(created[0].setSkipTaskbar).toHaveBeenCalledWith(true);
        expect(created[1].setSkipTaskbar).toHaveBeenCalledWith(false);
    });

    it('snaps every other strip to its resting offset instantly when paging', () => {
        const { stack, created } = makeStack();
        // Has a window, so leaving it won't prune it: without this, the prior stripDown()'s
        // pruneIfEmpty would delete strip 0 from this.strips, silently dropping it from
        // snapRestingStrips's iteration and breaking the render assertion below.
        created[0].isEmpty.mockReturnValue(false);
        stack.stripDown(); // strip 1 active
        // Same reasoning as above, now for strip 1.
        created[1].isEmpty.mockReturnValue(false);
        stack.stripDown(); // strip 2 active, strip 0 and strip 1 both now "other"
        created[0].render.mockClear();
        created[1].render.mockClear();

        stack.stripDown(); // strip 3 active

        expect(created[0].render).toHaveBeenCalledWith(undefined, true, expect.any(Number));
        expect(created[1].render).toHaveBeenCalledWith(undefined, true, expect.any(Number));
    });

    it('starts an interrupted transition from the live camera position, not the logical origin (regression)', () => {
        // Rapid stripDown presses must not teleport the camera: pressing stripDown again while the
        // first transition is still mid-flight should continue from wherever the camera actually
        // is, not from the outgoing strip's logical origin (every horizontal call site in this
        // codebase already reads the live viewport offset the same way).
        vi.useFakeTimers();
        vi.setSystemTime(0);
        try {
            const { stack, created, timer } = makeStack({ animationDurationMs: 100 });

            stack.stripDown(); // strip 0 -> strip 1, animating cameraY from 0 to 1000
            vi.setSystemTime(50); // halfway through the first transition
            timer.fire(); // records the live camera position via strip 1's render() call

            // Recover the live camera position from what got rendered: strip 1's resting offset
            // is cameraY - 1 * area.height, so cameraY = renderedOffsetY + area.height.
            const midFlightCall = created[1].render.mock.calls.find((call) => call[1] === false);
            const midFlightOffsetY = midFlightCall?.[2] as number;
            const liveCameraY = midFlightOffsetY + 1 * AREA.height;
            expect(liveCameraY).toBeGreaterThan(0);
            expect(liveCameraY).toBeLessThan(1000); // still mid-flight, short of strip 1's logical origin

            created[1].render.mockClear();

            stack.stripDown(); // strip 1 -> strip 2, interrupting the first transition mid-flight

            // switchToStrip primes strip 2 with render(undefined, true, restingOffset(fromCameraY, 2)).
            // Recover the `from` value the new animation actually used the same way.
            const primeCall = created[2].render.mock.calls.find((call) => call[1] === true);
            const primedOffsetY = primeCall?.[2] as number;
            const impliedFromCameraY = primedOffsetY + 2 * AREA.height;

            expect(impliedFromCameraY).toBeCloseTo(liveCameraY, 5);
            expect(impliedFromCameraY).not.toBe(1 * AREA.height); // would be the (wrong) logical origin
        } finally {
            vi.useRealTimers();
        }
    });

    it('aggregates every currently existing strip, leaving a gap where a pruned strip was', () => {
        const { stack, created } = makeStack();
        created[0].minimapSnapshot.mockReturnValue({
            columns: [
                {
                    id: 1,
                    x: 0,
                    width: 400,
                    tiles: [{ y: 0, height: AREA.height, focused: true, icon: null, thumbnail: null }],
                },
            ],
            viewport: { offset: 0, width: AREA.width, contentLeft: 0, contentWidth: 400 },
            gridHeight: AREA.height,
        });
        created[0].isEmpty.mockReturnValue(false); // has a window, so leaving it won't prune it
        stack.stripDown(); // strip 1 active; strip 1 stays empty (default isEmpty() === true)
        stack.stripDown(); // strip 2 active; leaving empty strip 1 prunes it, leaving a gap at index 1
        created[2].minimapSnapshot.mockReturnValue({
            columns: [
                {
                    id: 2,
                    x: 0,
                    width: 300,
                    tiles: [{ y: 0, height: AREA.height, focused: true, icon: null, thumbnail: null }],
                },
            ],
            viewport: { offset: 0, width: AREA.width, contentLeft: 0, contentWidth: 300 },
            gridHeight: AREA.height,
        });

        const snapshot = stack.minimapSnapshot();

        expect(snapshot.strips.map((strip) => strip.stripIndex)).toEqual([0, 2]); // strip 1 pruned, gap preserved
        expect(snapshot.strips[0].columns[0].tiles[0].focused).toBe(false); // strip 0 no longer active
        expect(snapshot.strips[1].columns[0].tiles[0].focused).toBe(true); // strip 2 is active
        expect(snapshot.viewport.stripIndex).toBe(2);
    });
});

describe('StripStack.moveWindowToStripAbove/Below', () => {
    it('moveWindowToStripAbove moves the tile within the stack instead of changing strips, when it is not at the top', () => {
        const { stack, created } = makeStack();
        created[0].moveTileUp.mockReturnValue(true);

        stack.moveWindowToStripAbove();

        expect(created[0].moveTileUp).toHaveBeenCalled();
        expect(created[0].detachFocusedTile).not.toHaveBeenCalled();
        expect(created).toHaveLength(1); // no strip change
    });

    it('moveWindowToStripBelow moves the tile within the stack instead of changing strips, when it is not at the bottom', () => {
        const { stack, created } = makeStack();
        created[0].moveTileDown.mockReturnValue(true);

        stack.moveWindowToStripBelow();

        expect(created[0].moveTileDown).toHaveBeenCalled();
        expect(created[0].detachFocusedTile).not.toHaveBeenCalled();
        expect(created).toHaveLength(1); // no strip change
    });

    it('moveWindowToStripAbove expels the focused window into strip -1 when it is already at the top of its stack', () => {
        const { stack, created } = makeStack();
        const win = fakeWin('w1');
        created[0].moveTileUp.mockReturnValue(false); // already at the top (or a single-tile column)
        created[0].detachFocusedTile.mockReturnValue(win);

        stack.moveWindowToStripAbove();
        stack.render();

        expect(created[0].detachFocusedTile).toHaveBeenCalled();
        // keyboard/direct move: no drag in flight, options default to false
        expect(created[1].addWindow).toHaveBeenCalledWith(win, false, expect.any(Object), false);
        expect(created[1].render).toHaveBeenCalled(); // strip -1 is now active
    });

    it('moveWindowToStripAbove is a no-op when the active strip has no focused window', () => {
        const { stack, created } = makeStack();
        stack.stripDown(); // strip 1 active, empty
        created[1].detachFocusedTile.mockReturnValue(null);

        stack.moveWindowToStripAbove();

        expect(created).toHaveLength(2); // no new strip created; detach found nothing to move
        expect(created[0].addWindow).not.toHaveBeenCalled();
    });

    it('moveWindowToStripBelow expels the focused window, adds it to the strip below, and follows it, when it is already at the bottom of its stack', () => {
        const { stack, created } = makeStack();
        const win = fakeWin('w1');
        created[0].detachFocusedTile.mockReturnValue(win);

        stack.moveWindowToStripBelow();
        stack.render();

        expect(created[0].detachFocusedTile).toHaveBeenCalled();
        // keyboard/direct move: no drag in flight, options default to false
        expect(created[1].addWindow).toHaveBeenCalledWith(win, false, expect.any(Object), false);
        expect(created[1].render).toHaveBeenCalled(); // strip 1 is now active
    });

    it('primes the target strip before addWindow ever touches it (regression)', () => {
        // Prevents an on-screen flash of the moved window at the wrong offset: switchToStrip must
        // render the target strip instantly at its correct resting offset before addWindow's own
        // internal render() call (which relies on that already-primed offset) ever runs.
        const { stack, created } = makeStack();
        const win = fakeWin('w1');
        created[0].detachFocusedTile.mockReturnValue(win);

        stack.moveWindowToStripBelow(); // strip 0 -> strip 1; switchToStrip must prime strip 1 before addWindow runs

        const instantCallIndex = created[1].render.mock.calls.findIndex((call) => call[1] === true);
        expect(instantCallIndex).toBeGreaterThanOrEqual(0); // switchToStrip's priming render happened

        const primeOrder = created[1].render.mock.invocationCallOrder[instantCallIndex];
        const addWindowOrder = created[1].addWindow.mock.invocationCallOrder[0];
        expect(primeOrder).toBeLessThan(addWindowOrder);
    });

    it('prunes the source strip if moving its last window empties it', () => {
        const { stack, created } = makeStack();
        created[0].isEmpty.mockReturnValue(false); // has a window, so leaving it won't prune it
        stack.stripDown(); // strip 1 active
        const win = fakeWin('w1');
        created[1].detachFocusedTile.mockReturnValue(win);
        created[1].isEmpty.mockReturnValue(true);

        stack.moveWindowToStripAbove(); // moves win from strip 1 back to strip 0, strip 1 empties
        stack.stripDown(); // page back toward strip 1 to prove it was pruned and recreated empty

        expect(created).toHaveLength(3); // strip 0, the original (now-pruned) strip 1, and a fresh strip 1
    });

    it('moveWindowToStripAbove twice moves a window from strip 0 through strip -1 into strip -2', () => {
        const { stack, created } = makeStack();
        const win = fakeWin('w1');
        created[0].detachFocusedTile.mockReturnValue(win);

        stack.moveWindowToStripAbove(); // win: strip 0 -> strip -1
        created[1].isEmpty.mockReturnValue(false); // strip -1 now owns a window; don't prune it on the next move
        created[1].detachFocusedTile.mockReturnValue(win);

        stack.moveWindowToStripAbove(); // win: strip -1 -> strip -2

        // keyboard/direct move: no drag in flight, options default to false
        expect(created[2].addWindow).toHaveBeenCalledWith(win, false, expect.any(Object), false);
    });

    it('prunes strip 0 once it becomes empty and inactive, recreating it fresh on return', () => {
        const { stack, created } = makeStack();
        // strip 0 starts empty (created[0].isEmpty defaults to true)

        stack.stripDown(); // strip 0 -> strip 1; leaving empty strip 0 behind prunes it
        stack.stripUp(); // page back toward strip 0 to prove it was pruned and recreated

        expect(created).toHaveLength(3); // the original (now-pruned) strip 0, strip 1, and a fresh strip 0
    });
});

describe('StripStack.moveColumnToStripAbove/Below', () => {
    it('moveColumnToStripAbove moves the whole focused column into strip -1 when at strip 0', () => {
        const { stack, created } = makeStack();
        const win = fakeWin('w1');
        created[0].detachFocusedColumn.mockReturnValue([win]);

        stack.moveColumnToStripAbove();
        stack.render();

        expect(created[0].detachFocusedColumn).toHaveBeenCalled();
        // keyboard/direct move: no drag in flight, options default to false
        expect(created[1].addWindow).toHaveBeenCalledWith(win, false, expect.any(Object), false);
        expect(created[1].render).toHaveBeenCalled(); // strip -1 is now active
    });

    it('moveColumnToStripAbove is a no-op when the active strip has no focused column', () => {
        const { stack, created } = makeStack();
        stack.stripDown(); // strip 1 active, empty
        created[1].detachFocusedColumn.mockReturnValue([]);

        stack.moveColumnToStripAbove();

        expect(created).toHaveLength(2); // no new strip created; detach found nothing to move
        expect(created[0].addWindow).not.toHaveBeenCalled();
    });

    it('moveColumnToStripBelow detaches the whole focused column, adds it to the strip below, and follows it', () => {
        const { stack, created } = makeStack();
        const win = fakeWin('w1');
        created[0].detachFocusedColumn.mockReturnValue([win]);

        stack.moveColumnToStripBelow();
        stack.render();

        expect(created[0].detachFocusedColumn).toHaveBeenCalled();
        // keyboard/direct move: no drag in flight, options default to false
        expect(created[1].addWindow).toHaveBeenCalledWith(win, false, expect.any(Object), false);
        expect(created[1].render).toHaveBeenCalled(); // strip 1 is now active
    });

    it('does not try a within-stack tile move first (unlike moveWindowToStripAbove/Below)', () => {
        const { stack, created } = makeStack();
        const win = fakeWin('w1');
        created[0].detachFocusedColumn.mockReturnValue([win]);

        stack.moveColumnToStripBelow();

        expect(created[0].moveTileDown).not.toHaveBeenCalled();
    });

    it('moves every window in a stacked column as one stacked column in the target strip', () => {
        const { stack, created } = makeStack();
        const win1 = fakeWin('w1');
        const win2 = fakeWin('w2');
        created[0].detachFocusedColumn.mockReturnValue([win1, win2]);

        stack.moveColumnToStripBelow();

        // keyboard/direct move: no drag in flight, options default to false
        expect(created[1].addWindowStack).toHaveBeenCalledWith([win1, win2], false, expect.anything(), false);
        expect(created[1].addWindow).not.toHaveBeenCalled();
    });
});

describe('StripStack.stripIndexOf', () => {
    it('reports the row each window lives in, or null for an unknown window', () => {
        const { stack, created } = makeStack();
        stack.addWindow(fakeWin('top'));
        created[0].isEmpty.mockReturnValue(false);
        stack.stripDown();
        stack.addWindow(fakeWin('below'));

        expect(stack.stripIndexOf('top')).toBe(0);
        expect(stack.stripIndexOf('below')).toBe(1);
        expect(stack.stripIndexOf('ghost')).toBeNull();
    });
});

describe('StripStack.removeWindow refocusing the row (B-18)', () => {
    it("hands KWin focus to the row's focused window when the row still has windows", () => {
        const { stack, created, workspaceAdapter } = makeStack();
        const closing = fakeWin('closing');
        stack.addWindow(closing);
        stack.addWindow(fakeWin('other'));
        created[0].isEmpty.mockReturnValue(false);
        created[0].activateFocused.mockReturnValue(true);

        stack.removeWindow(closing, true);

        expect(created[0].activateFocused).toHaveBeenCalledTimes(1);
        expect(workspaceAdapter.clearActiveWindow).not.toHaveBeenCalled();
        expect(stack.activeIndex()).toBe(0);
    });

    it('leaves no window focused when the row has no window left to focus', () => {
        const { stack, created, workspaceAdapter } = makeStack();
        const closing = fakeWin('closing');
        stack.addWindow(closing);
        created[0].isEmpty.mockReturnValue(true);
        created[0].activateFocused.mockReturnValue(false);

        stack.removeWindow(closing, true);

        expect(workspaceAdapter.clearActiveWindow).toHaveBeenCalledTimes(1);
        expect(stack.activeIndex()).toBe(0);
    });

    it('does not touch focus when not asked to refocus', () => {
        const { stack, created, workspaceAdapter } = makeStack();
        const closing = fakeWin('closing');
        stack.addWindow(closing);

        stack.removeWindow(closing);

        expect(created[0].activateFocused).not.toHaveBeenCalled();
        expect(workspaceAdapter.clearActiveWindow).not.toHaveBeenCalled();
    });

    it('does not touch focus for a window closing in an inactive row', () => {
        const { stack, created, workspaceAdapter } = makeStack();
        stack.stripDown(); // strip 1 active
        const closing = fakeWin('closing');
        stack.addWindow(closing); // lands in strip 1
        created[1].isEmpty.mockReturnValue(false);
        stack.stripUp(); // back to strip 0
        created[0].activateFocused.mockClear();
        created[1].activateFocused.mockClear();

        stack.removeWindow(closing, true);

        expect(created[0].activateFocused).not.toHaveBeenCalled();
        expect(created[1].activateFocused).not.toHaveBeenCalled();
        expect(workspaceAdapter.clearActiveWindow).not.toHaveBeenCalled();
        expect(stack.activeIndex()).toBe(0);
    });
});

describe('StripStack.activateWindow', () => {
    it('activates a window already in the active strip without paging', () => {
        const { stack, created } = makeStack();
        const win = fakeWin('w1');
        stack.addWindow(win);

        stack.activateWindow(win);

        expect(created[0].activateWindow).toHaveBeenCalledWith(win);
        expect(created).toHaveLength(1); // no new strip created/switched to
    });

    it('pages to the owning strip before activating a window parked in an inactive strip', () => {
        const { stack, created } = makeStack();
        stack.stripDown(); // strip 1 active
        const win = fakeWin('w1');
        stack.addWindow(win); // lands in strip 1
        created[1].isEmpty.mockReturnValue(false); // strip 1 now owns a window, so stripUp mustn't prune it
        stack.stripUp(); // back to strip 0; win is now in an inactive strip
        created[0].render.mockClear(); // clear stripUp's own priming call so we only assert on what follows

        stack.activateWindow(win);
        stack.render();

        expect(created[1].activateWindow).toHaveBeenCalledWith(win);
        expect(created[0].render).not.toHaveBeenCalled(); // active strip is now 1
        expect(created[1].render).toHaveBeenCalled();
    });

    it("doesn't also activate the target strip's previously-focused column (regression: would steal focus back off `win`)", () => {
        const { stack, created } = makeStack();
        stack.stripDown(); // strip 1 active
        const win = fakeWin('w1');
        stack.addWindow(win); // lands in strip 1
        created[1].isEmpty.mockReturnValue(false);
        stack.stripUp(); // back to strip 0; win is now in an inactive strip
        created[1].activateFocused.mockClear(); // drop stripDown's/stripUp's own priming calls

        stack.activateWindow(win);

        expect(created[1].activateFocused).not.toHaveBeenCalled();
    });

    it('ignores activation of an unowned window', () => {
        const { stack, created } = makeStack();

        expect(() => stack.activateWindow(fakeWin('ghost'))).not.toThrow();
        expect(created[0].activateWindow).not.toHaveBeenCalled();
    });
});

describe('StripStack cross-strip drag', () => {
    it('keyboard-driven moveWindowToStripBelow still passes initiallyDragging=false, initiallyFreed=false, and no exclusion (regression)', () => {
        const { stack, created } = makeStack();
        const win = fakeWin('w1');
        created[0].detachFocusedTile.mockReturnValue(win);

        stack.moveWindowToStripBelow();

        // keyboard/direct move: no drag in flight, options default to false
        expect(created[1].addWindow).toHaveBeenCalledWith(win, false, expect.any(Object), false);
    });

    it('flips to the strip above once the dwell elapses while the pointer is held past the top edge', () => {
        vi.useFakeTimers();
        vi.setSystemTime(0);
        try {
            const { stack, created, timer, workspaceAdapter } = makeStack({
                animationDurationMs: 0,
                stripDragDwellMs: 100,
            });
            created[0].isEmpty.mockReturnValue(false); // has a window, so leaving it won't prune it
            stack.stripDown(); // strip 1 active
            const win = fakeWin('w1');
            stack.addWindow(win); // lands in strip 1, wires the strip-drag hooks
            created[1].isEmpty.mockReturnValue(false);
            created[1].detachFocusedColumn.mockReturnValue([win]);
            const hooks = capturedStripDragHooks(created[1]);

            hooks.onDragStarted?.(win);
            workspaceAdapter.cursor = { x: 0, y: -50 }; // pointer past the top edge (area.y = 0)
            hooks.onDragTick?.(win);
            vi.setSystemTime(100);
            timer.fire(); // dwell elapses

            expect(created[1].detachFocusedColumn).toHaveBeenCalled();
            expect(created[0].addWindow).toHaveBeenCalledWith(win, true, expect.any(Object), true);
        } finally {
            vi.useRealTimers();
        }
    });

    it('flips to the strip below once the dwell elapses while the pointer is held past the bottom edge', () => {
        vi.useFakeTimers();
        vi.setSystemTime(0);
        try {
            const { stack, created, timer, workspaceAdapter } = makeStack({
                animationDurationMs: 0,
                stripDragDwellMs: 100,
            });
            const win = fakeWin('w1');
            stack.addWindow(win); // lands in strip 0, wires the strip-drag hooks
            created[0].detachFocusedColumn.mockReturnValue([win]);
            const hooks = capturedStripDragHooks(created[0]);

            hooks.onDragStarted?.(win);
            workspaceAdapter.cursor = { x: 0, y: 1050 }; // pointer past the bottom edge (area bottom = 1000)
            hooks.onDragTick?.(win);
            vi.setSystemTime(100);
            timer.fire(); // dwell elapses

            expect(created[0].detachFocusedColumn).toHaveBeenCalled();
            expect(created[1].addWindow).toHaveBeenCalledWith(win, true, expect.any(Object), true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("excludes the dragged window from the target strip's priming render during a drag-triggered flip", () => {
        vi.useFakeTimers();
        vi.setSystemTime(0);
        try {
            const { stack, created, timer, workspaceAdapter } = makeStack({
                animationDurationMs: 0,
                stripDragDwellMs: 100,
            });
            created[0].isEmpty.mockReturnValue(false); // has a window, so leaving it won't prune it
            stack.stripDown(); // strip 1 active
            const win = fakeWin('w1');
            stack.addWindow(win);
            created[1].isEmpty.mockReturnValue(false);
            created[1].detachFocusedColumn.mockReturnValue([win]);
            const hooks = capturedStripDragHooks(created[1]);
            hooks.onDragStarted?.(win);
            workspaceAdapter.cursor = { x: 0, y: -50 };
            hooks.onDragTick?.(win);

            vi.setSystemTime(100);
            timer.fire();

            const primeCall = created[0].render.mock.calls.find((call) => call[0] === win.id);
            expect(primeCall).toBeDefined();
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not flip while the pointer is within bounds', () => {
        vi.useFakeTimers();
        vi.setSystemTime(0);
        try {
            const { stack, created, timer } = makeStack({ animationDurationMs: 0, stripDragDwellMs: 100 });
            const win = fakeWin('w1');
            stack.addWindow(win);
            const hooks = capturedStripDragHooks(created[0]);
            hooks.onDragStarted?.(win);
            hooks.onDragTick?.(win); // cursor within AREA bounds (default fake position) - never arms

            vi.setSystemTime(100);
            timer.fire();

            expect(created[0].detachFocusedColumn).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('stops watching once the drag finishes, so a later stray tick cannot fire', () => {
        vi.useFakeTimers();
        vi.setSystemTime(0);
        try {
            const { stack, created, timer, workspaceAdapter } = makeStack({
                animationDurationMs: 0,
                stripDragDwellMs: 100,
            });
            const win = fakeWin('w1');
            stack.addWindow(win);
            const hooks = capturedStripDragHooks(created[0]);
            hooks.onDragStarted?.(win);
            workspaceAdapter.cursor = { x: 0, y: -50 }; // past the top edge
            hooks.onDragTick?.(win);

            hooks.onDragFinished?.();
            vi.setSystemTime(100);
            timer.fire();

            expect(created[0].detachFocusedColumn).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('stops watching once the dragged window is removed mid-drag, so a stale timer cannot relocate the wrong window', () => {
        // Regression: a closed/crashed window tears down its signals without ever firing
        // interactiveMoveResizeFinished, so onDragFinished never runs for it. Without an explicit
        // stop in removeWindow, the armed dwell timer would keep ticking after the window is gone
        // and re-fire onEdgeDwellFired, relocating whatever window happens to be focused in the
        // strip instead of the one that was actually being dragged.
        vi.useFakeTimers();
        vi.setSystemTime(0);
        try {
            const { stack, created, timer, workspaceAdapter } = makeStack({
                animationDurationMs: 0,
                stripDragDwellMs: 100,
            });
            stack.stripDown(); // strip 1 active, so an 'above' flip targets strip 0 - a valid strip
            const win = fakeWin('w1');
            stack.addWindow(win); // lands in strip 1, wires the strip-drag hooks
            created[1].isEmpty.mockReturnValue(false);
            const hooks = capturedStripDragHooks(created[1]);
            hooks.onDragStarted?.(win);
            workspaceAdapter.cursor = { x: 0, y: -50 }; // past the top edge
            hooks.onDragTick?.(win); // arms the watch, no onDragFinished ever follows

            stack.removeWindow(win); // window closes/crashes mid-drag

            vi.setSystemTime(100);
            timer.fire();

            expect(created[1].detachFocusedColumn).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not flip a second time while the pointer keeps holding past the same edge (regression)', () => {
        // A single continuous drag that lingers past an edge (e.g. while the user completes the
        // drop) must only flip once — flipping repeatedly makes it impossible to move a window
        // exactly one strip over.
        vi.useFakeTimers();
        vi.setSystemTime(0);
        try {
            const { stack, created, timer, workspaceAdapter } = makeStack({
                animationDurationMs: 0,
                stripDragDwellMs: 100,
            });
            const win = fakeWin('w1');
            stack.addWindow(win); // lands in strip 0
            created[0].detachFocusedColumn.mockReturnValue([win]);
            const hooks = capturedStripDragHooks(created[0]);

            hooks.onDragStarted?.(win);
            workspaceAdapter.cursor = { x: 0, y: 1050 }; // pointer past the bottom edge
            hooks.onDragTick?.(win);
            vi.setSystemTime(100);
            timer.fire(); // first flip: strip 0 -> strip 1
            created[1].isEmpty.mockReturnValue(false);
            created[1].detachFocusedColumn.mockReturnValue([win]);

            const newHooks = capturedStripDragHooks(created[1]);
            newHooks.onDragTick?.(win); // pointer still held past the bottom edge, unmoved
            vi.setSystemTime(200);
            timer.fire();

            expect(created[1].detachFocusedColumn).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('StripStack — focusUp/focusDown/absorbRight/expel', () => {
    it("delegate to the active strip's Strip and propagate its return value", () => {
        const { stack, created } = makeStack();
        created[0].focusUp.mockReturnValue(true);
        created[0].focusDown.mockReturnValue(false);

        expect(stack.focusUp()).toBe(true);
        expect(stack.focusDown()).toBe(false);
        stack.absorbRight();
        stack.expel();

        expect(created[0].focusUp).toHaveBeenCalledTimes(1);
        expect(created[0].focusDown).toHaveBeenCalledTimes(1);
        expect(created[0].absorbRight).toHaveBeenCalledTimes(1);
        expect(created[0].expel).toHaveBeenCalledTimes(1);
    });
});

describe('StripStack — navigateUp/navigateDown', () => {
    it("moves tile focus within the active strip's stack when it can", () => {
        const { stack, created } = makeStack();
        created[0].focusUp.mockReturnValue(true);
        created[0].focusDown.mockReturnValue(true);

        stack.navigateUp();
        stack.navigateDown();
        stack.render();

        expect(created[0].focusUp).toHaveBeenCalledTimes(1);
        expect(created[0].focusDown).toHaveBeenCalledTimes(1);
        expect(created).toHaveLength(1); // no strip paging happened
    });

    it("doesn't hand off KWin focus again when an in-strip tile move already did (focusUp/focusDown own that)", () => {
        const { stack, created } = makeStack();
        created[0].focusUp.mockReturnValue(true);
        created[0].focusDown.mockReturnValue(true);

        stack.navigateUp();
        stack.navigateDown();

        expect(created[0].activateFocused).not.toHaveBeenCalled();
    });

    it('pages to the strip above when there is no adjacent tile to focus up to', () => {
        const { stack, created } = makeStack();
        created[0].focusUp.mockReturnValue(false);

        stack.navigateUp();
        stack.render();

        expect(created).toHaveLength(2); // strip 0 and the newly created strip -1
        expect(created[1].render).toHaveBeenCalled();
    });

    it('hands real KWin focus to the strip paged into when in-strip focus movement is exhausted', () => {
        const { stack, created } = makeStack();
        created[0].focusUp.mockReturnValue(false);

        stack.navigateUp();

        expect(created[1].activateFocused).toHaveBeenCalledTimes(1);
    });

    it('pages to the strip below when there is no adjacent tile to focus down to', () => {
        const { stack, created } = makeStack();
        created[0].focusDown.mockReturnValue(false);

        stack.navigateDown();
        stack.render();

        expect(created).toHaveLength(2); // strip 0 and the newly created strip 1
        expect(created[1].render).toHaveBeenCalled();
    });
});

describe('StripStack — cross-strip drag of a stacked column', () => {
    // The mouse-drag edge-dwell flip still moves the whole focused column (all its stacked
    // tiles) as a unit via detachFocusedColumn/addWindowStack — only the keyboard shortcut
    // (StripStack.moveWindowToStripAbove/Below) was changed to move a single tile at a time.
    it('re-adds every window detachFocusedColumn returns as one stacked column in the target strip', () => {
        vi.useFakeTimers();
        vi.setSystemTime(0);
        try {
            const { stack, created, timer, workspaceAdapter } = makeStack({
                animationDurationMs: 0,
                stripDragDwellMs: 100,
            });
            const win1 = fakeWin('w1');
            const win2 = fakeWin('w2');
            stack.addWindow(win1); // lands in strip 0, wires the strip-drag hooks
            created[0].detachFocusedColumn.mockReturnValue([win1, win2]);
            const hooks = capturedStripDragHooks(created[0]);

            hooks.onDragStarted?.(win1);
            workspaceAdapter.cursor = { x: 0, y: 1050 }; // pointer past the bottom edge (area bottom = 1000)
            hooks.onDragTick?.(win1);
            vi.setSystemTime(100);
            timer.fire(); // dwell elapses

            // Despite this test's name not mentioning dwelling, it drives the drag purely through
            // onDragStarted/onDragTick + timer.fire() — the same armed-edge-watch/dwell path as the
            // "flips to the strip above/below" tests above, reaching onEdgeDwellFired, not a direct
            // moveColumnToStripBelow() call — so initiallyFreed is true here, not the default false.
            expect(created[1].addWindowStack).toHaveBeenCalledWith([win1, win2], true, expect.anything(), true);
            expect(created[1].addWindow).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('StripStack.setFocusedColumnWidth / alignFocusedColumn', () => {
    it('delegates setFocusedColumnWidth to the active strip', () => {
        const { stack, created } = makeStack();
        const win = fakeWin('w1');
        stack.addWindow(win);

        stack.setFocusedColumnWidth(900);

        expect(created[0].setFocusedColumnWidth).toHaveBeenCalledWith(900);
    });

    it('delegates alignFocusedColumn to the active strip', () => {
        const { stack, created } = makeStack();
        const win = fakeWin('w1');
        stack.addWindow(win);

        stack.alignFocusedColumn('left');

        expect(created[0].alignFocusedColumn).toHaveBeenCalledWith('left');
    });
});

describe('StripStack.adopt', () => {
    function buildRow(index: number, ids: string[]): AdoptionBuildRow {
        return {
            index,
            focusWindowId: null,
            floating: [],
            columns: ids.map((id) => ({ width: 400, align: null, tiles: [{ win: fakeWin(id), height: 1000 }] })),
        };
    }

    it('creates rows at the given indices and makes the given row active without switching', () => {
        const onActive = vi.fn();
        const onSnapshot = vi.fn();
        const { marks, log } = trackedMarks();
        const { stack, created } = makeStack({}, onActive, onSnapshot, marks);
        const above = buildRow(-1, ['w1']);
        const below = buildRow(2, ['w2']);

        const count = stack.adopt([above, below], 2);

        expect(created).toHaveLength(3); // strip 0 (eager), -1, 2
        expect(created[1].adoptColumns).toHaveBeenCalledWith(above, expect.anything());
        expect(created[2].adoptColumns).toHaveBeenCalledWith(below, expect.anything());
        expect(stack.activeIndex()).toBe(2);
        expect(stack.stripIndexOf('w1')).toBe(-1);
        expect(stack.stripIndexOf('w2')).toBe(2);
        expect(onActive).not.toHaveBeenCalled();
        expect(onSnapshot).not.toHaveBeenCalled();
        expect(log).toEqual(['batch', 'add w1 skipTaskbar', 'remove w2 skipTaskbar', 'end']);
        expect(created[1].setSkipTaskbar).toHaveBeenCalledWith(true);
        expect(created[2].setSkipTaskbar).toHaveBeenCalledWith(false);
        expect(count).toEqual({ written: 2, inPlace: 2 });
    });

    it('renders every row once at its resting offset and prunes the empty strip 0', () => {
        const { stack, created } = makeStack();

        stack.adopt([buildRow(-1, ['w1']), buildRow(2, ['w2'])], 2);

        expect(created[0].renderAdopted).not.toHaveBeenCalled();
        expect(created[1].renderAdopted).toHaveBeenCalledTimes(1);
        expect(created[1].renderAdopted).toHaveBeenCalledWith(3000); // camera 2000 − (−1 × 1000)
        expect(created[2].renderAdopted).toHaveBeenCalledWith(0);
        for (const strip of created) {
            expect(strip.render).not.toHaveBeenCalled();
            expect(strip.addWindow).not.toHaveBeenCalled();
            expect(strip.activateWindow).not.toHaveBeenCalled();
        }
    });

    it('keeps an empty active row', () => {
        const { stack, created } = makeStack();

        stack.adopt([buildRow(0, ['w1'])], 1);

        expect(stack.activeIndex()).toBe(1);
        expect(created).toHaveLength(2);
        expect(created[1].renderAdopted).toHaveBeenCalledWith(0);
        expect(created[0].renderAdopted).toHaveBeenCalledWith(1000);
    });

    it('skips a stack that already holds a window', () => {
        const { stack, created } = makeStack();
        stack.addWindow(fakeWin('x'));

        expect(stack.adopt([buildRow(0, ['w1'])], 0)).toBeNull();
        expect(created[0].adoptColumns).not.toHaveBeenCalled();
    });
});

describe('StripStack free-floating windows', () => {
    it('adopts a floating window into its row and parks it there', () => {
        const marks = createMemoryWindowMarks();
        const { stack } = makeStack({}, undefined, undefined, marks);
        const f = floatingWin('f', { x: 100, y: 1100, width: 400, height: 300 });

        stack.adopt(
            [
                { index: 0, columns: [], focusWindowId: null, floating: [] },
                {
                    index: 1,
                    columns: [],
                    focusWindowId: null,
                    floating: [{ win: f.win, resting: { x: 100, y: 100, width: 400, height: 300 } }],
                },
            ],
            0,
        );

        expect(stack.stripIndexOf('f')).toBe(1);
        expect(f.frame()).toEqual({ x: 100, y: 1100, width: 400, height: 300 });
        expect(marks.has('f', 'skipTaskbar')).toBe(true);
    });

    it('adopts a stack of floating windows only: prunes strip 0 and rests the window unparked', () => {
        const marks = createMemoryWindowMarks();
        const { stack } = makeStack({}, undefined, undefined, marks);
        const f = floatingWin('f', { x: 100, y: 1100, width: 400, height: 300 });
        const resting = { x: 100, y: 100, width: 400, height: 300 };

        stack.adopt([{ index: 1, columns: [], focusWindowId: null, floating: [{ win: f.win, resting }] }], 1);

        expect(stack.snapshotStack('act', 'desk').rows.map((row) => row.index)).toEqual([1]);
        expect(stack.stripIndexOf('f')).toBe(1);
        expect(f.frame()).toEqual(resting);
        expect(marks.has('f', 'skipTaskbar')).toBe(false);
    });

    it('skips adoption when the stack already holds a floating window', () => {
        const { stack } = makeStack();
        stack.addFloating(floatingWin('f').win);

        expect(stack.adopt([], 0)).toBeNull();
    });

    it('assigns a floating window to the active row at its current frame', () => {
        const { stack } = makeStack();
        const f = floatingWin('f');

        stack.addFloating(f.win);

        expect(stack.stripIndexOf('f')).toBe(0);
        expect(stack.isTiled('f')).toBe(false);
        expect(f.setSkipTaskbar).toHaveBeenCalledWith(false);
    });

    it('parks a floating window with its row and brings it back on return', () => {
        const { stack } = makeStack({ animationDurationMs: 0 });
        const f = floatingWin('f');
        stack.addFloating(f.win);

        stack.stripDown();
        expect(f.frame()).toEqual({ x: 100, y: -900, width: 400, height: 300 });
        expect(f.setSkipTaskbar).toHaveBeenLastCalledWith(true);

        stack.stripUp();
        expect(f.frame()).toEqual({ x: 100, y: 100, width: 400, height: 300 });
        expect(f.setSkipTaskbar).toHaveBeenLastCalledWith(false);
    });

    it('marks and unmarks a parked floating window', () => {
        const marks = createMemoryWindowMarks();
        const { stack } = makeStack({ animationDurationMs: 0 }, undefined, undefined, marks);
        stack.addFloating(floatingWin('f').win);

        stack.stripDown();
        expect(marks.has('f', 'skipTaskbar')).toBe(true);

        stack.stripUp();
        expect(marks.has('f', 'skipTaskbar')).toBe(false);
    });

    it('captures a user move as the new resting rect when the row is left', () => {
        const { stack } = makeStack({ animationDurationMs: 0 });
        const f = floatingWin('f');
        stack.addFloating(f.win);
        f.win.setFrameGeometry({ x: 500, y: 200, width: 400, height: 300 }); // the user moved it

        stack.stripDown();
        stack.stripUp();

        expect(f.frame()).toEqual({ x: 500, y: 200, width: 400, height: 300 });
    });

    it('does not move a floating window while its row stays active', () => {
        const { stack } = makeStack();
        const f = floatingWin('f');
        stack.addFloating(f.win);

        stack.render();
        stack.shiftViewportRight();

        expect(f.setFrameGeometry).not.toHaveBeenCalled();
    });

    it('keeps a row holding only a floating window', () => {
        const { stack, created } = makeStack({ animationDurationMs: 0 });
        created[0].isEmpty.mockReturnValue(false); // row 0 has a tile, so leaving it won't prune it
        stack.stripDown();
        stack.addFloating(floatingWin('f').win);

        stack.stripUp();
        stack.stripDown();

        expect(created).toHaveLength(2); // row 1 was not pruned and re-created
        expect(stack.stripIndexOf('f')).toBe(1);
    });

    it('prunes the row once its last floating window is removed and it is inactive', () => {
        const { stack, created } = makeStack({ animationDurationMs: 0 });
        created[0].isEmpty.mockReturnValue(false); // row 0 has a tile, so leaving it won't prune it
        stack.stripDown();
        const f = floatingWin('f');
        stack.addFloating(f.win);
        stack.stripUp();

        stack.removeWindow(f.win);
        stack.stripDown();

        expect(created).toHaveLength(3); // row 1 was pruned, then created again
    });

    it('pages to the row of an activated floating window', () => {
        const { stack } = makeStack({ animationDurationMs: 0 });
        stack.stripDown();
        const f = floatingWin('f');
        stack.addFloating(f.win);
        stack.stripUp();

        expect(f.frame().y).toBe(1100); // parked one row below the camera

        stack.activateWindow(f.win);

        expect(stack.activeIndex()).toBe(1);
        expect(f.frame().y).toBe(100);
    });

    it('moves the active floating window to the row above and follows it without moving it', () => {
        const { stack, workspaceAdapter, created } = makeStack({ animationDurationMs: 0 });
        const f = floatingWin('f');
        stack.addFloating(f.win);
        workspaceAdapter.active = f.win;
        f.setFrameGeometry.mockClear();

        stack.moveWindowToStripAbove();

        expect(stack.activeIndex()).toBe(-1);
        expect(stack.stripIndexOf('f')).toBe(-1);
        expect(f.setFrameGeometry).not.toHaveBeenCalled();
        expect(created[0].detachFocusedTile).not.toHaveBeenCalled();
    });

    it('moves the active floating window with the column shortcut too', () => {
        const { stack, workspaceAdapter, created } = makeStack({ animationDurationMs: 0 });
        const f = floatingWin('f');
        stack.addFloating(f.win);
        workspaceAdapter.active = f.win;

        stack.moveColumnToStripBelow();

        expect(stack.activeIndex()).toBe(1);
        expect(stack.stripIndexOf('f')).toBe(1);
        expect(created[0].detachFocusedColumn).not.toHaveBeenCalled();
    });

    it('keeps the moved floating window out of the transition animation', () => {
        vi.useFakeTimers();
        vi.setSystemTime(0);
        try {
            const { stack, workspaceAdapter, timer } = makeStack({ animationDurationMs: 100 });
            const f = floatingWin('f');
            stack.addFloating(f.win);
            workspaceAdapter.active = f.win;
            f.setFrameGeometry.mockClear();

            stack.moveWindowToStripAbove();
            vi.setSystemTime(50);
            timer.fire(); // mid-animation tick
            vi.setSystemTime(100);
            timer.fire();

            expect(f.setFrameGeometry).not.toHaveBeenCalled();
            expect(f.frame()).toEqual({ x: 100, y: 100, width: 400, height: 300 });
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the rect captured at the move when the row is left mid-animation', () => {
        vi.useFakeTimers();
        vi.setSystemTime(0);
        try {
            const { stack, workspaceAdapter, timer, created } = makeStack({ animationDurationMs: 100 });
            created[0].isEmpty.mockReturnValue(false);
            const f = floatingWin('f');
            stack.addFloating(f.win);
            workspaceAdapter.active = f.win;
            f.win.setFrameGeometry({ x: 500, y: 200, width: 400, height: 300 }); // the user moved it

            stack.moveWindowToStripAbove(); // 0 -> -1, still animating when we leave -1 again
            stack.stripDown();
            vi.setSystemTime(100);
            timer.fire();
            stack.stripUp();
            vi.setSystemTime(200);
            timer.fire();

            expect(stack.activeIndex()).toBe(-1);
            expect(f.frame()).toEqual({ x: 500, y: 200, width: 400, height: 300 });
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not capture a mid-animation frame as the resting rect', () => {
        vi.useFakeTimers();
        vi.setSystemTime(0);
        try {
            const { stack, timer, created } = makeStack({ animationDurationMs: 100 });
            created[0].isEmpty.mockReturnValue(false);
            stack.stripDown();
            vi.setSystemTime(100);
            timer.fire();
            const f = floatingWin('f');
            stack.addFloating(f.win); // rests at (100, 100) in row 1
            stack.stripUp();
            vi.setSystemTime(200);
            timer.fire();
            stack.stripDown(); // row 1 slides in
            vi.setSystemTime(250);
            timer.fire();
            expect(f.frame().y).toBeGreaterThan(100); // mid-flight, not at rest
            expect(f.frame().y).toBeLessThan(1100);

            stack.stripDown(); // leave row 1 while it is still animating
            vi.setSystemTime(350);
            timer.fire();
            stack.stripUp();
            vi.setSystemTime(450);
            timer.fire();

            expect(stack.activeIndex()).toBe(1);
            expect(f.frame()).toEqual({ x: 100, y: 100, width: 400, height: 300 });
        } finally {
            vi.useRealTimers();
        }
    });

    it('snaps a floating window in an uninvolved row to its resting offset', () => {
        const { stack, created } = makeStack({ animationDurationMs: 0 });
        created[0].isEmpty.mockReturnValue(false);
        stack.stripDown();
        created[1].isEmpty.mockReturnValue(false);
        stack.stripDown();
        const f = floatingWin('f');
        stack.addFloating(f.win); // row 2
        stack.stripUp();
        stack.stripUp();
        expect(f.frame().y).toBe(2100);

        stack.stripDown(); // 0 -> 1: row 2 is neither the old nor the new row

        expect(f.frame()).toEqual({ x: 100, y: 1100, width: 400, height: 300 });
    });

    it('carries the transient children of a parked floating window', () => {
        const moveChildren = vi.fn();
        const links = { moveChildren } as unknown as TransientLinks;
        const { stack } = makeStack({ animationDurationMs: 0 }, undefined, undefined, undefined, links);
        stack.addFloating(floatingWin('f').win);

        stack.stripDown();

        expect(moveChildren).toHaveBeenCalledWith('f', 0, -1000);
    });

    it('does not rewrite a parked window that is already at its placed rect', () => {
        const { stack, created } = makeStack({ animationDurationMs: 0 });
        created[0].isEmpty.mockReturnValue(false);
        stack.stripDown();
        created[1].isEmpty.mockReturnValue(false);
        stack.stripDown();
        const f = floatingWin('f');
        stack.addFloating(f.win); // row 2
        stack.stripUp();
        stack.stripUp();
        f.win.setFrameGeometry({ x: 100, y: 1100, width: 400, height: 300 }); // where a 0 -> 1 switch places it
        f.setFrameGeometry.mockClear();

        stack.stripDown();

        expect(f.setFrameGeometry).not.toHaveBeenCalled();
    });

    it('returns a moved floating window to the position the user gave it', () => {
        const { stack, workspaceAdapter } = makeStack({ animationDurationMs: 0 });
        const f = floatingWin('f');
        stack.addFloating(f.win);
        workspaceAdapter.active = f.win;
        f.win.setFrameGeometry({ x: 500, y: 200, width: 400, height: 300 });

        stack.moveWindowToStripAbove();
        stack.stripDown();
        stack.stripUp();

        expect(stack.activeIndex()).toBe(-1);
        expect(f.frame()).toEqual({ x: 500, y: 200, width: 400, height: 300 });
    });

    it('shows a moved floating window in the taskbar and parks it with its new row', () => {
        const marks = createMemoryWindowMarks();
        const { stack, workspaceAdapter } = makeStack({ animationDurationMs: 0 }, undefined, undefined, marks);
        const f = floatingWin('f');
        stack.addFloating(f.win);
        workspaceAdapter.active = f.win;

        stack.moveWindowToStripAbove();

        expect(f.setSkipTaskbar).not.toHaveBeenCalledWith(true);
        expect(f.setSkipTaskbar).toHaveBeenLastCalledWith(false);
        expect(marks.has('f', 'skipTaskbar')).toBe(false);

        stack.stripDown();

        expect(f.setSkipTaskbar).toHaveBeenLastCalledWith(true);
        expect(marks.has('f', 'skipTaskbar')).toBe(true);
    });

    it('refocuses the row when the active floating window closes', () => {
        const { stack, created } = makeStack();
        const f = floatingWin('f');
        stack.addFloating(f.win);

        stack.removeWindow(f.win, true);

        expect(created[0].activateFocused).toHaveBeenCalled();
        expect(stack.stripIndexOf('f')).toBeNull();
    });
});
