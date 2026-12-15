import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../config/settings';
import { debug } from '../debug';
import { createWindowMarks } from '../kwin/mark-store';
import { Controller } from './controller';
import { StripManager } from './strip-manager';
import { WindowManager } from './window-manager';

const overlays = vi.hoisted(() => ({
    minimap: { show: vi.fn(), destroy: vi.fn() },
    focusFlash: { show: vi.fn(), destroy: vi.fn() },
    stripOsd: { show: vi.fn(), destroy: vi.fn() },
    pullIndicator: { update: vi.fn(), hide: vi.fn(), fadeOut: vi.fn(), destroy: vi.fn() },
}));

vi.mock('../debug', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../debug')>()),
    debug: vi.fn(),
}));
vi.mock('../kwin/mark-store', async () => {
    const { createMemoryWindowMarks } = await import('../core/window-marks');
    const marks = createMemoryWindowMarks();
    return { createWindowMarks: () => marks };
});
vi.mock('../kwin/minimap-overlay', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../kwin/minimap-overlay')>()),
    createMinimapOverlay: () => overlays.minimap,
}));
vi.mock('../kwin/focus-flash-overlay', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../kwin/focus-flash-overlay')>()),
    createFocusFlashOverlay: () => overlays.focusFlash,
}));
vi.mock('../kwin/strip-osd', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../kwin/strip-osd')>()),
    createStripOsd: () => overlays.stripOsd,
}));
vi.mock('../kwin/pull-indicator-overlay', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../kwin/pull-indicator-overlay')>()),
    createPullIndicatorOverlay: () => overlays.pullIndicator,
}));
vi.mock('./adopt-windows', () => ({ adoptRunningWindows: vi.fn() }));
vi.mock('./state-snapshot', () => ({ logStateSnapshot: vi.fn() }));

interface FakeSignal {
    handlers: Array<(...args: unknown[]) => void>;
    connect(handler: (...args: unknown[]) => void): void;
    disconnect(handler: (...args: unknown[]) => void): void;
}

function fakeSignal(): FakeSignal {
    const handlers: Array<(...args: unknown[]) => void> = [];
    return {
        handlers,
        connect: (handler) => void handlers.push(handler),
        disconnect: (handler) => {
            const index = handlers.indexOf(handler);
            if (index >= 0) {
                handlers.splice(index, 1);
            }
        },
    };
}

const WORKSPACE_SIGNALS = [
    'windowAdded',
    'windowRemoved',
    'windowActivated',
    'currentActivityChanged',
    'currentDesktopChanged',
    'activitiesChanged',
    'desktopsChanged',
] as const;

function stubWorkspace(): Record<(typeof WORKSPACE_SIGNALS)[number], FakeSignal> {
    const screen = { x: 0, y: 0, width: 1920, height: 1080 };
    const workspace = {
        virtualScreenGeometry: screen,
        screens: [{ name: 'DP-1', geometry: screen }],
        currentActivity: 'a',
        currentDesktop: { id: 'd1', name: 'One' },
        activities: ['a'],
        desktops: [{ id: 'd1', name: 'One' }],
        clientArea: () => screen,
        stackingOrder: [],
        activeWindow: null,
        cursorPos: { x: 0, y: 0 },
        ...Object.fromEntries(WORKSPACE_SIGNALS.map((name) => [name, fakeSignal()])),
    };
    vi.stubGlobal('Workspace', workspace);
    vi.stubGlobal('ClientAreaOption', { PlacementArea: 0, FullScreenArea: 1, MaximizeArea: 2 });
    return workspace as unknown as Record<(typeof WORKSPACE_SIGNALS)[number], FakeSignal>;
}

interface FakeQmlObject {
    triggered: FakeSignal;
    activated: FakeSignal;
    destroy: ReturnType<typeof vi.fn>;
}

function stubQt(): FakeQmlObject[] {
    const created: FakeQmlObject[] = [];
    vi.stubGlobal('Qt', {
        createQmlObject: vi.fn(() => {
            const object = {
                triggered: fakeSignal(),
                activated: fakeSignal(),
                start: vi.fn(),
                stop: vi.fn(),
                restart: vi.fn(),
                destroy: vi.fn(),
            };
            created.push(object);
            return object;
        }),
    });
    return created;
}

function setup(start = true) {
    const workspace = stubWorkspace();
    const created = stubQt();
    const controller = new Controller({} as QmlObject, { ...DEFAULT_SETTINGS }, 'file:///ui');
    if (start) {
        controller.start();
    }
    return { controller, workspace, created };
}

beforeEach(() => {
    vi.clearAllMocks();
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('Controller.stop', () => {
    it('disconnects every workspace signal and shortcut and destroys every QML object it created', () => {
        const { controller, workspace, created } = setup();
        WORKSPACE_SIGNALS.forEach((name) => expect(workspace[name].handlers).toHaveLength(1));
        expect(created).toHaveLength(31); // 29 shortcuts, the animation timer, the working-area timer

        controller.stop();

        WORKSPACE_SIGNALS.forEach((name) => expect(workspace[name].handlers).toHaveLength(0));
        created.forEach((object) => {
            expect(object.activated.handlers).toHaveLength(0);
            expect(object.triggered.handlers).toHaveLength(0);
            expect(object.destroy).toHaveBeenCalledTimes(1);
        });
        Object.values(overlays).forEach((overlay) => expect(overlay.destroy).toHaveBeenCalledTimes(1));
    });

    it('logs one teardown line', () => {
        const { controller } = setup();

        controller.stop();

        expect(debug).toHaveBeenCalledWith('teardown: stopped signals=7 windows=0 shortcuts=29 overlays=4');
    });

    it('does nothing on a second call', () => {
        const { controller, created } = setup();
        controller.stop();
        const debugCalls = vi.mocked(debug).mock.calls.length;

        controller.stop();

        expect(vi.mocked(debug).mock.calls.length).toBe(debugCalls);
        created.forEach((object) => expect(object.destroy).toHaveBeenCalledTimes(1));
        Object.values(overlays).forEach((overlay) => expect(overlay.destroy).toHaveBeenCalledTimes(1));
    });

    it('touches no mark, removes no window and renders nothing', () => {
        const { controller } = setup();
        const marks = createWindowMarks({} as QmlObject);
        const spies = [
            ...(['add', 'remove', 'forgetWindow', 'retainOnly', 'batch'] as const).map((name) => vi.spyOn(marks, name)),
            vi.spyOn(WindowManager.prototype, 'removeWindow'),
            vi.spyOn(StripManager.prototype, 'renderActive'),
        ];

        controller.stop();

        spies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
    });

    it('runs the remaining steps when one step fails', () => {
        const { controller, created } = setup();
        vi.spyOn(WindowManager.prototype, 'dispose').mockImplementation(() => {
            throw new Error('boom');
        });

        controller.stop();

        expect(debug).toHaveBeenCalledWith(expect.stringContaining('teardown: windows failed (Error: boom)'));
        created.forEach((object) => expect(object.destroy).toHaveBeenCalledTimes(1));
        Object.values(overlays).forEach((overlay) => expect(overlay.destroy).toHaveBeenCalledTimes(1));
    });

    it('can stop a controller that never started', () => {
        const { controller } = setup(false);

        controller.stop();

        expect(debug).toHaveBeenCalledWith('teardown: stopped signals=0 windows=0 shortcuts=0 overlays=4');
    });
});
