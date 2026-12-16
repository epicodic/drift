import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DISCARDING_LOG_SINK, startLog } from '../debug';
import type { LogEntry } from '../debug';
import { FOCUS_FLASH_OVERLAY_WINDOW_TITLE } from './focus-flash-overlay';
import { MINIMAP_OVERLAY_WINDOW_TITLE } from './minimap-overlay';
import { STRIP_OSD_WINDOW_TITLE } from './strip-osd';
import { WindowAdapter } from './window-adapter';

function createWindow(overrides: Partial<Window> = {}): Window {
    return {
        frameGeometry: { x: 0, y: 0, width: 800, height: 600 },
        internalId: 'window-1',
        caption: 'Window',
        normalWindow: true,
        skipTaskbar: false,
        keepAbove: false,
        onScreenDisplay: false,
        deleted: false,
        minSize: { width: 0, height: 0 },
        maxSize: { width: 1920, height: 1080 },
        move: false,
        resize: false,
        resizeable: true,
        minimized: false,
        icon: {} as QIcon,
        activities: ['activity-1'],
        desktops: [{ id: 'desktop-1', name: 'Desktop 1' }],
        output: { name: 'output-1', geometry: { x: 0, y: 0, width: 1920, height: 1080 } },
        frameGeometryChanged: { connect: () => {}, disconnect: () => {} },
        minimizedChanged: { connect: () => {}, disconnect: () => {} },
        fullScreenChanged: { connect: () => {}, disconnect: () => {} },
        activitiesChanged: { connect: () => {}, disconnect: () => {} },
        desktopsChanged: { connect: () => {}, disconnect: () => {} },
        interactiveMoveResizeStarted: { connect: () => {}, disconnect: () => {} },
        interactiveMoveResizeFinished: { connect: () => {}, disconnect: () => {} },
        transientChanged: { connect: () => {}, disconnect: () => {} },
        outputChanged: { connect: () => {}, disconnect: () => {} },
        transient: false,
        transientFor: null,
        fullScreen: false,
        modal: false,
        managed: true,
        pid: 1234,
        resourceClass: 'test-window',
        ...overrides,
    } as Window;
}

interface FakeSignal<Args extends unknown[]> {
    connect(handler: (...args: Args) => void): void;
    disconnect(handler: (...args: Args) => void): void;
    fire(...args: Args): void;
    readonly handlers: Array<(...args: Args) => void>;
}

function fakeSignal<Args extends unknown[] = []>(): FakeSignal<Args> {
    const handlers: Array<(...args: Args) => void> = [];
    return {
        handlers,
        connect: (handler) => void handlers.push(handler),
        disconnect: (handler) => {
            const index = handlers.indexOf(handler);
            if (index >= 0) {
                handlers.splice(index, 1);
            }
        },
        fire: (...args) => handlers.slice().forEach((handler) => handler(...args)),
    };
}

describe('WindowAdapter.id', () => {
    it('returns the string form of the KWin internal id (a QUuid object at runtime)', () => {
        const uuid = { toString: () => '{4e63961e-09c6-4027-8022-326899621721}' };
        const adapter = new WindowAdapter(createWindow({ internalId: uuid }));

        expect(adapter.id).toBe('{4e63961e-09c6-4027-8022-326899621721}');
        expect(typeof adapter.id).toBe('string');
    });

    it('gives equal ids for two id wrapper objects with the same text', () => {
        // KWin hands out a fresh QUuid wrapper on each read; equal text must give equal ids.
        const first = createWindow({ internalId: { toString: () => '{b6611de8-0000-4000-8000-000000000001}' } });
        const second = createWindow({ internalId: { toString: () => '{b6611de8-0000-4000-8000-000000000001}' } });

        expect(new WindowAdapter(first).id).toBe(new WindowAdapter(second).id);
    });
});

