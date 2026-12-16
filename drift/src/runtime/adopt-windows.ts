// Adoption at start: repairs and honours the marks Drift left on windows, then rebuilds rows, columns and
// stacks of the windows that are already open from their geometry, in one pass without focus or animation.
import { inferAdoption, type AdoptedRow, type AdoptedStack, type AdoptionWindow } from '../core/adoption';
import type { Rect } from '../core/coordinates';
import type { WindowMarks } from '../core/window-marks';
import { resolveWidth, type ColumnAlign, type WindowRule } from '../core/window-rules';
import { debug } from '../debug';
import { formatWindow } from '../debug/log-format';
import type { WindowAdapter } from '../kwin/window-adapter';
import type { WorkspaceAdapter } from '../kwin/workspace-adapter';
import type {
    AdoptionBuildColumn,
    AdoptionBuildFloating,
    AdoptionBuildRow,
    AdoptionBuildStack,
    AdoptionBuildTile,
} from './adoption-build';
import type { StripManager } from './strip-manager';
import type { AdoptionAdmission, WindowManager } from './window-manager';

export interface AdoptionDeps {
    readonly workspace: Pick<WorkspaceAdapter, 'windowList' | 'activeWindow'>;
    readonly windowManager: Pick<WindowManager, 'admitForAdoption' | 'adoptUndocked' | 'clearStaleLayers'>;
    readonly stripManager: Pick<StripManager, 'adopt'>;
    readonly marks: WindowMarks;
    /** The raw working area: the rect StripStack spaces rows by. */
    readonly area: Rect;
}

interface Classified {
    readonly candidates: AdoptionWindow[];
    readonly rules: Map<string, WindowRule>;
    readonly counts: { undocked: number; floated: number; ignored: number };
}

export function adoptRunningWindows(deps: AdoptionDeps): void {
    const all = deps.workspace.windowList();
    const activeId = deps.workspace.activeWindow()?.id ?? null;
    deps.marks.batch(() => {
        const repaired = repairSkipTaskbar(all, deps.marks);
        deps.marks.retainOnly(new Set(all.map((win) => win.id)));
        const classified = classify(all, activeId, deps);
        const { undocked, floated, ignored } = classified.counts;
        debug(
            `adoption: windows=${all.length} skipTaskbarRepaired=${repaired} undocked=${undocked} ` +
                `floated=${floated} candidates=${classified.candidates.length} ignored=${ignored}`,
        );
        const byId = new Map(all.map((win) => [win.id, win] as const));
        const stacks = inferAdoption(classified.candidates, deps.area).map((stack) =>
            toBuildStack(stack, byId, classified.rules, activeId, deps.area),
        );
        stacks.forEach(logStack);
        let count: ReturnType<StripManager['adopt']>;
        try {
            count = deps.stripManager.adopt(stacks);
        } finally {
            deps.windowManager.clearStaleLayers(all);
        }
        debug(`adoption: render written=${count.written} inPlace=${count.inPlace}`);
    });
}

/** Clears skipTaskbar on windows Drift had parked in a hidden row; returns how many. */
function repairSkipTaskbar(all: readonly WindowAdapter[], marks: WindowMarks): number {
    const marked = new Set(marks.windowsWith('skipTaskbar'));
    let repaired = 0;
    for (const win of all) {
        if (!marked.has(win.id)) {
            continue;
        }
        win.setSkipTaskbar(false);
        marks.remove(win.id, 'skipTaskbar');
        repaired++;
    }
    return repaired;
}

function classify(all: readonly WindowAdapter[], activeId: string | null, deps: AdoptionDeps): Classified {
    const undockMarked = new Set(deps.marks.windowsWith('undocked'));
    const result: Classified = {
        candidates: [],
        rules: new Map(),
        counts: { undocked: 0, floated: 0, ignored: 0 },
    };
    for (const win of all) {
        const { admission, undocked, staleMarkDropped } = admitAtStart(win, undockMarked.has(win.id), deps);
        if (admission.kind === 'tile' || admission.kind === 'float') {
            result.candidates.push({
                id: win.id,
                frame: win.frameGeometry(),
                activity: admission.assignment.activity,
                desktop: admission.assignment.desktop,
                minimized: win.isMinimized(),
                active: win.id === activeId,
                floating: admission.kind === 'float',
            });
        }
        if (admission.kind === 'tile' && admission.rule !== null) {
            result.rules.set(win.id, admission.rule);
        }
        if (admission.kind === 'float') {
            if (undocked) {
                result.counts.undocked++;
            } else {
                result.counts.floated++;
            }
        } else if (admission.kind !== 'tile') {
            result.counts.ignored++;
        }
        debug(`adoption: ${logKind(admission, undocked, staleMarkDropped)} ${formatWindow(win)}`);
    }
    return result;
}

