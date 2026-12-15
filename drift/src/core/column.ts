// A single column in the strip: identity, width, and an ordered vertical stack of
// tiles. A column with exactly one tile behaves exactly like a plain single-window
// column (docs: 2026-09-03-vertical-tiling-design).

import type { Rect, VerticalResizeEdge } from './coordinates';

/** Floor for a column's width — callers may pass a non-positive or `NaN` width (e.g. a
 * window whose `frameGeometry` hasn't been negotiated yet) and get a sane column instead
 * of a thrown error. */
export const MIN_COLUMN_WIDTH = 40;

function clampWidth(width: number): number {
    return width > MIN_COLUMN_WIDTH ? width : MIN_COLUMN_WIDTH;
}

function assertPositiveHeight(height: number): void {
    if (!(height > 0)) {
        throw new Error(`Tile height must be positive, got ${height}`);
    }
}

export interface Tile {
    readonly id: number;
    height: number;
}

export class Column {
    private columnWidth: number;
    private isHidden = false;
    private readonly stack: Tile[] = [];
    private nextTileId = 1;
    private focusedTile: number;

    constructor(
        public readonly id: number,
        width: number,
        height: number,
        private readonly rowGap: number = 0,
    ) {
        assertPositiveHeight(height);
        this.columnWidth = clampWidth(width);
        const firstId = this.nextTileId++;
        this.stack.push({ id: firstId, height });
        this.focusedTile = firstId;
    }

    get width(): number {
        return this.columnWidth;
    }

    setWidth(width: number): void {
        this.columnWidth = clampWidth(width);
    }

    /** True while the column's window is minimized (docs: minimized-windows design). */
    get hidden(): boolean {
        return this.isHidden;
    }

    setHidden(hidden: boolean): void {
        this.isHidden = hidden;
    }

    /** Every tile in the stack, top to bottom. A plain column has exactly one. */
    tiles(): readonly Tile[] {
        return this.stack.slice();
    }

    tileCount(): number {
        return this.stack.length;
    }

    get focusedTileId(): number {
        return this.focusedTile;
    }

    setFocusedTile(id: number): void {
        this.requireTileIndex(id);
        this.focusedTile = id;
    }

    /** Inserts a new tile at `index` (0 = top of the stack), shrinking existing tiles
     * proportionally to make room — the general form of `addTile`, which is now
     * `insertTileAt(tiles.length)`. Does not change which tile is focused. Returns
     * the new tile's id (docs: 2026-09-03-drag-to-stack-design). */
    insertTileAt(index: number): number {
        const totalHeight = this.totalHeight();
        const newCount = this.stack.length + 1;
        const evenHeight = (totalHeight - this.rowGap * (newCount - 1)) / newCount;
        for (const tile of this.stack) {
            tile.height = evenHeight;
        }
        const id = this.nextTileId++;
        this.stack.splice(index, 0, { id, height: evenHeight });
        return id;
    }

    /** Appends a new tile at the bottom of the stack (absorb), splitting height evenly
     * across every tile including the new one. Does not change which tile is focused.
     * Returns the new tile's id. */
    addTile(): number {
        return this.insertTileAt(this.stack.length);
    }

    /** Reorders a tile to `newIndex` within the stack, without touching any tile's
     * height — only its position (and therefore its derived y from `tileRect`)
     * changes. Used for drag-reordering within a single stack
     * (docs: 2026-09-03-drag-to-stack-design). */
    moveTile(id: number, newIndex: number): void {
        const index = this.requireTileIndex(id);
        const [tile] = this.stack.splice(index, 1);
        this.stack.splice(newIndex, 0, tile);
    }

    /** Moves the focused tile up (toward the top of the stack), swapping position with its
     * neighbor. No-op at the top. Returns whether it actually moved. */
    moveFocusedTileUp(): boolean {
        return this.moveFocusedTile(-1);
    }

    /** Moves the focused tile down (toward the bottom of the stack), swapping position with
     * its neighbor. No-op at the bottom. Returns whether it actually moved. */
    moveFocusedTileDown(): boolean {
        return this.moveFocusedTile(1);
    }

    private moveFocusedTile(step: number): boolean {
        const index = this.requireTileIndex(this.focusedTile);
        const target = index + step;
        if (target < 0 || target >= this.stack.length) {
            return false;
        }
        this.moveTile(this.focusedTile, target);
        return true;
    }

    /** Removes a tile (expel), redistributing its height proportionally to the rest.
     * Reassigns focus to the nearest remaining tile if the removed one was focused.
     * Throws if `id` is the column's only tile — callers must check `tileCount() > 1`
     * first (expel is a no-op on a 1-tile column, docs: 2026-09-03-vertical-tiling-design). */
    removeTile(id: number): void {
        if (this.stack.length <= 1) {
            throw new Error('Cannot remove the last tile in a column');
        }
        const totalHeight = this.totalHeight();
        const index = this.requireTileIndex(id);
        this.stack.splice(index, 1);
        const newBudget = totalHeight - this.rowGap * (this.stack.length - 1);
        const remainingHeight = this.heightSum();
        for (const tile of this.stack) {
            tile.height = (tile.height * newBudget) / remainingHeight;
        }
        if (this.focusedTile === id) {
            this.focusedTile = this.stack[Math.min(index, this.stack.length - 1)].id;
        }
    }

