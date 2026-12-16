/** A window property Drift sets and must remember across script reloads (ADR-1). */
export type WindowMark = 'skipTaskbar' | 'undocked' | 'keepBelow' | 'keepAbove';

/** Every mark kind, in a stable order. */
export const WINDOW_MARKS: readonly WindowMark[] = ['skipTaskbar', 'undocked', 'keepBelow', 'keepAbove'];

/** True for a value that names a known mark; unknown stored values are ignored (forward compatibility). */
export function isWindowMark(value: unknown): value is WindowMark {
    return typeof value === 'string' && (WINDOW_MARKS as readonly string[]).includes(value);
}

/** One effective change of the mark set: the mark became present or absent on the window. */
export interface MarkChange {
    readonly windowId: string;
    readonly mark: WindowMark;
    readonly present: boolean;
}

/** The marks Drift has set, as runtime and core see them. Implementations never throw. */
export interface WindowMarks {
    has(windowId: string, mark: WindowMark): boolean;
    windowsWith(mark: WindowMark): ReadonlySet<string>;
    add(windowId: string, mark: WindowMark): void;
    remove(windowId: string, mark: WindowMark): void;
    /** Drops every mark of a closed window. */
    forgetWindow(windowId: string): void;
    /** Drops the entries of every window not in `windowIds`. */
    retainOnly(windowIds: ReadonlySet<string>): void;
    /** Groups the changes made inside `run` into one write. */
    batch(run: () => void): void;
}

/** The in-memory mark set; every mutation returns its effective changes, empty on a no-op. */
export class MarkSet {
    private readonly byWindow = new Map<string, Set<WindowMark>>();

    has(windowId: string, mark: WindowMark): boolean {
        return this.byWindow.get(windowId)?.has(mark) ?? false;
    }

    windowsWith(mark: WindowMark): ReadonlySet<string> {
        const result = new Set<string>();
        for (const [windowId, marks] of this.byWindow) {
            if (marks.has(mark)) {
                result.add(windowId);
            }
        }
        return result;
    }

    add(windowId: string, mark: WindowMark): MarkChange[] {
        const marks = this.byWindow.get(windowId) ?? new Set<WindowMark>();
        if (marks.has(mark)) {
            return [];
        }
        marks.add(mark);
        this.byWindow.set(windowId, marks);
        return [{ windowId, mark, present: true }];
    }

    remove(windowId: string, mark: WindowMark): MarkChange[] {
        const marks = this.byWindow.get(windowId);
        if (marks === undefined || !marks.has(mark)) {
            return [];
        }
        marks.delete(mark);
        if (marks.size === 0) {
            this.byWindow.delete(windowId);
        }
        return [{ windowId, mark, present: false }];
    }

    forgetWindow(windowId: string): MarkChange[] {
        const marks = this.byWindow.get(windowId);
        if (marks === undefined) {
            return [];
        }
        this.byWindow.delete(windowId);
        return Array.from(marks).map((mark) => ({ windowId, mark, present: false }));
    }

    retainOnly(windowIds: ReadonlySet<string>): MarkChange[] {
        const changes: MarkChange[] = [];
        for (const windowId of Array.from(this.byWindow.keys())) {
            if (!windowIds.has(windowId)) {
                for (const change of this.forgetWindow(windowId)) {
                    changes.push(change);
                }
            }
        }
        return changes;
    }
}

/** Marks kept in memory only: the default for constructors and tests, and nothing is ever written. */
export function createMemoryWindowMarks(): WindowMarks {
    const set = new MarkSet();
    return {
        has: (windowId, mark) => set.has(windowId, mark),
        windowsWith: (mark) => set.windowsWith(mark),
        add: (windowId, mark) => void set.add(windowId, mark),
        remove: (windowId, mark) => void set.remove(windowId, mark),
        forgetWindow: (windowId) => void set.forgetWindow(windowId),
        retainOnly: (windowIds) => void set.retainOnly(windowIds),
        batch: (run) => run(),
    };
}
