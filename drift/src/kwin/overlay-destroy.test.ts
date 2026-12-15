import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFocusFlashOverlay } from './focus-flash-overlay';
import { createMinimapOverlay } from './minimap-overlay';
import { createPullIndicatorOverlay, NOOP_PULL_INDICATOR } from './pull-indicator-overlay';
import { createStripOsd } from './strip-osd';

interface FakeQmlObject {
    visible: boolean;
    triggeredHandlers: Array<() => void>;
    destroy: ReturnType<typeof vi.fn>;
}

function stubQt(): FakeQmlObject[] {
    const created: FakeQmlObject[] = [];
    vi.stubGlobal('Qt', {
        createQmlObject: vi.fn(() => {
            const triggeredHandlers: Array<() => void> = [];
            const object = {
                visible: false,
                triggeredHandlers,
                triggered: {
                    connect: (handler: () => void) => void triggeredHandlers.push(handler),
                    disconnect: (handler: () => void) =>
                        void triggeredHandlers.splice(triggeredHandlers.indexOf(handler), 1),
                },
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

afterEach(() => {
    vi.unstubAllGlobals();
});

const ROOT = {} as QmlObject;

describe('overlay destroy', () => {
    it.each([
        ['minimap', () => createMinimapOverlay(ROOT, 1000, true, true)],
        ['focus flash', () => createFocusFlashOverlay(ROOT, 16, 8, 300, 0.5, true)],
        ['strip OSD', () => createStripOsd(ROOT, 16, 3, 300, 0.5, 100, true)],
        ['pull indicator', () => createPullIndicatorOverlay(ROOT, 16, 0.5, true)],
    ])('%s hides, disconnects and destroys every QML object it created', (_name, create) => {
        const created = stubQt();
        const overlay = create();

        overlay.destroy();

        expect(created.length).toBeGreaterThanOrEqual(2);
        created.forEach((object) => {
            expect(object.destroy).toHaveBeenCalledTimes(1);
            expect(object.triggeredHandlers).toHaveLength(0);
        });
        expect(created[0].visible).toBe(false);
    });

    it('the no-op pull indicator can be destroyed', () => {
        expect(() => NOOP_PULL_INDICATOR.destroy()).not.toThrow();
    });
});