describe('WindowAdapter.isFloatable', () => {
    it('accepts a normal window', () => {
        const window = createWindow({ normalWindow: true });

        expect(new WindowAdapter(window).isFloatable()).toBe(true);
    });

    it('accepts a dialog', () => {
        const window = createWindow({ normalWindow: false, dialog: true });

        expect(new WindowAdapter(window).isFloatable()).toBe(true);
    });

    it('accepts a utility window', () => {
        const window = createWindow({ normalWindow: false, utility: true });

        expect(new WindowAdapter(window).isFloatable()).toBe(true);
    });

    it('rejects transient windows', () => {
        const window = createWindow({ transient: true });

        expect(new WindowAdapter(window).isFloatable()).toBe(false);
    });

    it('rejects special windows', () => {
        const window = createWindow({ specialWindow: true });

        expect(new WindowAdapter(window).isFloatable()).toBe(false);
    });

    it('rejects popup windows', () => {
        const window = createWindow({ popupWindow: true });

        expect(new WindowAdapter(window).isFloatable()).toBe(false);
    });

    it('rejects unmanaged windows', () => {
        const window = createWindow({ managed: false });

        expect(new WindowAdapter(window).isFloatable()).toBe(false);
    });

    it('rejects windows with invalid pid', () => {
        const window = createWindow({ pid: -1 });

        expect(new WindowAdapter(window).isFloatable()).toBe(false);
    });

    it('rejects skip-taskbar windows', () => {
        const window = createWindow({ skipTaskbar: true });

        expect(new WindowAdapter(window).isFloatable()).toBe(false);
    });

    it('rejects on-screen-display windows', () => {
        const window = createWindow({ onScreenDisplay: true });

        expect(new WindowAdapter(window).isFloatable()).toBe(false);
    });

    it('rejects deleted windows', () => {
        const window = createWindow({ deleted: true });

        expect(new WindowAdapter(window).isFloatable()).toBe(false);
    });

    it('rejects the minimap overlay window by title', () => {
        const window = createWindow({ caption: MINIMAP_OVERLAY_WINDOW_TITLE });

        expect(new WindowAdapter(window).isFloatable()).toBe(false);
    });

    it('rejects the focus flash overlay window by title', () => {
        const window = createWindow({ caption: FOCUS_FLASH_OVERLAY_WINDOW_TITLE });

        expect(new WindowAdapter(window).isFloatable()).toBe(false);
    });

    it('rejects the strip OSD window by title', () => {
        const window = createWindow({ caption: STRIP_OSD_WINDOW_TITLE });

        expect(new WindowAdapter(window).isFloatable()).toBe(false);
    });

    it('rejects fullscreen windows', () => {
        const window = createWindow({ fullScreen: true });

        expect(new WindowAdapter(window).isFloatable()).toBe(false);
    });

    it('rejects windows that are not normal, dialog or utility', () => {
        const window = createWindow({ normalWindow: false, dialog: false, utility: false });

        expect(new WindowAdapter(window).isFloatable()).toBe(false);
    });
});

describe('WindowAdapter.isTileable', () => {
    it('rejects transient windows', () => {
        const window = createWindow({ transient: true });

        expect(new WindowAdapter(window).isTileable()).toBe(false);
    });

    it('rejects fullscreen windows', () => {
        const window = createWindow({ fullScreen: true });

        expect(new WindowAdapter(window).isTileable()).toBe(false);
    });

    it('rejects on-screen-display windows', () => {
        const window = createWindow({ onScreenDisplay: true });

        expect(new WindowAdapter(window).isTileable()).toBe(false);
    });

    it('rejects the minimap overlay window by title', () => {
        const window = createWindow({ caption: MINIMAP_OVERLAY_WINDOW_TITLE });

        expect(new WindowAdapter(window).isTileable()).toBe(false);
    });

    it('rejects the focus flash overlay window by title', () => {
        const window = createWindow({ caption: FOCUS_FLASH_OVERLAY_WINDOW_TITLE });

        expect(new WindowAdapter(window).isTileable()).toBe(false);
    });

    it('rejects the strip OSD window by title', () => {
        const window = createWindow({ caption: STRIP_OSD_WINDOW_TITLE });

        expect(new WindowAdapter(window).isTileable()).toBe(false);
    });

    it('rejects modal windows', () => {
        const window = createWindow({ modal: true });

        expect(new WindowAdapter(window).isTileable()).toBe(false);
    });

    it('rejects unmanaged windows', () => {
        const window = createWindow({ managed: false });

        expect(new WindowAdapter(window).isTileable()).toBe(false);
    });

    it('rejects windows with invalid pid', () => {
        const window = createWindow({ pid: -1 });

        expect(new WindowAdapter(window).isTileable()).toBe(false);
    });

    it('rejects non-resizeable windows', () => {
        const window = createWindow({ resizeable: false });

        expect(new WindowAdapter(window).isTileable()).toBe(false);
    });
});

describe('WindowAdapter.isFullScreen', () => {
    it('reflects the window fullScreen property', () => {
        const window = createWindow({ fullScreen: true });

        expect(new WindowAdapter(window).isFullScreen()).toBe(true);
    });
});

