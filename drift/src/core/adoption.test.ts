import { describe, it, expect } from 'vitest';
import type { Rect } from './coordinates';
import { inferAdoption, rowBand, type AdoptionWindow } from './adoption';

const AREA: Rect = { x: 0, y: 40, width: 1920, height: 1000 };

function win(
    id: string,
    x: number,
    y: number,
    width: number,
    height: number,
    extra: Partial<AdoptionWindow> = {},
): AdoptionWindow {
    const base: AdoptionWindow = {
        id,
        frame: { x, y, width, height },
        activity: 'act',
        desktop: 'd1',
        minimized: false,
        active: false,
    };
    return { ...base, ...extra };
}

/** Rows as nested id lists, for compact expectations. */
function layout(windows: AdoptionWindow[]) {
    return inferAdoption(windows, AREA).map((stack) => ({
        activity: stack.activity,
        desktop: stack.desktop,
        activeRow: stack.activeRow,
        rows: stack.rows.map((row) => ({
            index: row.index,
            columns: row.columns.map((column) => column.tiles.map((tile) => tile.windowId)),
        })),
    }));
}

describe('rowBand', () => {
    it('is 0 for a window centred in the visible area', () => {
        expect(rowBand({ x: 0, y: 100, width: 10, height: 100 }, AREA)).toBe(0);
    });

    it('counts bands above as negative and below as positive', () => {
        expect(rowBand({ x: 0, y: 40 - 1000 + 100, width: 10, height: 100 }, AREA)).toBe(-1);
        expect(rowBand({ x: 0, y: 40 - 2000 + 100, width: 10, height: 100 }, AREA)).toBe(-2);
        expect(rowBand({ x: 0, y: 40 + 1000 + 100, width: 10, height: 100 }, AREA)).toBe(1);
    });

    it('puts a centre exactly on a band edge into the lower band', () => {
        // centre = 1040 = AREA.y + AREA.height
        expect(rowBand({ x: 0, y: 990, width: 10, height: 100 }, AREA)).toBe(1);
        // centre = 1039.5, just above the edge
        expect(rowBand({ x: 0, y: 989.5, width: 10, height: 100 }, AREA)).toBe(0);
    });

    it('is 0 for a degenerate area', () => {
        expect(rowBand({ x: 0, y: 5000, width: 10, height: 100 }, { x: 0, y: 0, width: 100, height: 0 })).toBe(0);
    });
});

describe('inferAdoption rows (REQ-4)', () => {
    it('returns nothing for no windows', () => {
        expect(inferAdoption([], AREA)).toEqual([]);
    });

    it('rebuilds three rows in vertical order with the visible band active', () => {
        const result = layout([
            win('below', 10, 40 + 1000 + 10, 800, 980),
            win('visible', 10, 50, 800, 980),
            win('above', 10, 40 - 1000 + 10, 800, 980),
        ]);
        expect(result).toEqual([
            {
                activity: 'act',
                desktop: 'd1',
                activeRow: 0,
                rows: [
                    { index: -1, columns: [['above']] },
                    { index: 0, columns: [['visible']] },
                    { index: 1, columns: [['below']] },
                ],
            },
        ]);
    });

    it('produces no row for an empty band and does not compact indices', () => {
        const result = layout([win('far', 10, 40 - 2000 + 10, 800, 980), win('here', 10, 50, 800, 980)]);
        expect(result[0]?.rows.map((row) => row.index)).toEqual([-2, 0]);
    });

    it('puts a never-tiled window in the visible area into the active row', () => {
        const result = layout([win('fresh', 300, 200, 640, 480)]);
        expect(result[0]?.rows).toEqual([{ index: 0, columns: [['fresh']] }]);
        expect(result[0]?.activeRow).toBe(0);
    });

    it('builds one stack per activity and desktop, in order of first appearance', () => {
        const result = layout([
            win('a', 10, 50, 800, 980, { desktop: 'd2' }),
            win('b', 10, 50, 800, 980, { desktop: 'd1' }),
            win('c', 900, 50, 800, 980, { desktop: 'd2' }),
            win('d', 10, 50, 800, 980, { desktop: 'd1', activity: 'other' }),
        ]);
        expect(result.map((stack) => [stack.activity, stack.desktop])).toEqual([
            ['act', 'd2'],
            ['act', 'd1'],
            ['other', 'd1'],
        ]);
        expect(result[0]?.rows[0]?.columns).toEqual([['a'], ['c']]);
    });

    it('does not confuse pairs whose joined strings collide', () => {
        const result = layout([
            win('a', 10, 50, 800, 980, { activity: 'x|y', desktop: 'z' }),
            win('b', 10, 50, 800, 980, { activity: 'x', desktop: 'y|z' }),
        ]);
        expect(result).toHaveLength(2);
    });
});

