import { MarkSet, WINDOW_MARKS, isWindowMark } from '../core/window-marks';
import type { MarkChange, WindowMark, WindowMarks } from '../core/window-marks';
import { debug } from '../debug';
import {
    MAX_CONSECUTIVE_FAILURES,
    PRAGMA_SET_BUSY_TIMEOUT,
    PRAGMA_SET_SYNC_NORMAL,
    PRAGMA_SET_WAL,
    applySetting,
    createLocalStorageOpener,
} from './local-storage';
import type { SqlDatabase } from './local-storage';

export const MARK_DATABASE_NAME = 'drift-marks';
export const SQL_CREATE_MARKS =
    'CREATE TABLE IF NOT EXISTS marks(window TEXT NOT NULL, mark TEXT NOT NULL, PRIMARY KEY (window, mark))';
export const SQL_SELECT_MARKS = 'SELECT window, mark FROM marks';
export const SQL_INSERT_MARK = 'INSERT OR IGNORE INTO marks(window, mark) VALUES (?, ?)';
export const SQL_DELETE_MARK = 'DELETE FROM marks WHERE window = ? AND mark = ?';

/** Production entry: the `drift-marks` database through the QML LocalStorage helper under `root`. */
export function createWindowMarks(root: QmlObject): WindowMarks {
    return openMarkStore(() => createLocalStorageOpener(root)(MARK_DATABASE_NAME, '1', 'Drift window marks'));
}

/**
 * Loads the stored marks and returns a mark set that writes its changes back (ADR-1). Never throws: if the
 * database cannot be opened or read, it starts empty and keeps marks in memory only.
 */
export function openMarkStore(open: () => SqlDatabase): WindowMarks {
    const set = new MarkSet();
    let db: SqlDatabase;
    try {
        db = open();
        // Before any statement that takes a lock, as in the log store.
        applySetting(db, PRAGMA_SET_BUSY_TIMEOUT);
        db.transaction((tx) => {
            tx.executeSql(SQL_CREATE_MARKS);
        });
        applySetting(db, PRAGMA_SET_WAL);
        applySetting(db, PRAGMA_SET_SYNC_NORMAL);
        loadInto(db, set);
    } catch (error) {
        debug(`window marks: store unavailable, starting empty (${String(error)})`);
        return new StoredWindowMarks(new MarkSet(), null);
    }
    debug(`window marks: loaded ${countMarks(set)}`);
    return new StoredWindowMarks(set, db);
}

function loadInto(db: SqlDatabase, set: MarkSet): void {
    db.transaction((tx) => {
        const rows = tx.executeSql(SQL_SELECT_MARKS).rows;
        for (let index = 0; index < rows.length; index += 1) {
            const row = rows.item(index);
            if (typeof row.window === 'string' && isWindowMark(row.mark)) {
                set.add(row.window, row.mark);
            }
        }
    });
}

function countMarks(set: MarkSet): number {
    let count = 0;
    for (const mark of WINDOW_MARKS) {
        count += set.windowsWith(mark).size;
    }
    return count;
}

/** The last change per (window, mark), dropped when it returns the pair to its state before the first change. */
function netChanges(changes: readonly MarkChange[]): MarkChange[] {
    const byKey = new Map<string, { first: MarkChange; last: MarkChange }>();
    for (const change of changes) {
        const key = `${change.windowId}\n${change.mark}`;
        const entry = byKey.get(key);
        byKey.set(key, { first: entry?.first ?? change, last: change });
    }
    return Array.from(byKey.values())
        .filter(({ first, last }) => first.present === last.present)
        .map(({ last }) => last);
}

class StoredWindowMarks implements WindowMarks {
    private pending: MarkChange[] = [];
    private batchDepth = 0;
    private failures = 0;

    /** `db` is null when the store is unavailable or disabled: memory only. */
    constructor(
        private readonly set: MarkSet,
        private db: SqlDatabase | null,
    ) {}

    has(windowId: string, mark: WindowMark): boolean {
        return this.set.has(windowId, mark);
    }

    windowsWith(mark: WindowMark): ReadonlySet<string> {
        return this.set.windowsWith(mark);
    }

    add(windowId: string, mark: WindowMark): void {
        this.record(this.set.add(windowId, mark));
    }

    remove(windowId: string, mark: WindowMark): void {
        this.record(this.set.remove(windowId, mark));
    }

    forgetWindow(windowId: string): void {
        this.record(this.set.forgetWindow(windowId));
    }

    retainOnly(windowIds: ReadonlySet<string>): void {
        this.record(this.set.retainOnly(windowIds));
    }

    batch(run: () => void): void {
        this.batchDepth += 1;
        try {
            run();
        } finally {
            this.batchDepth -= 1;
            if (this.batchDepth === 0) {
                this.flush();
            }
        }
    }

    private record(changes: readonly MarkChange[]): void {
        if (changes.length === 0) {
            return;
        }
        for (const change of changes) {
            this.pending.push(change);
        }
        if (this.batchDepth === 0) {
            this.flush();
        }
    }

    private flush(): void {
        const changes = netChanges(this.pending);
        this.pending = [];
        const db = this.db;
        if (db === null || changes.length === 0) {
            return;
        }
        try {
            db.transaction((tx) => {
                for (const { windowId, mark, present } of changes) {
                    tx.executeSql(present ? SQL_INSERT_MARK : SQL_DELETE_MARK, [windowId, mark]);
                }
            });
            this.failures = 0;
        } catch (error) {
            this.recordFailure(changes, error);
        }
    }

    /** Keeps the failed changes for the next flush; three failures in a row end writing for this session. */
    private recordFailure(changes: readonly MarkChange[], error: unknown): void {
        debug(`window marks: write failed (${String(error)})`);
        this.failures += 1;
        if (this.failures >= MAX_CONSECUTIVE_FAILURES) {
            this.db = null;
            debug('window marks: store disabled for this session');
            return;
        }
        this.pending = changes.concat(this.pending);
    }
}