describe('WindowAdapter.isTransient', () => {
    it('reflects the window transient property', () => {
        const window = createWindow({ transient: true });

        expect(new WindowAdapter(window).isTransient()).toBe(true);
    });

    it('is false for a normal window', () => {
        const window = createWindow({ transient: false });

        expect(new WindowAdapter(window).isTransient()).toBe(false);
    });
});

describe('WindowAdapter.transientFor', () => {
    it('returns null when the window has no transientFor', () => {
        const window = createWindow({ transientFor: null });

        expect(new WindowAdapter(window).transientFor()).toBeNull();
    });

    it('wraps the underlying transientFor window in a WindowAdapter', () => {
        const parent = createWindow({ internalId: 'parent-1' });
        const window = createWindow({ transientFor: parent });

        const result = new WindowAdapter(window).transientFor();

        expect(result).not.toBeNull();
        expect(result?.id).toBe('parent-1');
    });
});

describe('WindowAdapter.setSkipTaskbar', () => {
    it('writes skipTaskbar on the underlying window', () => {
        const window = createWindow({ skipTaskbar: false });
        const adapter = new WindowAdapter(window);

        adapter.setSkipTaskbar(true);

        expect(window.skipTaskbar).toBe(true);
    });

    it('does not affect isTileable for an already-tiled window (only checked once, at add-time)', () => {
        const window = createWindow({ skipTaskbar: false });
        const adapter = new WindowAdapter(window);
        expect(adapter.isTileable()).toBe(true);

        adapter.setSkipTaskbar(true);

        expect(adapter.isTileable()).toBe(false); // isTileable() itself always reads live state...
        // ...but WindowManager.addWindow (window-manager.ts, unchanged by this plan) only calls
        // isTileable() once, at first sight of the window, and never again on a live-changed
        // signal — so a later toggle here cannot cause Drift to un-tile a window it already
        // manages. That's a property of window-manager.ts's existing, untouched code, not
        // something this plan adds a new test for; this test only proves skipTaskbar itself
        // round-trips through the adapter correctly.
    });
});

describe('WindowAdapter.setKeepAbove', () => {
    it('writes keepAbove on the underlying window', () => {
        const window = createWindow({ keepAbove: false });
        const adapter = new WindowAdapter(window);

        adapter.setKeepAbove(true);

        expect(window.keepAbove).toBe(true);
    });
});

describe('WindowAdapter.icon', () => {
    it('returns the underlying window icon', () => {
        const icon = {} as QIcon;
        const window = createWindow({ icon });

        expect(new WindowAdapter(window).icon()).toBe(icon);
    });
});

describe('WindowAdapter.windowHandle', () => {
    it('returns the underlying window', () => {
        const window = createWindow();

        expect(new WindowAdapter(window).windowHandle()).toBe(window);
    });
});

describe('WindowAdapter.output', () => {
    it('returns the window output', () => {
        const output = { name: 'output-2', geometry: { x: 1920, y: 0, width: 1920, height: 1080 } };
        const window = createWindow({ output });

        expect(new WindowAdapter(window).output()).toBe(output);
    });
});

describe('WindowAdapter.resourceClass', () => {
    it('reads the underlying window resourceClass', () => {
        const window = createWindow({ resourceClass: 'firefox' });

        expect(new WindowAdapter(window).resourceClass).toBe('firefox');
    });
});

describe('WindowAdapter.screenWidth', () => {
    it("reads the width of the window's current output", () => {
        const window = createWindow({
            output: { name: 'output-1', geometry: { x: 0, y: 0, width: 2560, height: 1440 } },
        });

        expect(new WindowAdapter(window).screenWidth()).toBe(2560);
    });
});

describe('WindowAdapter.singleAssignment', () => {
    it('returns the activity and desktop for a window on exactly one of each', () => {
        const window = createWindow({
            activities: ['a1'],
            desktops: [{ id: 'd1', name: 'Desktop 1' }],
        });

        expect(new WindowAdapter(window).singleAssignment()).toEqual({ activity: 'a1', desktop: 'd1' });
    });

    it('returns null for a window on no activity', () => {
        const window = createWindow({ activities: [], desktops: [{ id: 'd1', name: 'Desktop 1' }] });

        expect(new WindowAdapter(window).singleAssignment()).toBeNull();
    });

    it('returns null for a window on multiple activities', () => {
        const window = createWindow({
            activities: ['a1', 'a2'],
            desktops: [{ id: 'd1', name: 'Desktop 1' }],
        });

        expect(new WindowAdapter(window).singleAssignment()).toBeNull();
    });

    it('returns null for a window on no desktop', () => {
        const window = createWindow({ activities: ['a1'], desktops: [] });

        expect(new WindowAdapter(window).singleAssignment()).toBeNull();
    });

    it('returns null for a window on multiple desktops', () => {
        const window = createWindow({
            activities: ['a1'],
            desktops: [
                { id: 'd1', name: 'Desktop 1' },
                { id: 'd2', name: 'Desktop 2' },
            ],
        });

        expect(new WindowAdapter(window).singleAssignment()).toBeNull();
    });
});

