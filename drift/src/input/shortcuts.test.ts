import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../config/settings';
import { registerShortcuts, type ShortcutActions } from './shortcuts';

function stubQt() {
    const created: Array<{ handlers: Array<() => void>; destroy: ReturnType<typeof vi.fn> }> = [];
    vi.stubGlobal('Qt', {
        createQmlObject: vi.fn(() => {
            const handlers: Array<() => void> = [];
            const object = {
                handlers,
                activated: {
                    connect: (handler: () => void) => void handlers.push(handler),
                    disconnect: (handler: () => void) => void handlers.splice(handlers.indexOf(handler), 1),
                },
                destroy: vi.fn(),
            };
            created.push(object);
            return object;
        }),
    });
    return created;
}

function recordingActions(calls: string[]): ShortcutActions {
    return new Proxy({}, { get: (_target, name) => () => void calls.push(String(name)) }) as ShortcutActions;
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('registerShortcuts', () => {
    it('connects one handler per shortcut that runs its action', () => {
        const created = stubQt();
        const calls: string[] = [];
        registerShortcuts({} as QmlObject, DEFAULT_SETTINGS, recordingActions(calls));

        expect(created).toHaveLength(29);
        created.forEach((object) => expect(object.handlers).toHaveLength(1));
        created[0].handlers[0]();
        expect(calls).toEqual(['focusLeft']);
    });

    it('returns a stop function that disconnects and destroys every handler once', () => {
        const created = stubQt();
        const stop = registerShortcuts({} as QmlObject, DEFAULT_SETTINGS, recordingActions([]));

        expect(stop()).toBe(29);
        expect(stop()).toBe(0);

        created.forEach((object) => {
            expect(object.handlers).toHaveLength(0);
            expect(object.destroy).toHaveBeenCalledTimes(1);
        });
    });
});
