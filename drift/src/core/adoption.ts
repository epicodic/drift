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
    /** A free-floating window: it decides its row band and may be the active one, but never forms a column. */
    readonly floating?: boolean;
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
    /** Free-floating window ids in this band. */
    readonly floating: readonly string[];
}

export interface AdoptedStack {
    readonly activity: string;
    readonly desktop: string;
    /** Index of the row to make active; may name a band with no row (the strip stack creates it lazily). */
    readonly activeRow: number;
    /** Ascending by index; only bands that hold at least one window, tiled or floating. */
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

interface ColumnDraft {
    readonly left: number;
    right: number;
    readonly members: AdoptionWindow[];
}

/** True when two 1-D spans share positive length; touching edges do not overlap. */
function spansOverlap(startA: number, lengthA: number, startB: number, lengthB: number): boolean {
    return startA < startB + lengthB && startB < startA + lengthA;
}

function horizontalOverlap(draft: ColumnDraft, frame: Rect): number {
    return Math.min(draft.right, frame.x + frame.width) - Math.max(draft.left, frame.x);
}

function canJoin(draft: ColumnDraft, frame: Rect): boolean {
    return (
        spansOverlap(draft.left, draft.right - draft.left, frame.x, frame.width) &&
        draft.members.every((member) => !spansOverlap(member.frame.y, member.frame.height, frame.y, frame.height))
    );
}

/** The joinable draft with the largest horizontal overlap; ties go to the leftmost. */
function bestDraft(drafts: readonly ColumnDraft[], frame: Rect): ColumnDraft | null {
    let best: ColumnDraft | null = null;
    let bestOverlap = 0;
    for (const draft of drafts) {
        if (!canJoin(draft, frame)) {
            continue;
        }
        const overlap = horizontalOverlap(draft, frame);
        if (best === null || overlap > bestOverlap) {
            best = draft;
            bestOverlap = overlap;
        }
    }
    return best;
}

function byTopId(a: AdoptionWindow, b: AdoptionWindow): number {
    return a.frame.y - b.frame.y || compareIds(a.id, b.id);
}

function toColumn(draft: ColumnDraft): AdoptedColumn {
    const members = draft.members.slice().sort(byTopId);
    return {
        width: members.reduce((widest, member) => Math.max(widest, member.frame.width), 0),
        tiles: members.map((member) => ({ windowId: member.id, height: member.frame.height })),
    };
}

/**
 * Orders a row's windows into columns, left to right (REQ-5), stacking windows that overlap horizontally
 * but not vertically (REQ-6). Windows are taken by left edge; each joins the draft column whose span
 * (the union of its members' spans) it overlaps most, provided it overlaps no member vertically.
 */
export function inferColumns(windows: readonly AdoptionWindow[]): AdoptedColumn[] {
    const drafts: ColumnDraft[] = [];
    for (const window of windows.slice().sort(byLeftTopId)) {
        const frame = window.frame;
        const draft = bestDraft(drafts, frame);
        if (draft) {
            draft.members.push(window);
            draft.right = Math.max(draft.right, frame.x + frame.width);
        } else {
            drafts.push({ left: frame.x, right: frame.x + frame.width, members: [window] });
        }
    }
    return drafts.map(toColumn);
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
        .map((index) => {
            const members = bands.get(index) ?? [];
            return {
                index,
                columns: inferColumns(members.filter((window) => window.floating !== true)),
                floating: members.filter((window) => window.floating === true).map((window) => window.id),
            };
        });
    const active = group.windows.find((window) => window.active);
    const activeRow = active ? rowBand(active.frame, area) : 0;
    return { activity: group.activity, desktop: group.desktop, activeRow, rows };
}

/**
 * Infers, per activity and desktop, the rows, columns and stacks of already-open windows from their
 * geometry (REQ-4 to REQ-7). Stacks come in order of first appearance; the input is not mutated.
 * All frame and area coordinates and sizes must be finite numbers.
 */
export function inferAdoption(windows: readonly AdoptionWindow[], area: Rect): AdoptedStack[] {
    return groupByStack(windows).map((group) => inferStack(group, area));
}