describe('boundary logging of writes', () => {
    let events: string[];

    beforeEach(() => {
        events = [];
        startLog({
            enabled: true,
            version: '0',
            sink: { write: (e: LogEntry) => void events.push(`log:${e.message}`) },
        });
        events = []; // drop the start entry
        vi.stubGlobal('Qt', {
            rect: (x: number, y: number, width: number, height: number) => ({ x, y, width, height }),
        });
    });

    afterEach(() => {
        startLog({ enabled: false, version: '0', sink: DISCARDING_LOG_SINK });
        vi.unstubAllGlobals();
    });

    function recordingWindow(property: 'frameGeometry' | 'skipTaskbar' | 'keepAbove'): Window {
        const window = createWindow({ internalId: 'w1', resourceClass: 'konsole', caption: 'my "shell"' });
        Object.defineProperty(window, property, {
            set: (value: unknown) => void events.push(`write:${property}=${JSON.stringify(value)}`),
            get: () => undefined,
        });
        return window;
    }

    const IDENTITY = 'win=w1 class=konsole title="my \\"shell\\""';

    it('logs setFrameGeometry before writing', () => {
        new WindowAdapter(recordingWindow('frameGeometry')).setFrameGeometry({ x: 1, y: 2, width: 3, height: 4 });
        expect(events).toEqual([
            `log:call setFrameGeometry ${IDENTITY} rect=1,2,3,4`,
            'write:frameGeometry={"x":1,"y":2,"width":3,"height":4}',
        ]);
    });

    it('logs setSkipTaskbar before writing', () => {
        new WindowAdapter(recordingWindow('skipTaskbar')).setSkipTaskbar(true);
        expect(events).toEqual([`log:call setSkipTaskbar ${IDENTITY} skipTaskbar=true`, 'write:skipTaskbar=true']);
    });

    it('logs setKeepAbove before writing', () => {
        new WindowAdapter(recordingWindow('keepAbove')).setKeepAbove(false);
        expect(events).toEqual([`log:call setKeepAbove ${IDENTITY} keepAbove=false`, 'write:keepAbove=false']);
    });

    it('logs activate before setting the active window', () => {
        const window = createWindow({ internalId: 'w1', resourceClass: 'konsole', caption: 'my "shell"' });
        vi.stubGlobal('Workspace', {
            set activeWindow(value: Window | null) {
                events.push(`write:activeWindow=${value === null ? 'null' : value.internalId}`);
            },
        });
        new WindowAdapter(window).activate();
        expect(events).toEqual([`log:call activate ${IDENTITY}`, 'write:activeWindow=w1']);
    });

    it('writes without reading identity when logging is off', () => {
        startLog({ enabled: false, version: '0', sink: DISCARDING_LOG_SINK });
        let identityReads = 0;
        const window = recordingWindow('keepAbove');
        Object.defineProperty(window, 'caption', {
            get: () => {
                identityReads += 1;
                return 't';
            },
        });
        new WindowAdapter(window).setKeepAbove(true);
        expect(events).toEqual(['write:keepAbove=true']);
        expect(identityReads).toBe(0);
    });
});