    /** Rescales every tile to fit `newHeight` (the column's new total height budget),
     * keeping their relative proportions. The right per-tile factor depends on this column's
     * own tile count (more tiles means more gaps eating into the budget), so this takes the
     * new absolute height rather than a precomputed factor. Multiplies each tile's height by
     * `newBudget` before dividing by `oldBudget`, rather than precomputing and reusing a
     * `factor = newBudget / oldBudget` — the combined form avoids compounding a rounding
     * error from that intermediate division into every tile (e.g. `300 * (920 / 600)` drifts
     * to `460.00000000000006`, while `(300 * 920) / 600` lands on the exact `460`). */
    rescaleHeight(newHeight: number): void {
        const oldBudget = this.heightSum();
        const newBudget = newHeight - this.rowGap * (this.stack.length - 1);
        for (const tile of this.stack) {
            tile.height = (tile.height * newBudget) / oldBudget;
        }
    }

    /** Sets the tile heights top to bottom, scaled so they fill the column (integers, the rounding
     * remainder on the last tile). A list of the wrong length, or with a non-positive or non-finite
     * entry, gives an even split instead. */
    setTileHeights(heights: readonly number[]): void {
        const count = this.stack.length;
        const budget = this.heightSum();
        const valid = heights.length === count && heights.every((height) => Number.isFinite(height) && height > 0);
        const scaled = valid ? scaleToBudget(heights, budget) : null;
        if (scaled === null) {
            for (const tile of this.stack) {
                tile.height = budget / count;
            }
            return;
        }
        this.stack.forEach((tile, index) => {
            tile.height = scaled[index] ?? tile.height;
        });
    }

    /** Resizes one tile, taking the delta from its neighbor on the moved edge's side —
     * heights always sum to the column's fixed total, there is no "grow the column"
     * option vertically the way `Grid.resizeColumn` has horizontally. A no-op if there
     * is no neighbor on that side (resizing past the top/bottom of the stack); throws
     * if the resize would push either tile to zero or below. */
    resizeTile(id: number, height: number, edge: VerticalResizeEdge = 'bottom'): boolean {
        assertPositiveHeight(height);
        const index = this.requireTileIndex(id);
        const neighborIndex = edge === 'top' ? index - 1 : index + 1;
        const neighbor = this.stack[neighborIndex];
        if (neighbor === undefined) {
            return false;
        }
        const delta = height - this.stack[index].height;
        const neighborHeight = neighbor.height - delta;
        assertPositiveHeight(neighborHeight);
        this.stack[index].height = height;
        neighbor.height = neighborHeight;
        return true;
    }

    /** Grows the focused tile by `step`, taking the space from its neighbor below in
     * the stack — or above, if the focused tile is at the bottom — the keyboard
     * equivalent of drag-resizing via `resizeTile`. No-op (returns `false`) on a
     * single-tile column. Returns whether the tile's height actually changed. If the
     * pair is already further from balance than `step`'s own floor allows (e.g. from a
     * prior mouse drag-resize), this can move the focused tile's height *down* toward
     * the midpoint instead of up — see `resizeFocusedTile`'s floor clamp, which always
     * wins over the requested direction. */
    growFocusedTile(step: number): boolean {
        return this.resizeFocusedTile(step, step);
    }

    /** Shrinks the focused tile by `step`, giving the space to its neighbor — see
     * `growFocusedTile`. */
    shrinkFocusedTile(step: number): boolean {
        return this.resizeFocusedTile(-step, step);
    }

    /** Shared implementation for `growFocusedTile`/`shrinkFocusedTile`. Clamps the
     * target height to `[floor, total - floor]`, where `floor` is
     * `min(abs(floorCandidate), total / 2)` — normally exactly `floorCandidate` (the
     * configured step; `abs` guards against a caller passing a negative step), but
     * capped at half the pair's combined height so the range is never empty, however
     * small the stack. This is what lets `resizeTile` below never throw its "pushed
     * to zero or below" error. */
    private resizeFocusedTile(delta: number, floorCandidate: number): boolean {
        const index = this.requireTileIndex(this.focusedTile);
        const edge: VerticalResizeEdge = index < this.stack.length - 1 ? 'bottom' : 'top';
        const neighborIndex = edge === 'bottom' ? index + 1 : index - 1;
        const neighbor = this.stack[neighborIndex];
        if (neighbor === undefined) {
            return false;
        }
        const current = this.stack[index].height;
        const total = current + neighbor.height;
        const floor = Math.min(Math.abs(floorCandidate), total / 2);
        const target = Math.min(total - floor, Math.max(floor, current + delta));
        if (target === current) {
            return false;
        }
        this.resizeTile(this.focusedTile, target, edge);
        return true;
    }

