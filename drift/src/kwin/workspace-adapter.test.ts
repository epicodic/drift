import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DISCARDING_LOG_SINK, startLog } from '../debug';
import type { LogEntry } from '../debug';
import type { WindowAdapter } from './window-adapter';
import { WorkspaceAdapter } from './workspace-adapter';

describe('WorkspaceAdapter boundary logging of writes', () => {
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
        vi.unstubAllGlobals();
    });

    it('logs clearActiveWindow with win=none before clearing', () => {
        vi.stubGlobal('Workspace', {
            set activeWindow(value: Window | null) {
                events.push(`write:activeWindow=${String(value)}`);
            },
        });
        new WorkspaceAdapter().clearActiveWindow();
        expect(events).toEqual(['log:call clearActiveWindow win=none', 'write:activeWindow=null']);
    });
});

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

function rawWindow(id: string, overrides: Record<string, unknown> = {}): Window {
    return {
        internalId: id,
        resourceClass: 'konsole',
        caption: `title ${id}`,
        transientFor: null,
        output: { name: 'DP-1', geometry: { x: 0, y: 0, width: 1920, height: 1080 } },
        desktops: [{ id: 'd1', name: 'One' }],
        activities: ['act-1'],
        frameGeometry: { x: 1, y: 2, width: 3, height: 4 },
        transientChanged: fakeSignal(),
        outputChanged: fakeSignal(),
        ...overrides,
    } as unknown as Window;
}

function stubWorkspace(): Record<string, FakeSignal<unknown[]>> & Record<string, unknown> {
    const workspace = {
        windowAdded: fakeSignal<unknown[]>(),
        windowRemoved: fakeSignal<unknown[]>(),
        windowActivated: fakeSignal<unknown[]>(),
        currentActivityChanged: fakeSignal<unknown[]>(),
        currentDesktopChanged: fakeSignal<unknown[]>(),
        activitiesChanged: fakeSignal<unknown[]>(),
        desktopsChanged: fakeSignal<unknown[]>(),
        currentActivity: 'act-2',
        currentDesktop: { id: 'd2', name: 'Two' },
        activities: ['act-1', 'act-2'],
        desktops: [
            { id: 'd1', name: 'One' },
            { id: 'd2', name: 'Two' },
        ],
    };
    vi.stubGlobal('Workspace', workspace);
    return workspace as unknown as Record<string, FakeSignal<unknown[]>> & Record<string, unknown>;
}

describe('WorkspaceAdapter boundary logging of signals', () => {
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
        vi.unstubAllGlobals();
    });

    it('logs windowAdded with transient parent, output, desktops, activities and geometry', () => {
        const workspace = stubWorkspace();
        const parent = rawWindow('p1');
        new WorkspaceAdapter().onWindowAdded((win: WindowAdapter) => events.push(`handler:${win.id}`));
        workspace.windowAdded.fire(rawWindow('w1', { transientFor: parent }));
        expect(events).toEqual([
            'log:signal windowAdded win=w1 class=konsole title="title w1" transientFor=p1 transientForClass=konsole ' +
                'transientForTitle="title p1" output=DP-1 desktops=[d1] activities=[act-1] geom=1,2,3,4',
            'handler:w1',
        ]);
    });

    it('still logs windowAdded identity and runs the handler when a field is unreadable', () => {
        const workspace = stubWorkspace();
        new WorkspaceAdapter().onWindowAdded((win: WindowAdapter) => events.push(`handler:${win.id}`));
        workspace.windowAdded.fire(rawWindow('w1', { output: null }));
        expect(events).toEqual([
            'log:signal windowAdded win=w1 class=konsole title="title w1" transientFor=none output=? ' +
                'desktops=[d1] activities=[act-1] geom=1,2,3,4',
            'handler:w1',
        ]);
    });

    it('logs windowRemoved and windowActivated, including activation of no window', () => {
        const workspace = stubWorkspace();
        const adapter = new WorkspaceAdapter();
        adapter.onWindowRemoved(() => events.push('removed'));
        adapter.onWindowActivated((win) => events.push(`activated:${win === null ? 'null' : win.id}`));
        workspace.windowRemoved.fire(rawWindow('w1'));
        workspace.windowActivated.fire(null);
        expect(events).toEqual([
            'log:signal windowRemoved win=w1 class=konsole title="title w1"',
            'removed',
            'log:signal windowActivated win=none',
            'activated:null',
        ]);
    });

    it('logs workspace-level changes with the values Drift reads', () => {
        const workspace = stubWorkspace();
        const adapter = new WorkspaceAdapter();
        adapter.onCurrentActivityChanged(() => events.push('h1'));
        adapter.onCurrentDesktopChanged(() => events.push('h2'));
        adapter.onActivitiesChanged(() => events.push('h3'));
        adapter.onDesktopsChanged(() => events.push('h4'));
        workspace.currentActivityChanged.fire();
        workspace.currentDesktopChanged.fire();
        workspace.activitiesChanged.fire();
        workspace.desktopsChanged.fire();
        expect(events).toEqual([
            'log:signal currentActivityChanged activity=act-2',
            'h1',
            'log:signal currentDesktopChanged desktop=d2',
            'h2',
            'log:signal activitiesChanged activities=[act-1,act-2]',
            'h3',
            'log:signal desktopsChanged desktops=[d1,d2]',
            'h4',
        ]);
    });

    it('connects transientChanged and outputChanged for logging when logging is on (DEC-6)', () => {
        const workspace = stubWorkspace();
        const window = rawWindow('w1') as unknown as Record<string, unknown>;
        new WorkspaceAdapter().onWindowAdded(() => {});
        workspace.windowAdded.fire(window);
        events = [];
        window.transientFor = rawWindow('p2');
        (window.transientChanged as FakeSignal<[]>).fire();
        window.output = { name: 'HDMI-1', geometry: { x: 0, y: 0, width: 1, height: 1 } };
        (window.outputChanged as FakeSignal<[]>).fire();
        expect(events).toEqual([
            'log:signal transientChanged win=w1 class=konsole title="title w1" transientFor=p2 ' +
                'transientForClass=konsole transientForTitle="title p2"',
            'log:signal outputChanged win=w1 class=konsole title="title w1" output=HDMI-1',
        ]);
    });

    it('makes no logging-only connection and logs nothing when logging is off', () => {
        startLog({ enabled: false, version: '0', sink: DISCARDING_LOG_SINK });
        const workspace = stubWorkspace();
        const window = rawWindow('w1') as unknown as Record<string, FakeSignal<[]>>;
        new WorkspaceAdapter().onWindowAdded(() => events.push('handler'));
        workspace.windowAdded.fire(window);
        expect(window.transientChanged.handlers).toHaveLength(0);
        expect(window.outputChanged.handlers).toHaveLength(0);
        expect(events).toEqual(['handler']);
    });

    it('still runs the handler when the KWin build lacks the logging-only signals', () => {
        const workspace = stubWorkspace();
        new WorkspaceAdapter().onWindowAdded(() => events.push('handler'));
        workspace.windowAdded.fire(rawWindow('w1', { transientChanged: undefined, outputChanged: undefined }));
        expect(events[events.length - 1]).toBe('handler');
        expect(events.some((e) => e.startsWith('log:logging-only connections failed win=w1'))).toBe(true);
    });
});

