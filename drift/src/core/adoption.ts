// Adoption inference (ADR-2): rebuilds rows, columns and stacks from the geometry of windows that were
// already open when Drift started. Pure and KWin-free; the runtime supplies eligible windows only.
import type { Rect } from './coordinates';

/** An adoption candidate already judged eligible by the caller (ADR-2). */
export interface AdoptionWindow {
    readonly id: string;
    /** Current frame geometry in real screen pixels. */
    readonly frame: Rect;
    readonly activity: string;
    readonly desktop: string;
    /** Carried for the caller; the inference places a minimized window by its geometry like any other. */
    readonly minimized: boolean;
    readonly active: boolean;
}

export interface AdoptedTile {
    readonly windowId: string;
    /** The window's current frame height in pixels. */
    readonly height: number;
}

export interface AdoptedColumn {
    /** The widest member's current frame width in pixels. */
    readonly width: number;
    /** Top to bottom. */
    readonly tiles: readonly AdoptedTile[];
}

export interface AdoptedRow {
    /** Row band relative to the visible working area: 0 visible, negative above, positive below. */
    readonly index: number;
    /** Left to right. */
    readonly columns: readonly AdoptedColumn[];
}

export interface AdoptedStack {
    readonly activity: string;
    readonly desktop: string;
    /** Index of the row to make active; may name a band with no row (the strip stack creates it lazily). */
    readonly activeRow: number;
    /** Ascending by index; only bands that hold at least one window. */
    readonly rows: readonly AdoptedRow[];
}

interface StackGroup {
    readonly activity: string;
    readonly desktop: string;
    readonly windows: AdoptionWindow[];
}

/**
 * The row band containing the frame's centre, counted in `area.height` steps from `area.y`:
 * 0 is the visible band, negative above, positive below. Bands are half-open, so a centre on an
 * edge belongs to the lower band. `area` must be the rect whose height the strip stack uses as row spacing.
 */
export function rowBand(frame: Rect, area: Rect): number {
    if (area.height <= 0) {
        return 0;
    }
    const centreY = frame.y + frame.height / 2;
    return Math.floor((centreY - area.y) / area.height);
}

function byLeftTopId(a: AdoptionWindow, b: AdoptionWindow): number {
    return a.frame.x - b.frame.x || a.frame.y - b.frame.y || compareIds(a.id, b.id);
}

function compareIds(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** Orders a row's windows into columns, left to right. */
export function inferColumns(windows: readonly AdoptionWindow[]): AdoptedColumn[] {
    return windows
        .slice()
        .sort(byLeftTopId)
        .map((window) => ({
            width: window.frame.width,
            tiles: [{ windowId: window.id, height: window.frame.height }],
        }));
}

function groupByStack(windows: readonly AdoptionWindow[]): StackGroup[] {
    const groups: StackGroup[] = [];
    for (const window of windows) {
        const group = groups.find((g) => g.activity === window.activity && g.desktop === window.desktop);
        if (group) {
            group.windows.push(window);
        } else {
            groups.push({ activity: window.activity, desktop: window.desktop, windows: [window] });
        }
    }
    return groups;
}

function inferStack(group: StackGroup, area: Rect): AdoptedStack {
    const bands = new Map<number, AdoptionWindow[]>();
    for (const window of group.windows) {
        const band = rowBand(window.frame, area);
        const members = bands.get(band);
        if (members) {
            members.push(window);
        } else {
            bands.set(band, [window]);
        }
    }
    const rows = Array.from(bands.keys())
        .sort((a, b) => a - b)
        .map((index) => ({ index, columns: inferColumns(bands.get(index) ?? []) }));
    return { activity: group.activity, desktop: group.desktop, activeRow: 0, rows };
}

/**
 * Infers, per activity and desktop, the rows, columns and stacks of already-open windows from their
 * geometry (REQ-4 to REQ-7). Stacks come in order of first appearance; the input is not mutated.
 */
export function inferAdoption(windows: readonly AdoptionWindow[], area: Rect): AdoptedStack[] {
    return groupByStack(windows).map((group) => inferStack(group, area));
}
