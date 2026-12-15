import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DISCARDING_LOG_SINK, startLog } from '../debug';
import type { LogEntry } from '../debug';
import type { StackSnapshot, TileSnapshot } from '../debug/snapshot';
import type { WindowAdapter } from '../kwin/window-adapter';
import { logStateSnapshot } from './state-snapshot';

const entries: LogEntry[] = [];

beforeEach(() => {
    entries.length = 0;
    startLog({ enabled: true, version: 'test', sink: { write: (entry) => entries.push(entry) } });
});

afterEach(() => startLog({ enabled: false, version: 'test', sink: DISCARDING_LOG_SINK }));

function identity(id: string): { id: string; resourceClass: string; caption: string } {
    return { id, resourceClass: 'konsole', caption: `title ${id}` };
}

function fakeWindow(id: string, parent: string | null = null): WindowAdapter {
    return {
        ...identity(id),
        isTransient: () => parent !== null,
        isTileable: () => parent === null,
        isMinimized: () => false,
        frameGeometry: () => ({ x: 0, y: 0, width: 10, height: 10 }),
        transientFor: () => (parent === null ? null : identity(parent)),
    } as unknown as WindowAdapter;
}

function stackWithTile(id: string): StackSnapshot {
    const tile: TileSnapshot = {
        columnId: 1,
        tileId: 1,
        window: identity(id),
        virtual: { x: 0, y: 0, width: 10, height: 10 },
        real: null,
        hidden: false,
        parked: false,
        fullScreen: false,
        parent: null,
    };
    return {
        activity: 'a',
        desktop: 'd',
        activeRow: 0,
        rows: [
            {
                index: 0,
                active: true,
                offset: 0,
                targetOffset: 0,
                offsetY: 0,
                focusedColumnId: 1,
                columns: [{ id: 1, width: 10, hidden: false, tiles: [tile] }],
            },
        ],
    };
}

describe('logStateSnapshot', () => {
    it('logs a failure line even when the thrown value cannot be stringified', () => {
        const hostile = {
            toString() {
                throw new Error('no string');
            },
        };
        const source = {
            snapshotStacks: (): StackSnapshot[] => {
                throw hostile;
            },
        };

        expect(() => logStateSnapshot('start', source, { windowList: () => [] })).not.toThrow();
        expect(entries).toHaveLength(2);
        expect(entries[1].message).toMatch(/^snapshot trigger=start failed:/);
    });

    it('logs one snapshot entry after the start entry', () => {
        logStateSnapshot('start', { snapshotStacks: () => [] }, { windowList: () => [] });
        expect(entries).toHaveLength(2);
        expect(entries[1].sequence).toBe(2);
        expect(entries[1].message).toBe('snapshot trigger=start stacks=0 untiled=0');
    });

    it('lists untiled windows without repeating tiled ones', () => {
        logStateSnapshot(
            'row-switch-after',
            { snapshotStacks: () => [stackWithTile('{t}')] },
            { windowList: () => [fakeWindow('{t}'), fakeWindow('{p}', '{t}')] },
        );
        const message = entries[entries.length - 1].message;
        expect(message).toContain('untiled kind=transient win={p}');
        expect(message.split('win={t}')).toHaveLength(2);
    });

    it('logs a failure line instead of throwing', () => {
        const source = {
            snapshotStacks: (): StackSnapshot[] => {
                throw new Error('boom');
            },
        };
        expect(() => logStateSnapshot('drag-end', source, { windowList: () => [] })).not.toThrow();
        expect(entries).toHaveLength(2);
        expect(entries[1].message.startsWith('snapshot trigger=drag-end failed:')).toBe(true);
    });

    it('collects nothing and reads no KWin state when logging is off', () => {
        startLog({ enabled: false, version: 'test', sink: { write: (entry) => entries.push(entry) } });
        entries.length = 0;
        const snapshotStacks = vi.fn(() => []);
        const windowList = vi.fn(() => []);
        logStateSnapshot('start', { snapshotStacks }, { windowList });
        expect(snapshotStacks).not.toHaveBeenCalled();
        expect(windowList).not.toHaveBeenCalled();
        expect(entries).toEqual([]);
    });
});
