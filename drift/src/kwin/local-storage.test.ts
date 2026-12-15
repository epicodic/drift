import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocalStorageOpener } from './local-storage';
import type { SqlDatabase } from './local-storage';

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('createLocalStorageOpener', () => {
    it('builds one QML helper under the root and opens databases through it', () => {
        const database = { transaction: vi.fn() } as unknown as SqlDatabase;
        const open = vi.fn(() => database);
        const createQmlObject = vi.fn(() => ({ open }));
        vi.stubGlobal('Qt', { createQmlObject });
        const root = {} as QmlObject;

        const opener = createLocalStorageOpener(root);
        const first = opener('drift-marks', '1', 'Drift window marks');
        opener('drift-log', '1', 'Drift diagnostic log');

        expect(createQmlObject).toHaveBeenCalledTimes(1);
        expect(createQmlObject).toHaveBeenCalledWith(expect.stringContaining('QtQuick.LocalStorage'), root);
        expect(open).toHaveBeenNthCalledWith(1, 'drift-marks', '1', 'Drift window marks', 0);
        expect(open).toHaveBeenNthCalledWith(2, 'drift-log', '1', 'Drift diagnostic log', 0);
        expect(first).toBe(database);
    });

    it('lets a helper failure propagate to the caller', () => {
        vi.stubGlobal('Qt', {
            createQmlObject: () => {
                throw new Error('no QtQuick.LocalStorage');
            },
        });
        expect(() => createLocalStorageOpener({} as QmlObject)).toThrow('no QtQuick.LocalStorage');
    });
});
