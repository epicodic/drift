// The adoption build description: rows, columns and stacks of already-open windows, resolved to
// window adapters, handed from the adoption orchestrator down to StripManager, StripStack and Strip.
import type { Rect } from '../core/coordinates';
import type { ColumnAlign } from '../core/window-rules';
import type { WindowAdapter } from '../kwin/window-adapter';

export interface AdoptionBuildTile {
    readonly win: WindowAdapter;
    /** The window's current frame height in pixels. */
    readonly height: number;
}

export interface AdoptionBuildColumn {
    /** Inferred width, or the rule width when a tile's rule sets one. */
    readonly width: number;
    /** Top to bottom. */
    readonly tiles: readonly AdoptionBuildTile[];
    /** Rule alignment; applied only if this column ends focused in its row. */
    readonly align: ColumnAlign | null;
}

export interface AdoptionBuildFloating {
    readonly win: WindowAdapter;
    /** Where it rests while its row is active: its frame shifted back into the visible band. */
    readonly resting: Rect;
}

export interface AdoptionBuildRow {
    readonly index: number;
    /** Left to right. */
    readonly columns: readonly AdoptionBuildColumn[];
    /** The active window when it is in this row: it gets row focus and is revealed. Otherwise null. */
    readonly focusWindowId: string | null;
    /** Free-floating windows of this row. */
    readonly floating: readonly AdoptionBuildFloating[];
}

export interface AdoptionBuildStack {
    readonly activity: string;
    readonly desktop: string;
    readonly activeRow: number;
    /** Ascending by index. */
    readonly rows: readonly AdoptionBuildRow[];
}

/** Geometry writes of an adoption render: windows moved and windows already in place. */
export interface AdoptionRenderCount {
    written: number;
    inPlace: number;
}