describe('inferAdoption column order and width (REQ-5)', () => {
    it('orders columns by left edge and keeps widths, including off-screen columns', () => {
        const stacks = inferAdoption(
            [win('C', 2400, 50, 700, 980), win('A', -900, 50, 800, 980), win('B', 10, 50, 1200, 980)],
            AREA,
        );
        const columns = stacks[0]?.rows[0]?.columns ?? [];
        expect(columns.map((column) => column.tiles.map((tile) => tile.windowId))).toEqual([['A'], ['B'], ['C']]);
        expect(columns.map((column) => column.width)).toEqual([800, 1200, 700]);
    });

    it('breaks equal left edges by top edge, then id', () => {
        // zero-width frames never overlap, so each window forms its own column and only the sort order shows
        const result = layout([win('z', 100, 300, 0, 100), win('y', 100, 100, 0, 100), win('x', 100, 100, 0, 100)]);
        expect(result[0]?.rows[0]?.columns).toEqual([['x'], ['y'], ['z']]);
    });
});

describe('inferAdoption stacks (REQ-6)', () => {
    it('rebuilds a three-tile stack as one column in the same order, keeping heights', () => {
        const stacks = inferAdoption(
            [win('mid', 100, 380, 800, 320), win('bottom', 100, 710, 800, 320), win('top', 100, 50, 800, 320)],
            AREA,
        );
        const columns = stacks[0]?.rows[0]?.columns ?? [];
        expect(columns).toEqual([
            {
                width: 800,
                tiles: [
                    { windowId: 'top', height: 320 },
                    { windowId: 'mid', height: 320 },
                    { windowId: 'bottom', height: 320 },
                ],
            },
        ]);
    });

    it('keeps cascaded windows that overlap both ways in separate columns, ordered by left edge', () => {
        const result = layout([win('second', 130, 130, 800, 600), win('first', 100, 100, 800, 600)]);
        expect(result[0]?.rows[0]?.columns).toEqual([['first'], ['second']]);
    });

    it('stacks windows whose edges touch vertically', () => {
        const result = layout([win('upper', 100, 50, 800, 400), win('lower', 100, 450, 800, 400)]);
        expect(result[0]?.rows[0]?.columns).toEqual([['upper', 'lower']]);
    });

    it('does not stack windows whose edges only touch horizontally', () => {
        const result = layout([win('left', 100, 50, 800, 400), win('right', 900, 450, 800, 400)]);
        expect(result[0]?.rows[0]?.columns).toEqual([['left'], ['right']]);
    });

    it('takes the widest member as column width', () => {
        const stacks = inferAdoption([win('top', 100, 50, 800, 400), win('bottom', 100, 460, 760, 400)], AREA);
        expect(stacks[0]?.rows[0]?.columns[0]?.width).toBe(800);
    });

    it('joins a chain of partly overlapping, vertically disjoint windows into one column', () => {
        // a spans 0..500, b 400..900 (overlaps a), c 850..1300 (overlaps only b)
        const result = layout([win('a', 0, 50, 500, 300), win('b', 400, 360, 500, 300), win('c', 850, 670, 450, 300)]);
        expect(result[0]?.rows[0]?.columns).toEqual([['a', 'b', 'c']]);
    });

    it('never puts two windows that overlap both ways into one column, even through a chain', () => {
        // b stacks under a; c overlaps b horizontally but overlaps a vertically and horizontally
        const result = layout([win('a', 0, 50, 500, 400), win('b', 0, 460, 500, 400), win('c', 300, 100, 500, 300)]);
        expect(result[0]?.rows[0]?.columns).toEqual([['a', 'b'], ['c']]);
    });

    it('joins the column with the larger horizontal overlap', () => {
        // left 0..800 and right 600..1400 overlap both ways, so they are separate columns;
        // low spans 700..1500 and overlaps right (700) more than left (100)
        const result = layout([
            win('left', 0, 50, 800, 400),
            win('right', 600, 50, 800, 400),
            win('low', 700, 500, 800, 400),
        ]);
        expect(result[0]?.rows[0]?.columns).toEqual([['left'], ['right', 'low']]);
    });

    it('joins the leftmost column when horizontal overlaps tie', () => {
        // left 0..800 and right 600..1400 overlap both ways, so they are separate columns;
        // low spans 600..800, overlaps both by 200, and is taken after right (same left edge, lower top)
        const result = layout([
            win('left', 0, 50, 800, 400),
            win('right', 600, 50, 800, 400),
            win('low', 600, 500, 200, 400),
        ]);
        expect(result[0]?.rows[0]?.columns).toEqual([['left', 'low'], ['right']]);
    });

    it('stacks only within a row band', () => {
        const result = layout([win('here', 100, 50, 800, 900), win('below', 100, 1050, 800, 900)]);
        expect(result[0]?.rows.map((row) => row.columns)).toEqual([[['here']], [['below']]]);
    });
});

