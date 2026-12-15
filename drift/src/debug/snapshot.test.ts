import { describe, expect, it } from 'vitest';
import { Grid } from '../core/grid';
import type { WindowAdapter } from '../kwin/window-adapter';
import { ColumnRegistry } from '../runtime/column-registry';
import { SignalManager } from '../utils/signal-manager';
import { buildRowSnapshot, buildUntiledSnapshot, tiledWindowIds } from './snapshot';
import type { StackSnapshot } from './snapshot';

interface WinOptions {
    rect: { x: number; y: number; width: number; height: number };
    transient: boolean;
    tileable: boolean;
    minimized: boolean;
    parent: WindowAdapter | null;
    throwGeometry: boolean;
    throwParent: boolean;
}

function win(id: string, opts: Partial<WinOptions> = {}): WindowAdapter {
    return {
        id,
        caption: `title ${id}`,
        resourceClass: 'app',
        frameGeometry: () => {
            if (opts.throwGeometry) {
                throw new Error('deleted');
            }
            return opts.rect ?? { x: 1, y: 2, width: 3, height: 4 };
        },
        isTransient: () => opts.transient ?? false,
        isTileable: () => opts.tileable ?? false,
        isMinimized: () => opts.minimized ?? false,
        transientFor: () => {
            if (opts.throwParent) {
                throw new Error('deleted');
            }
            return opts.parent ?? null;
        },
    } as unknown as WindowAdapter;
}

const NEVER = (): boolean => false;

describe('buildRowSnapshot', () => {
    function setup(): {
        grid: Grid;
        registry: ColumnRegistry;
        firstId: number;
        topId: number;
        bottomId: number;
        secondId: number;
    } {
        const grid = new Grid(1000, 8);
        const registry = new ColumnRegistry();
        const first = grid.addColumn(400);
        const topId = first.tiles()[0].id;
        const bottomId = first.addTile();
        const second = grid.addColumn(300);
        registry.set(first.id, topId, win('top'), new SignalManager());
        registry.set(first.id, bottomId, win('bottom', { throwGeometry: true }), new SignalManager());
        return { grid, registry, firstId: first.id, topId, bottomId, secondId: second.id };
    }

    function build(
        ctx: ReturnType<typeof setup>,
        extra: Partial<Parameters<typeof buildRowSnapshot>[0]> = {},
    ): ReturnType<typeof buildRowSnapshot> {
        return buildRowSnapshot({
            index: 2,
            active: true,
            grid: ctx.grid,
            registry: ctx.registry,
            offset: 12,
            targetOffset: 34,
            offsetY: 56,
            isTileMinimized: NEVER,
            isTileFullScreen: NEVER,
            ...extra,
        });
    }

    it('reports row scalars and the focused column id', () => {
        const ctx = setup();

        const row = build(ctx);

        expect(row).toMatchObject({ index: 2, active: true, offset: 12, targetOffset: 34, offsetY: 56 });
        expect(row.focusedColumnId).toBe(ctx.grid.debugState().focusedColumnId);
    });

    it('reports one column per grid column in order, with one tile per stacked tile', () => {
        const ctx = setup();

        const row = build(ctx);

        expect(row.columns.map((column) => column.id)).toEqual([ctx.firstId, ctx.secondId]);
        expect(row.columns[0]).toMatchObject({ width: 400, hidden: false });
        expect(row.columns[0].tiles.map((tile) => tile.tileId)).toEqual([ctx.topId, ctx.bottomId]);
        expect(row.columns[1].tiles).toHaveLength(1);
    });

    it('uses the layout rect as virtual and frameGeometry as real, null when unreadable', () => {
        const ctx = setup();
        const column = ctx.grid.columns()[0];

        const [top, bottom] = build(ctx).columns[0].tiles;

        expect(top.virtual).toEqual(column.tileRect(ctx.topId, ctx.grid.columnRect(ctx.firstId)));
        expect(top.real).toEqual({ x: 1, y: 2, width: 3, height: 4 });
        expect(top.window?.id).toBe('top');
        expect(bottom.real).toBeNull();
    });

    it('reports no window and no real rect for a tile without a registered window', () => {
        const ctx = setup();

        const [tile] = build(ctx).columns[1].tiles;

        expect(tile.window).toBeNull();
        expect(tile.real).toBeNull();
        expect(tile.parent).toBeNull();
    });

    it('marks tiles hidden for a hidden column or a minimized tile', () => {
        const ctx = setup();
        ctx.grid.hideColumn(ctx.secondId);

        const row = build(ctx, { isTileMinimized: (_col, tile) => tile === ctx.bottomId });

        expect(row.columns[0].tiles.map((tile) => tile.hidden)).toEqual([false, true]);
        expect(row.columns[1].hidden).toBe(true);
        expect(row.columns[1].tiles[0].hidden).toBe(true);
    });

    it('derives parked from the active flag and reads fullScreen from the callback', () => {
        const ctx = setup();

        const row = build(ctx, {
            active: false,
            isTileFullScreen: (_col, tile) => tile === ctx.topId,
        });

        expect(row.columns[0].tiles.map((tile) => tile.parked)).toEqual([true, true]);
        expect(row.columns[0].tiles.map((tile) => tile.fullScreen)).toEqual([true, false]);
    });

    it('reads the transient parent, null when it throws', () => {
        const grid = new Grid(1000, 0);
        const registry = new ColumnRegistry();
        const column = grid.addColumn(300);
        const tileId = column.tiles()[0].id;
        const parent = win('parent');
        registry.set(column.id, tileId, win('child', { parent }), new SignalManager());
        const input = {
            index: 0,
            active: true,
            grid,
            registry,
            offset: 0,
            targetOffset: 0,
            offsetY: 0,
            isTileMinimized: NEVER,
            isTileFullScreen: NEVER,
        };

        expect(buildRowSnapshot(input).columns[0].tiles[0].parent).toBe(parent);

        registry.set(column.id, tileId, win('child', { throwParent: true }), new SignalManager());
        expect(buildRowSnapshot(input).columns[0].tiles[0].parent).toBeNull();
    });
});

