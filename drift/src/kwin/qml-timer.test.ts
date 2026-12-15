import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQmlTimer } from './qml-timer';

function fakeQmlTimer() {
    const handlers: Array<() => void> = [];
    return {
        handlers,
        repeat: false,
        interval: 0,
        running: false,
        triggered: {
            connect: (handler: () => void) => void handlers.push(handler),
            disconnect: (handler: () => void) => void handlers.splice(handlers.indexOf(handler), 1),
        },
        start: vi.fn(),
        stop: vi.fn(),
        restart: vi.fn(),
        destroy: vi.fn(),
    };
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('createQmlTimer', () => {
    it('destroy stops, disconnects and destroys the QML timer once', () => {
        const qml = fakeQmlTimer();
        vi.stubGlobal('Qt', { createQmlObject: vi.fn(() => qml) });
        const tick = vi.fn();
        const timer = createQmlTimer({} as QmlObject);
        timer.start(16, tick);

        timer.destroy();
        timer.destroy();
        timer.start(16, tick);

        expect(qml.stop).toHaveBeenCalledTimes(1);
        expect(qml.handlers).toHaveLength(0);
        expect(qml.destroy).toHaveBeenCalledTimes(1);
        expect(qml.restart).toHaveBeenCalledTimes(1);
        expect(tick).not.toHaveBeenCalled();
    });
});
