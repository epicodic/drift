// The diagnostic log store (story 001, A3). Each entry becomes one row of a QML LocalStorage (SQLite) database,
// committed before `write` returns (REQ-3); the stored entry text stays at most 10 MB (REQ-10). KWin-free: the
// glue in `log-sink.ts` supplies the opener. Every failure is swallowed so Drift keeps tiling (REQ-12).

import { DISCARDING_LOG_SINK, formatLogEntry } from '../debug';
import type { LogEntry, LogSink } from '../debug';

/** One result row of Qt's `executeSql`, keyed by column name. */
export type SqlRow = Readonly<Record<string, unknown>>;

export interface SqlRows {
    readonly length: number;
    item(index: number): SqlRow;
}

export interface SqlResult {
    readonly rows: SqlRows;
}

export interface SqlTransaction {
    executeSql(sql: string, args?: readonly unknown[]): SqlResult;
}

/** The part of Qt's LocalStorage database the sink uses: commits when the callback returns, rolls back and rethrows when it throws. */
export interface SqlDatabase {
    transaction(callback: (tx: SqlTransaction) => void): void;
}

/** Outcome of the write settings, read back after setting them (DEC-7, DEC-9). */
export interface StoreSetup {
    /** `journal_mode` reads `wal` and `synchronous` reads 1 (NORMAL). */
    readonly settingsApplied: boolean;
    /** `busy_timeout` reads `BUSY_TIMEOUT_MS`. */
    readonly busyTimeoutApplied: boolean;
}

export interface StoreSinkOptions {
    /** Bound on the stored entry text in UTF-8 bytes; defaults to `LOG_SIZE_LIMIT_BYTES`. */
    readonly limitBytes?: number;
    /** Observes the setup outcome (tests); nothing is shown or logged. */
    readonly onSetup?: (setup: StoreSetup) => void;
}

export const LOG_DATABASE_NAME = 'drift-log';
export const LOG_SIZE_LIMIT_BYTES = 10000000;
export const BUSY_TIMEOUT_MS = 100;
export const MAX_CONSECUTIVE_FAILURES = 3;
export const PRUNE_PAGE_ROWS = 256;

export const SQL_COMMIT = 'COMMIT';
export const SQL_BEGIN = 'BEGIN';
export const SQL_CREATE_TABLE =
    'CREATE TABLE IF NOT EXISTS log(' +
    'seq INTEGER PRIMARY KEY AUTOINCREMENT, bytes INTEGER NOT NULL, line TEXT NOT NULL)';
export const SQL_INSERT = 'INSERT INTO log(bytes, line) VALUES (?, ?)';
export const SQL_TOTAL_BYTES = 'SELECT COALESCE(SUM(bytes), 0) AS total FROM log';
export const SQL_OLDEST_PAGE = 'SELECT seq, bytes FROM log WHERE seq > ? ORDER BY seq LIMIT ?';
export const SQL_DELETE_THROUGH = 'DELETE FROM log WHERE seq <= ?';
export const PRAGMA_SET_BUSY_TIMEOUT = `PRAGMA busy_timeout=${BUSY_TIMEOUT_MS}`;
export const PRAGMA_SET_WAL = 'PRAGMA journal_mode=WAL';
export const PRAGMA_SET_SYNC_NORMAL = 'PRAGMA synchronous=NORMAL';
export const PRAGMA_GET_JOURNAL_MODE = 'PRAGMA journal_mode';
export const PRAGMA_GET_SYNCHRONOUS = 'PRAGMA synchronous';
export const PRAGMA_GET_BUSY_TIMEOUT = 'PRAGMA busy_timeout';

