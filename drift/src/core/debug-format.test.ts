import { describe, expect, it } from 'vitest';
import { formatFields, windowFields } from '../debug/log-format';
import type { RowSnapshot, StateSnapshot, TileSnapshot } from '../debug/snapshot';
import { formatSnapshot } from './debug-format';

const W = { id: '{w1}', resourceClass: 'org.kde.konsole', caption: 'a | "b"' };
const P = { id: '{p1}', resourceClass: 'org.kde.dolphin', caption: 'Files' };

function tile(overrides: Partial<TileSnapshot> = {}): TileSnapshot {
    return {
        columnId: 3,
        tileId: 1,
        window: W,
        virtual: { x: 0, y: 0, width: 960, height: 1040 },
        real: null,
        hidden: false,
        parked: false,
        fullScreen: false,
        parent: null,
        ...overrides,
    };
}

function row(overrides: Partial<RowSnapshot> = {}): RowSnapshot {
    return {
        index: 0,
        active: true,
        offset: 120,
        targetOffset: 100,
        offsetY: 0,
        focusedColumnId: 3,
        columns: [{ id: 3, width: 960, hidden: false, tiles: [tile()] }],
        ...overrides,
    };
}

function stateOf(rows: RowSnapshot[]): StateSnapshot {
    return { trigger: 'start', stacks: [{ activity: 'act', desktop: 'desk', activeRow: 0, rows }], untiled: [] };
}

describe('formatSnapshot', () => {
    it('formats an empty state', () => {
        expect(formatSnapshot({ trigger: 'start', stacks: [], untiled: [] })).toBe(
            'snapshot trigger=start stacks=0 untiled=0',
        );
    });

    it('formats stack, row, column, tile and untiled segments on one line', () => {
        const line = formatSnapshot({
            trigger: 'drag-end',
            stacks: [{ activity: 'act', desktop: 'desk', activeRow: 0, rows: [row()] }],
            untiled: [
                {
                    kind: 'transient',
                    window: P,
                    real: { x: 4, y: 5, width: 6, height: 7 },
                    minimized: false,
                    parent: W,
                },
            ],
        });

        expect(line).not.toContain('\n');
        expect(line).toBe(
            [
                'snapshot trigger=drag-end stacks=1 untiled=1',
                'stack activity=act desktop=desk activeRow=0',
                'row=0 active=true offset=120 target=100 offsetY=0 focused=3',
                'col=3 width=960 hidden=false',
                'tile=1 win={w1} class=org.kde.konsole title="a | \\"b\\""' +
                    ' virtual=0,0,960,1040 real=? hidden=false parked=false fullscreen=false parent=none',
                'untiled kind=transient win={p1} class=org.kde.dolphin title="Files"' +
                    ' real=4,5,6,7 minimized=false parent={w1} parentClass=org.kde.konsole' +
                    ' parentTitle="a | \\"b\\""',
            ].join(' | '),
        );
    });

    it('formats a stack with two rows, the parked one after the active one', () => {
        const line = formatSnapshot(
            stateOf([
                row(),
                row({
                    index: 1,
                    active: false,
                    offsetY: 1080,
                    columns: [{ id: 4, width: 500, hidden: false, tiles: [tile({ columnId: 4, parked: true })] }],
                }),
            ]),
        );

        const segments = line.split(' | ');
        expect(segments.filter((segment) => segment.startsWith('stack '))).toHaveLength(1);
        expect(segments.filter((segment) => segment.startsWith('row='))).toEqual([
            'row=0 active=true offset=120 target=100 offsetY=0 focused=3',
            'row=1 active=false offset=120 target=100 offsetY=1080 focused=3',
        ]);
        expect(segments[segments.length - 1]).toContain('parked=true');
    });

    it('prints focused=none when no column is focused', () => {
        expect(formatSnapshot(stateOf([row({ focusedColumnId: null, columns: [] })]))).toContain('focused=none');
    });

    it('prints win=none for a tile without a window', () => {
        const line = formatSnapshot(
            stateOf([row({ columns: [{ id: 3, width: 960, hidden: false, tiles: [tile({ window: null })] }] })]),
        );

        expect(line).toContain('tile=1 win=none virtual=');
    });

    it('prints the transient parent identity on a tile', () => {
        const line = formatSnapshot(
            stateOf([row({ columns: [{ id: 3, width: 960, hidden: false, tiles: [tile({ parent: P })] }] })]),
        );

        expect(line).toContain(formatFields(windowFields('parent', P)));
    });
});