interface StartAdmission {
    readonly admission: AdoptionAdmission;
    readonly undocked: boolean;
    readonly staleMarkDropped: boolean;
}

/** Admits `win` for adoption. An undock-marked window that is no longer undockable falls back to plain admission
 * (it may still be free-floating), and its stale undock mark is dropped. */
function admitAtStart(win: WindowAdapter, marked: boolean, deps: AdoptionDeps): StartAdmission {
    if (!marked) {
        return { admission: deps.windowManager.admitForAdoption(win), undocked: false, staleMarkDropped: false };
    }
    const undockedAdmission = deps.windowManager.adoptUndocked(win);
    if (undockedAdmission.kind !== 'ignored') {
        return { admission: undockedAdmission, undocked: true, staleMarkDropped: false };
    }
    deps.marks.remove(win.id, 'undocked');
    return { admission: deps.windowManager.admitForAdoption(win), undocked: false, staleMarkDropped: true };
}

function logKind(admission: AdoptionAdmission, undocked: boolean, staleMarkDropped: boolean): string {
    if (admission.kind !== 'float') {
        return admission.kind;
    }
    if (undocked) {
        return 'undocked';
    }
    return staleMarkDropped ? 'float (stale undock mark dropped)' : 'float';
}

function toBuildStack(
    stack: AdoptedStack,
    byId: ReadonlyMap<string, WindowAdapter>,
    rules: ReadonlyMap<string, WindowRule>,
    activeId: string | null,
    area: Rect,
): AdoptionBuildStack {
    return {
        activity: stack.activity,
        desktop: stack.desktop,
        activeRow: stack.activeRow,
        rows: stack.rows.map((row) => toBuildRow(row, byId, rules, activeId, area)),
    };
}

function toBuildRow(
    row: AdoptedRow,
    byId: ReadonlyMap<string, WindowAdapter>,
    rules: ReadonlyMap<string, WindowRule>,
    activeId: string | null,
    area: Rect,
): AdoptionBuildRow {
    const columns: AdoptionBuildColumn[] = [];
    for (const column of row.columns) {
        const tiles: AdoptionBuildTile[] = [];
        for (const tile of column.tiles) {
            const win = byId.get(tile.windowId);
            if (win === undefined) {
                // Guards against an inference result naming a window that is not in the window list.
                debug(`adoption: no window for id ${tile.windowId}, skipped`);
                continue;
            }
            tiles.push({ win, height: tile.height });
        }
        if (tiles.length > 0) {
            columns.push({ width: ruleWidth(tiles, rules) ?? column.width, tiles, align: ruleAlign(tiles, rules) });
        }
    }
    const floating: AdoptionBuildFloating[] = [];
    for (const windowId of row.floating) {
        const win = byId.get(windowId);
        if (win === undefined) {
            debug(`adoption: no window for id ${windowId}, skipped`);
            continue;
        }
        const frame = win.frameGeometry();
        floating.push({
            win,
            resting: { x: frame.x, y: frame.y - row.index * area.height, width: frame.width, height: frame.height },
        });
    }
    // Tile-only: it drives Strip.adoptColumns focus. An active floating window picks the row via inferAdoption.
    const holdsActive = columns.some((column) => column.tiles.some((tile) => tile.win.id === activeId));
    return { index: row.index, columns, focusWindowId: holdsActive ? activeId : null, floating };
}

/** The width of the topmost tile whose rule sets one; undefined to keep the inferred width. */
function ruleWidth(tiles: readonly AdoptionBuildTile[], rules: ReadonlyMap<string, WindowRule>): number | undefined {
    for (const tile of tiles) {
        const rule = rules.get(tile.win.id);
        if (rule?.width !== undefined) {
            return resolveWidth(rule.width, tile.win.screenWidth());
        }
    }
    return undefined;
}

function ruleAlign(tiles: readonly AdoptionBuildTile[], rules: ReadonlyMap<string, WindowRule>): ColumnAlign | null {
    for (const tile of tiles) {
        const align = rules.get(tile.win.id)?.align;
        if (align !== undefined) {
            return align;
        }
    }
    return null;
}

function logStack(stack: AdoptionBuildStack): void {
    const focus = stack.rows.map((row) => row.focusWindowId).find((id) => id !== null) ?? 'none';
    const rows = stack.rows.map((row) => row.index).join(',');
    const floating = stack.rows.flatMap((row) => row.floating.map((entry) => entry.win.id)).join(',') || 'none';
    debug(
        `adoption: stack=${stack.activity}|${stack.desktop} rows=${rows} activeRow=${stack.activeRow} ` +
            `focus=${focus} floating=${floating}`,
    );
}
