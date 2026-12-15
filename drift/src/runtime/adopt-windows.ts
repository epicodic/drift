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
import type { AdoptionBuildColumn, AdoptionBuildRow, AdoptionBuildStack, AdoptionBuildTile } from './adoption-build';
import type { StripManager } from './strip-manager';
import type { WindowManager } from './window-manager';

export interface AdoptionDeps {
    readonly workspace: Pick<WorkspaceAdapter, 'windowList' | 'activeWindow'>;
    readonly windowManager: Pick<WindowManager, 'admitForAdoption' | 'adoptUndocked'>;
    readonly stripManager: Pick<StripManager, 'adopt'>;
    readonly marks: WindowMarks;
    /** The raw working area: the rect StripStack spaces rows by. */
    readonly area: Rect;
}

interface Classified {
    readonly candidates: AdoptionWindow[];
    readonly rules: Map<string, WindowRule>;
    readonly counts: { undocked: number; ruleFloated: number; ignored: number };
}

export function adoptRunningWindows(deps: AdoptionDeps): void {
    const all = deps.workspace.windowList();
    const activeId = deps.workspace.activeWindow()?.id ?? null;
    deps.marks.batch(() => {
        const repaired = repairSkipTaskbar(all, deps.marks);
        deps.marks.retainOnly(new Set(all.map((win) => win.id)));
        const classified = classify(all, activeId, deps);
        const { undocked, ruleFloated, ignored } = classified.counts;
        debug(
            `adoption: windows=${all.length} skipTaskbarRepaired=${repaired} undocked=${undocked} ` +
                `ruleFloated=${ruleFloated} candidates=${classified.candidates.length} ignored=${ignored}`,
        );
        const byId = new Map(all.map((win) => [win.id, win] as const));
        const stacks = inferAdoption(classified.candidates, deps.area).map((stack) =>
            toBuildStack(stack, byId, classified.rules, activeId),
        );
        stacks.forEach(logStack);
        const count = deps.stripManager.adopt(stacks);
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
        counts: { undocked: 0, ruleFloated: 0, ignored: 0 },
    };
    for (const win of all) {
        if (undockMarked.has(win.id)) {
            const adopted = deps.windowManager.adoptUndocked(win);
            if (adopted) {
                result.counts.undocked++;
            } else {
                result.counts.ignored++;
            }
            debug(`adoption: ${adopted ? 'undocked' : 'ignored'} ${formatWindow(win)}`);
            continue;
        }
        const admission = deps.windowManager.admitForAdoption(win);
        if (admission.kind === 'tile') {
            result.candidates.push({
                id: win.id,
                frame: win.frameGeometry(),
                activity: admission.assignment.activity,
                desktop: admission.assignment.desktop,
                minimized: win.isMinimized(),
                active: win.id === activeId,
            });
            if (admission.rule !== null) {
                result.rules.set(win.id, admission.rule);
            }
        } else if (admission.kind === 'rule-float') {
            result.counts.ruleFloated++;
        } else {
            result.counts.ignored++;
        }
        debug(`adoption: ${admission.kind} ${formatWindow(win)}`);
    }
    return result;
}

function toBuildStack(
    stack: AdoptedStack,
    byId: ReadonlyMap<string, WindowAdapter>,
    rules: ReadonlyMap<string, WindowRule>,
    activeId: string | null,
): AdoptionBuildStack {
    return {
        activity: stack.activity,
        desktop: stack.desktop,
        activeRow: stack.activeRow,
        rows: stack.rows.map((row) => toBuildRow(row, byId, rules, activeId)),
    };
}

function toBuildRow(
    row: AdoptedRow,
    byId: ReadonlyMap<string, WindowAdapter>,
    rules: ReadonlyMap<string, WindowRule>,
    activeId: string | null,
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
    const holdsActive = columns.some((column) => column.tiles.some((tile) => tile.win.id === activeId));
    return { index: row.index, columns, focusWindowId: holdsActive ? activeId : null };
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
    debug(
        `adoption: stack=${stack.activity}|${stack.desktop} rows=${rows} activeRow=${stack.activeRow} focus=${focus}`,
    );
}