/** UTF-8 length of `text`; a lone surrogate counts as its 3-byte U+FFFD replacement. `TextEncoder` is not assumed. */
export function utf8ByteLength(text: string): number {
    let bytes = 0;
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length && isLowSurrogate(text.charCodeAt(i + 1))) {
            bytes += 4;
            i += 1;
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

/**
 * Opens the store and returns a sink that commits each entry before `write` returns. Never throws: an open or
 * schema failure gives `DISCARDING_LOG_SINK`; failed write settings leave the database's defaults in place, and
 * if neither WAL nor the short busy timeout took effect, or the connection cannot commit after setup, logging is off
 * for the session (`DISCARDING_LOG_SINK`).
 */
export function createStoreSink(open: () => SqlDatabase, options: StoreSinkOptions = {}): LogSink {
    const limit = options.limitBytes === undefined ? LOG_SIZE_LIMIT_BYTES : options.limitBytes;
    let db: SqlDatabase;
    try {
        db = open();
    } catch (error) {
        void error;
        return DISCARDING_LOG_SINK;
    }
    // Before any statement that takes a lock, so no wait can last Qt's default 5 s (DEC-9).
    applySetting(db, PRAGMA_SET_BUSY_TIMEOUT);
    try {
        db.transaction((tx) => {
            tx.executeSql(SQL_CREATE_TABLE);
        });
    } catch (error) {
        void error;
        return DISCARDING_LOG_SINK;
    }
    applySetting(db, PRAGMA_SET_WAL);
    applySetting(db, PRAGMA_SET_SYNC_NORMAL);
    const readBack = readSetup(db);
    if (options.onSetup !== undefined) {
        try {
            options.onSetup(readBack.setup);
        } catch (error) {
            void error;
        }
    }
    // With neither WAL nor the short busy timeout, a write could wait up to Qt's default 5 s on a lock (DEC-10).
    if (!readBack.walApplied && !readBack.setup.busyTimeoutApplied) {
        return DISCARDING_LOG_SINK;
    }
    // Qt ignores a failed commit at the end of a transaction, so a broken connection would lose every entry silently.
    if (!commitsCleanly(db)) {
        return DISCARDING_LOG_SINK;
    }
    const store = new LogStore(db, limit, readTotalOrZero(db));
    store.pruneIfOverLimit();
    return store;
}

class LogStore implements LogSink {
    private readonly db: SqlDatabase;
    private readonly limit: number;
    private total: number;
    private failures = 0;
    private disabled = false;

    constructor(db: SqlDatabase, limit: number, total: number) {
        this.db = db;
        this.limit = limit;
        this.total = total;
    }

    write(entry: LogEntry): void {
        if (this.disabled) {
            return;
        }
        try {
            const line = formatLogEntry(entry);
            const bytes = utf8ByteLength(line);
            this.db.transaction((tx) => {
                tx.executeSql(SQL_INSERT, [bytes, line]);
            });
            this.total += bytes;
            this.failures = 0;
        } catch (error) {
            void error;
            this.recordFailure();
            return;
        }
        this.pruneIfOverLimit();
    }

    /** Prunes in its own transaction, so a failing prune never rolls back an entry. */
    pruneIfOverLimit(): void {
        if (this.disabled || this.total <= this.limit) {
            return;
        }
        try {
            this.total = pruneOldest(this.db, this.total, this.limit);
        } catch (error) {
            void error;
            this.recordFailure();
        }
    }

    /** Three failures in a row end logging for this KWin session; a successful insert resets the count. */
    private recordFailure(): void {
        this.failures += 1;
        if (this.failures >= MAX_CONSECUTIVE_FAILURES) {
            this.disabled = true;
        }
    }
}

/**
 * Deletes the fewest oldest rows that bring `total` to at most `limit` and returns the new total. If the rows run
 * out first, the running total was wrong: nothing is deleted and the total is read again. Throws on failure.
 * An entry larger than `limit` is pruned by its own write.
 */
function pruneOldest(db: SqlDatabase, total: number, limit: number): number {
    const excess = total - limit;
    let freed = 0;
    let cutoff = 0;
    db.transaction((tx) => {
        let pageFull = true;
        while (freed < excess && pageFull) {
            const rows = tx.executeSql(SQL_OLDEST_PAGE, [cutoff, PRUNE_PAGE_ROWS]).rows;
            for (let i = 0; i < rows.length && freed < excess; i += 1) {
                const row = rows.item(i);
                freed += Number(row.bytes);
                cutoff = Number(row.seq);
            }
            pageFull = rows.length === PRUNE_PAGE_ROWS;
        }
        if (freed >= excess) {
            tx.executeSql(SQL_DELETE_THROUGH, [cutoff]);
        }
    });
    return freed >= excess ? total - freed : readTotal(db);
}

/** Runs a pragma that SQLite refuses inside a transaction, by ending and reopening Qt's transaction (A1 Q3). */
function applySetting(db: SqlDatabase, pragma: string): void {
    try {
        db.transaction((tx) => {
            tx.executeSql(SQL_COMMIT);
            finishStatement(tx.executeSql(pragma));
            tx.executeSql(SQL_BEGIN);
        });
    } catch (error) {
        // Fallback: keep the database's own settings, silently (DEC-7, REQ-12).
        void error;
    }
}

/**
 * Reads the result to its end, which ends the statement in Qt. An unread `PRAGMA journal_mode=WAL` stays in progress
 * with its write open: every later commit then fails, and Qt's own commit at the end of a transaction fails silently.
 */
function finishStatement(sqlResult: SqlResult): void {
    void sqlResult.rows.length;
}

/** Whether an explicit `COMMIT` succeeds; unlike Qt's own commit, it throws while a statement is still in progress. */
function commitsCleanly(db: SqlDatabase): boolean {
    try {
        db.transaction((tx) => {
            tx.executeSql(SQL_COMMIT);
            tx.executeSql(SQL_BEGIN);
        });
        return true;
    } catch (error) {
        void error;
        return false;
    }
}

/** `StoreSetup` plus whether WAL alone took effect, which decides whether logging stays on (DEC-10). */
interface SetupReadBack {
    readonly setup: StoreSetup;
    readonly walApplied: boolean;
}

function readSetup(db: SqlDatabase): SetupReadBack {
    let readBack: SetupReadBack = {
        setup: { settingsApplied: false, busyTimeoutApplied: false },
        walApplied: false,
    };
    try {
        // `readTransaction` rejects pragmas (A1 Q3).
        db.transaction((tx) => {
            const journalMode = String(firstValue(tx.executeSql(PRAGMA_GET_JOURNAL_MODE), 'journal_mode'));
            const synchronous = Number(firstValue(tx.executeSql(PRAGMA_GET_SYNCHRONOUS), 'synchronous'));
            const busyTimeout = Number(firstValue(tx.executeSql(PRAGMA_GET_BUSY_TIMEOUT), 'timeout'));
            const walApplied = journalMode.toLowerCase() === 'wal';
            readBack = {
                setup: {
                    settingsApplied: walApplied && synchronous === 1,
                    busyTimeoutApplied: busyTimeout === BUSY_TIMEOUT_MS,
                },
                walApplied,
            };
        });
    } catch (error) {
        void error;
    }
    return readBack;
}

function readTotal(db: SqlDatabase): number {
    let total = 0;
    db.transaction((tx) => {
        total = Number(firstValue(tx.executeSql(SQL_TOTAL_BYTES), 'total'));
    });
    return Number.isFinite(total) ? total : 0;
}

/** At setup; a wrong count is corrected by the next prune that runs out of rows. */
function readTotalOrZero(db: SqlDatabase): number {
    try {
        return readTotal(db);
    } catch (error) {
        void error;
        return 0;
    }
}

function firstValue(sqlResult: SqlResult, column: string): unknown {
    return sqlResult.rows.length > 0 ? sqlResult.rows.item(0)[column] : undefined;
}

function isLowSurrogate(code: number): boolean {
    return code >= 0xdc00 && code <= 0xdfff;
}
