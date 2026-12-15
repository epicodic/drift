import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { init, shutdown } from './main';

const controller = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), created: 0 }));

vi.mock('./runtime/controller', () => ({
    Controller: class {
        constructor() {
            controller.created += 1;
        }
        start = controller.start;
        stop = controller.stop;
    },
}));
vi.mock('./config/settings', async (importOriginal) => {
    const original = await importOriginal<typeof import('./config/settings')>();
    return { ...original, loadSettings: () => ({ ...original.DEFAULT_SETTINGS, loggingEnabled: false }) };
});

beforeEach(() => {
    controller.created = 0;
    vi.clearAllMocks();
});

afterEach(() => {
    shutdown();
});

describe('shutdown', () => {
    it('does nothing before init', () => {
        shutdown();

        expect(controller.stop).not.toHaveBeenCalled();
    });

    it('stops the controller that init started, once', () => {
        init({} as QmlObject, 'file:///ui');
        expect(controller.start).toHaveBeenCalledTimes(1);

        shutdown();
        shutdown();

        expect(controller.stop).toHaveBeenCalledTimes(1);
    });
});