describe('WorkspaceAdapter.windowList', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('wraps every window KWin reports in stackingOrder', () => {
        vi.stubGlobal('Workspace', { stackingOrder: [rawWindow('{1}'), rawWindow('{2}')] });
        expect(new WorkspaceAdapter().windowList().map((w) => w.id)).toEqual(['{1}', '{2}']);
    });

    it('returns an empty list when KWin has no stackingOrder', () => {
        vi.stubGlobal('Workspace', {});
        expect(new WorkspaceAdapter().windowList()).toEqual([]);
    });

    it('returns an empty list when reading stackingOrder throws', () => {
        const workspace = {};
        Object.defineProperty(workspace, 'stackingOrder', {
            get() {
                throw new Error('boom');
            },
        });
        vi.stubGlobal('Workspace', workspace);
        expect(new WorkspaceAdapter().windowList()).toEqual([]);
    });
});

const WORKSPACE_SUBSCRIPTIONS = [
    ['onWindowAdded', 'windowAdded'],
    ['onWindowRemoved', 'windowRemoved'],
    ['onWindowActivated', 'windowActivated'],
    ['onCurrentActivityChanged', 'currentActivityChanged'],
    ['onCurrentDesktopChanged', 'currentDesktopChanged'],
    ['onActivitiesChanged', 'activitiesChanged'],
    ['onDesktopsChanged', 'desktopsChanged'],
] as const;

describe('WorkspaceAdapter disconnects', () => {
    beforeEach(() => {
        startLog({ enabled: true, version: '0', sink: { write: () => {} } });
    });

    afterEach(() => {
        startLog({ enabled: false, version: '0', sink: DISCARDING_LOG_SINK });
        vi.unstubAllGlobals();
    });

    it.each(WORKSPACE_SUBSCRIPTIONS)('%s returns a function that removes exactly its handler', (method, signal) => {
        const workspace = stubWorkspace();
        const adapter = new WorkspaceAdapter();
        const subscribe = adapter[method] as (handler: () => void) => () => void;

        const disconnect = subscribe.call(adapter, () => {});
        expect(workspace[signal].handlers).toHaveLength(1);

        disconnect();
        expect(workspace[signal].handlers).toHaveLength(0);
    });

    it("disconnects a window's logging-only connections when the window is removed", () => {
        const workspace = stubWorkspace();
        const adapter = new WorkspaceAdapter();
        adapter.onWindowAdded(() => {});
        adapter.onWindowRemoved(() => {});
        const raw = rawWindow('w1');
        const signals = raw as unknown as { transientChanged: FakeSignal<[]>; outputChanged: FakeSignal<[]> };

        workspace.windowAdded.fire(raw);
        expect(signals.transientChanged.handlers).toHaveLength(1);
        expect(signals.outputChanged.handlers).toHaveLength(1);

        workspace.windowRemoved.fire(raw);
        expect(signals.transientChanged.handlers).toHaveLength(0);
        expect(signals.outputChanged.handlers).toHaveLength(0);
    });

    it('dispose disconnects every remaining logging-only connection and is harmless twice', () => {
        const workspace = stubWorkspace();
        const adapter = new WorkspaceAdapter();
        adapter.onWindowAdded(() => {});
        const first = rawWindow('w1');
        const second = rawWindow('w2');
        workspace.windowAdded.fire(first);
        workspace.windowAdded.fire(second);

        adapter.dispose();
        adapter.dispose();

        for (const raw of [first, second]) {
            const signals = raw as unknown as { transientChanged: FakeSignal<[]>; outputChanged: FakeSignal<[]> };
            expect(signals.transientChanged.handlers).toHaveLength(0);
            expect(signals.outputChanged.handlers).toHaveLength(0);
        }
    });
});