    /** Derives a tile's y/height sub-rect from the column's own full rect (from
     * `Grid.columnRect`), spacing stacked tiles apart by `rowGap`. */
    tileRect(id: number, columnRect: Rect): Rect {
        const index = this.requireTileIndex(id);
        let y = columnRect.y;
        for (let i = 0; i < index; i++) {
            y += this.stack[i].height + this.rowGap;
        }
        return {
            x: columnRect.x,
            y,
            width: columnRect.width,
            height: this.stack[index].height,
        };
    }

    /** Preview-only: rects for every tile except `excludeTileId` (if given), as if a
     * new tile of `gapHeight` were being inserted at `index` — reserves that much
     * space and shifts everything from `index` on down, without mutating the column,
     * redistributing height, or touching any existing tile's own height. Used to
     * render a live drag-to-stack gap preview. The eventual committed insert
     * (`insertTileAt`) still evenly redistributes height across the whole stack, so a
     * cross-column drop can show a small one-time height jump on release — an
     * accepted, documented visual note, not solved here
     * (docs: 2026-09-03-drag-to-stack-design). A trailing gap (`index === others.length`,
     * appending after everything) has no later tile to shift down, which would
     * otherwise leave the preview visually unchanged — so that case instead shrinks
     * the immediately preceding tile by `gapHeight` to make the reserved space visible.
     * That shrink only applies with no `excludeTileId`: when a tile IS excluded (a
     * same-column reorder preview), its own height already funds the gap, so shrinking
     * the trailing neighbor too would double-count it and collapse it toward 0
     * (docs: 2026-09-18-drag-stack-phantom-design). */
    previewRectsWithGapAt(
        index: number,
        gapHeight: number,
        columnRect: Rect,
        excludeTileId?: number,
    ): Map<number, Rect> {
        const others = this.stack.filter((tile) => tile.id !== excludeTileId);
        const result = new Map<number, Rect>();
        let y = columnRect.y;
        let cursor = 0;
        for (let slot = 0; slot <= others.length; slot++) {
            if (slot === index) {
                y += gapHeight + this.rowGap;
                continue;
            }
            const tileIndex = cursor++;
            const tile = others[tileIndex];
            const isTrailingNeighbor =
                excludeTileId === undefined && index === others.length && tileIndex === others.length - 1;
            const height = isTrailingNeighbor ? Math.max(0, tile.height - gapHeight - this.rowGap) : tile.height;
            result.set(tile.id, { x: columnRect.x, y, width: columnRect.width, height });
            y += tile.height + this.rowGap;
        }
        return result;
    }

    /** Preview-only: rects for every tile except `excludeTileId`, as if it had already
     * been removed and the rest simply shifted up to close the gap it left — without
     * mutating the column, redistributing height, or touching any remaining tile's
     * own height. The eventual committed removal (`removeTile`) still redistributes
     * height proportionally, so this can show a small one-time height jump on
     * release too — same accepted trade-off as `previewRectsWithGapAt`
     * (docs: 2026-09-03-drag-to-stack-design). */
    previewRectsWithoutTile(excludeTileId: number, columnRect: Rect): Map<number, Rect> {
        const result = new Map<number, Rect>();
        let y = columnRect.y;
        for (const tile of this.stack) {
            if (tile.id === excludeTileId) {
                continue;
            }
            result.set(tile.id, { x: columnRect.x, y, width: columnRect.width, height: tile.height });
            y += tile.height + this.rowGap;
        }
        return result;
    }

    /** Moves tile focus up (toward the top of the stack). No-op at the top. Returns
     * whether focus actually moved. */
    focusUp(): boolean {
        return this.moveTileFocus(-1);
    }

    /** Moves tile focus down (toward the bottom of the stack). No-op at the bottom.
     * Returns whether focus actually moved. */
    focusDown(): boolean {
        return this.moveTileFocus(1);
    }

    private moveTileFocus(step: number): boolean {
        const index = this.stack.findIndex((tile) => tile.id === this.focusedTile);
        const target = index + step;
        if (target < 0 || target >= this.stack.length) {
            return false;
        }
        this.focusedTile = this.stack[target].id;
        return true;
    }

    /** Sum of every tile's own height, excluding gaps. */
    private heightSum(): number {
        return this.stack.reduce((sum, tile) => sum + tile.height, 0);
    }

    /** The column's total height budget, including the gaps between its stacked tiles —
     * derived rather than stored, since the tile heights are the only persisted state. */
    private totalHeight(): number {
        return this.heightSum() + this.rowGap * (this.stack.length - 1);
    }

    private requireTileIndex(id: number): number {
        const index = this.stack.findIndex((tile) => tile.id === id);
        if (index === -1) {
            throw new Error(`Unknown tile id: ${id}`);
        }
        return index;
    }
}

/** Scales `heights` to integers summing to `budget`, remainder on the last; null if the last would be < 1. */
function scaleToBudget(heights: readonly number[], budget: number): number[] | null {
    if (heights.length === 1) {
        return [budget];
    }
    const sum = heights.reduce((total, height) => total + height, 0);
    const scaled = heights.slice(0, -1).map((height) => Math.max(1, Math.floor((height * budget) / sum)));
    const last = budget - scaled.reduce((total, height) => total + height, 0);
    return last < 1 ? null : scaled.concat(last);
}