describe('inferAdoption active row (REQ-7)', () => {
    it('makes the row of the active window active, also when it is not on screen', () => {
        const result = layout([
            win('visible', 10, 50, 800, 980),
            win('focused', 10, 40 + 1000 + 10, 800, 980, { active: true }),
        ]);
        expect(result[0]?.activeRow).toBe(1);
    });

    it('keeps the visible band active with no active window', () => {
        const result = layout([win('above', 10, 40 - 1000 + 10, 800, 980), win('visible', 10, 50, 800, 980)]);
        expect(result[0]?.activeRow).toBe(0);
    });

    it('keeps the visible band active even when it holds no window', () => {
        const result = layout([win('above', 10, 40 - 1000 + 10, 800, 980)]);
        expect(result[0]?.activeRow).toBe(0);
        expect(result[0]?.rows.map((row) => row.index)).toEqual([-1]);
    });

    it('moves the active row only in the stack that holds the active window', () => {
        const result = layout([
            win('other', 10, 40 + 1000 + 10, 800, 980, { desktop: 'd2' }),
            win('focused', 10, 40 - 1000 + 10, 800, 980, { active: true }),
        ]);
        expect(result.map((stack) => [stack.desktop, stack.activeRow])).toEqual([
            ['d2', 0],
            ['d1', -1],
        ]);
    });

    it('uses the first active window if several are marked active', () => {
        const result = layout([
            win('first', 10, 40 - 1000 + 10, 800, 980, { active: true }),
            win('second', 10, 40 + 1000 + 10, 800, 980, { active: true }),
        ]);
        expect(result[0]?.activeRow).toBe(-1);
    });

    it('places a minimized window by its geometry like any other', () => {
        const result = layout([win('min', 10, 40 + 1000 + 10, 800, 980, { minimized: true })]);
        expect(result[0]?.rows).toEqual([{ index: 1, columns: [['min']] }]);
    });
});

describe('inferAdoption with free-floating windows', () => {
    it('puts a floating window in the row band of its centre, never in a column', () => {
        const result = inferAdoption(
            [win('t', 0, 40, 800, 900), win('f', 100, 1140, 400, 300, { floating: true })],
            AREA,
        );

        expect(result[0]?.rows.map((row) => [row.index, row.floating])).toEqual([
            [0, []],
            [1, ['f']],
        ]);
        expect(result[0]?.rows[1]?.columns).toEqual([]);
    });

    it('lets an active floating window choose the active row', () => {
        const result = inferAdoption(
            [win('t', 0, 40, 800, 900), win('f', 0, -860, 400, 300, { floating: true, active: true })],
            AREA,
        );

        expect(result[0]?.activeRow).toBe(-1);
    });
});