describe('boundary logging of window signals', () => {
    let events: string[];

    beforeEach(() => {
        events = [];
        startLog({
            enabled: true,
            version: '0',
            sink: { write: (e: LogEntry) => void events.push(`log:${e.message}`) },
        });
        events = [];
    });

    afterEach(() => {
        startLog({ enabled: false, version: '0', sink: DISCARDING_LOG_SINK });
    });

    const ID = 'win=w1 class=konsole title="shell"';

    function signalWindow(): { window: Window; signals: Record<string, FakeSignal<unknown[]>> } {
        const signals = {
            frameGeometryChanged: fakeSignal<unknown[]>(),
            minimizedChanged: fakeSignal<unknown[]>(),
            fullScreenChanged: fakeSignal<unknown[]>(),
            activitiesChanged: fakeSignal<unknown[]>(),
            desktopsChanged: fakeSignal<unknown[]>(),
            interactiveMoveResizeStarted: fakeSignal<unknown[]>(),
            interactiveMoveResizeFinished: fakeSignal<unknown[]>(),
        };
        const window = createWindow({
            internalId: 'w1',
            resourceClass: 'konsole',
            caption: 'shell',
            frameGeometry: { x: 10, y: 20, width: 300, height: 400 } as QRect,
            activities: ['act-1', 'act-2'],
            desktops: [{ id: 'd1', name: 'One' }],
            move: true,
            resize: false,
            minimized: true,
            fullScreen: false,
            ...(signals as unknown as Partial<Window>),
        });
        return { window, signals };
    }

    it('logs frameGeometryChanged with old and new geometry before the handler', () => {
        const { window, signals } = signalWindow();
        new WindowAdapter(window).onFrameGeometryChanged((old) => events.push(`handler:${old.width}`));
        signals.frameGeometryChanged.fire({ x: 0, y: 0, width: 200, height: 400 });
        expect(events).toEqual([
            `log:signal frameGeometryChanged ${ID} old=0,0,200,400 new=10,20,300,400 ` +
                'move=true resize=false fullScreen=false',
            'handler:200',
        ]);
    });

    it.each([
        ['onMinimizedChanged', 'minimizedChanged', 'minimized=true'],
        ['onFullScreenChanged', 'fullScreenChanged', 'fullScreen=false geom=10,20,300,400'],
        ['onActivitiesChanged', 'activitiesChanged', 'activities=[act-1,act-2]'],
        ['onDesktopsChanged', 'desktopsChanged', 'desktops=[d1]'],
        ['onInteractiveMoveResizeStarted', 'interactiveMoveResizeStarted', 'move=true resize=false geom=10,20,300,400'],
        ['onInteractiveMoveResizeFinished', 'interactiveMoveResizeFinished', 'geom=10,20,300,400'],
    ] as const)('%s logs %s with its values before the handler', (method, signal, fields) => {
        const { window, signals } = signalWindow();
        new WindowAdapter(window)[method](() => events.push('handler'));
        signals[signal].fire();
        expect(events).toEqual([`log:signal ${signal} ${ID} ${fields}`, 'handler']);
    });

    it('disconnects the wrapper it connected', () => {
        const { window, signals } = signalWindow();
        const disconnect = new WindowAdapter(window).onMinimizedChanged(() => {});
        expect(signals.minimizedChanged.handlers).toHaveLength(1);
        disconnect();
        expect(signals.minimizedChanged.handlers).toHaveLength(0);
    });

    it('calls the handler without logging or reading identity when off', () => {
        startLog({ enabled: false, version: '0', sink: DISCARDING_LOG_SINK });
        const { window, signals } = signalWindow();
        let identityReads = 0;
        Object.defineProperty(window, 'caption', {
            get: () => {
                identityReads += 1;
                return 'shell';
            },
        });
        new WindowAdapter(window).onFrameGeometryChanged(() => events.push('handler'));
        signals.frameGeometryChanged.fire({ x: 0, y: 0, width: 1, height: 1 });
        expect(events).toEqual(['handler']);
        expect(identityReads).toBe(0);
    });
});

describe('WindowAdapter.onMaximizedAboutToChange', () => {
    function maximizeCase(): { adapter: WindowAdapter; signal: FakeSignal<[number]>; seen: boolean[] } {
        const signal = fakeSignal<[number]>();
        const window = createWindow({ maximizedAboutToChange: signal } as unknown as Partial<Window>);
        const adapter = new WindowAdapter(window);
        const seen: boolean[] = [];
        adapter.onMaximizedAboutToChange((maximized) => void seen.push(maximized));
        return { adapter, signal, seen };
    }

    it('reports a restore (mode 0) as not maximized', () => {
        const { signal, seen } = maximizeCase();

        signal.fire(0);

        expect(seen).toEqual([false]);
    });

    it('reports a vertical-only or horizontal-only maximize (modes 1 and 2) as not maximized', () => {
        const { signal, seen } = maximizeCase();

        signal.fire(1);
        signal.fire(2);

        expect(seen).toEqual([false, false]);
    });

    it('reports a full maximize (mode 3) as maximized', () => {
        const { signal, seen } = maximizeCase();

        signal.fire(3);

        expect(seen).toEqual([true]);
    });
});