describe('buildUntiledSnapshot', () => {
    it('classifies transient, floating and other windows', () => {
        const entries = buildUntiledSnapshot(
            [win('t', { transient: true, tileable: true }), win('f', { tileable: true }), win('o')],
            new Set(),
        );

        expect(entries.map((entry) => [entry.window.id, entry.kind])).toEqual([
            ['t', 'transient'],
            ['f', 'floating'],
            ['o', 'other'],
        ]);
    });

    it('excludes tiled windows', () => {
        const entries = buildUntiledSnapshot([win('a'), win('b')], new Set(['a']));

        expect(entries.map((entry) => entry.window.id)).toEqual(['b']);
    });

    it('reads parent, minimized and real, tolerating throwing reads', () => {
        const parent = win('p');
        const [ok, broken] = buildUntiledSnapshot(
            [
                win('a', { parent, minimized: true, rect: { x: 5, y: 6, width: 7, height: 8 } }),
                win('b', { throwParent: true, throwGeometry: true }),
            ],
            new Set(),
        );

        expect(ok.parent).toBe(parent);
        expect(ok.minimized).toBe(true);
        expect(ok.real).toEqual({ x: 5, y: 6, width: 7, height: 8 });
        expect(broken.parent).toBeNull();
        expect(broken.real).toBeNull();
        expect(broken.minimized).toBe(false);
    });
});

describe('tiledWindowIds', () => {
    it('collects window ids across stacks, rows, columns and tiles, skipping windowless tiles', () => {
        const rect = { x: 0, y: 0, width: 1, height: 1 };
        const tile = (tileId: number, id: string | null): StackSnapshot['rows'][0]['columns'][0]['tiles'][0] => ({
            columnId: 1,
            tileId,
            window: id === null ? null : { id, resourceClass: 'c', caption: 't' },
            virtual: rect,
            real: null,
            hidden: false,
            parked: false,
            fullScreen: false,
            parent: null,
        });
        const row = (index: number, ids: Array<string | null>): StackSnapshot['rows'][0] => ({
            index,
            active: index === 0,
            offset: 0,
            targetOffset: 0,
            offsetY: 0,
            focusedColumnId: null,
            columns: [{ id: 1, width: 1, hidden: false, tiles: ids.map((id, i) => tile(i, id)) }],
        });
        const stacks: StackSnapshot[] = [
            { activity: 'a', desktop: 'd', activeRow: 0, rows: [row(0, ['x', null]), row(1, ['y'])] },
            { activity: 'a', desktop: 'e', activeRow: 0, rows: [row(0, ['z'])] },
        ];

        expect(Array.from(tiledWindowIds(stacks)).sort()).toEqual(['x', 'y', 'z']);
    });
});
