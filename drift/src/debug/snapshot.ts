// State snapshots for the diagnostic log (story 001, REQ-7): a plain-data model of the tiling state
// (stacks, rows, columns, tiles, untiled windows) that is logged as one line at start, row switch and
// drag start/end. Pure and KWin-free: callers pass the Drift state and the window adapters; the one-line
// text form lives in `core/debug-format.ts`. Reads that may throw on a deleted window go through
// `readOr`, so one unreadable field never loses the snapshot.

import type { Rect } from '../core/coordinates';
import type { Grid } from '../core/grid';
import type { WindowAdapter } from '../kwin/window-adapter';
import type { ColumnRegistry } from '../runtime/column-registry';
import { readOr } from './log-format';
import type { WindowIdentity } from './log-format';

export type SnapshotTrigger = 'start' | 'row-switch-before' | 'row-switch-after' | 'drag-start' | 'drag-end';

export interface TileSnapshot {
    readonly columnId: number;
    readonly tileId: number;
    /** Null: tile without a registered window. */
    readonly window: WindowIdentity | null;
    /** Drift's layout rect for the tile. */
    readonly virtual: Rect;
    /** KWin frameGeometry; null if unreadable or there is no window. */
    readonly real: Rect | null;
    /** Minimized: column hidden in the grid, or tile in minimizedTiles. */
    readonly hidden: boolean;
    /** The row is not the active row of its stack. */
    readonly parked: boolean;
    readonly fullScreen: boolean;
    /** Transient parent; null if none or unreadable. */
    readonly parent: WindowIdentity | null;
}

export interface ColumnSnapshot {
    readonly id: number;
    readonly width: number;
    readonly hidden: boolean;
    readonly tiles: readonly TileSnapshot[];
}

export interface RowSnapshot {
    readonly index: number;
    readonly active: boolean;
    /** viewport.offset() */
    readonly offset: number;
    /** animator.targetOffset() */
    readonly targetOffset: number;
    /** verticalOffsetY: parking offset of the row. */
    readonly offsetY: number;
    readonly focusedColumnId: number | null;
    readonly columns: readonly ColumnSnapshot[];
}

export interface StackSnapshot {
    readonly activity: string;
    readonly desktop: string;
    readonly activeRow: number;
    readonly rows: readonly RowSnapshot[];
}

export type UntiledKind = 'transient' | 'floating' | 'other';

export interface UntiledSnapshot {
    readonly kind: UntiledKind;
    readonly window: WindowIdentity;
    readonly real: Rect | null;
    readonly minimized: boolean;
    readonly parent: WindowIdentity | null;
}

export interface StateSnapshot {
    readonly trigger: SnapshotTrigger;
    readonly stacks: readonly StackSnapshot[];
    readonly untiled: readonly UntiledSnapshot[];
}

export interface RowSnapshotInput {
    readonly index: number;
    readonly active: boolean;
    readonly grid: Grid;
    readonly registry: ColumnRegistry;
    readonly offset: number;
    readonly targetOffset: number;
    readonly offsetY: number;
    readonly isTileMinimized: (columnId: number, tileId: number) => boolean;
    readonly isTileFullScreen: (columnId: number, tileId: number) => boolean;
}

function readRect(win: WindowAdapter): Rect | null {
    const rect = readOr(() => win.frameGeometry());
    return rect === '?' ? null : rect;
}

function readParent(win: WindowAdapter): WindowIdentity | null {
    const parent = readOr(() => win.transientFor());
    return parent === '?' ? null : parent;
}

function readFlag(read: () => boolean): boolean {
    const value = readOr(read);
    return value === '?' ? false : value;
}

export function buildRowSnapshot(input: RowSnapshotInput): RowSnapshot {
    const columns = input.grid.columns().map((column): ColumnSnapshot => {
        const columnRect = input.grid.columnRect(column.id);
        const columnHidden = input.grid.isHidden(column.id);
        const tiles = column.tiles().map((tile): TileSnapshot => {
            const win = input.registry.get(column.id, tile.id) ?? null;
            return {
                columnId: column.id,
                tileId: tile.id,
                window: win,
                virtual: column.tileRect(tile.id, columnRect),
                real: win ? readRect(win) : null,
                hidden: columnHidden || input.isTileMinimized(column.id, tile.id),
                parked: !input.active,
                fullScreen: input.isTileFullScreen(column.id, tile.id),
                parent: win ? readParent(win) : null,
            };
        });
        return { id: column.id, width: column.width, hidden: columnHidden, tiles };
    });
    return {
        index: input.index,
        active: input.active,
        offset: input.offset,
        targetOffset: input.targetOffset,
        offsetY: input.offsetY,
        focusedColumnId: input.grid.debugState().focusedColumnId,
        columns,
    };
}

/** Ids of every window that appears as a tile in the given stacks. */
export function tiledWindowIds(stacks: readonly StackSnapshot[]): Set<string> {
    const ids = new Set<string>();
    for (const stack of stacks) {
        for (const row of stack.rows) {
            for (const column of row.columns) {
                for (const tile of column.tiles) {
                    if (tile.window) {
                        ids.add(tile.window.id);
                    }
                }
            }
        }
    }
    return ids;
}

/** Windows not in `tiledIds`: transient, tileable-but-floating, or other. */
export function buildUntiledSnapshot(
    windows: readonly WindowAdapter[],
    tiledIds: ReadonlySet<string>,
): UntiledSnapshot[] {
    return windows
        .filter((win) => !tiledIds.has(win.id))
        .map((win): UntiledSnapshot => {
            const transient = readFlag(() => win.isTransient());
            const kind: UntiledKind = transient ? 'transient' : readFlag(() => win.isTileable()) ? 'floating' : 'other';
            return {
                kind,
                window: win,
                real: readRect(win),
                minimized: readFlag(() => win.isMinimized()),
                parent: readParent(win),
            };
        });
}
