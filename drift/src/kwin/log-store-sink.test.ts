import { describe, expect, it } from 'vitest';
import { DISCARDING_LOG_SINK, formatLogEntry } from '../debug';
import type { LogEntry } from '../debug';
import {
    BUSY_TIMEOUT_MS,
    PRAGMA_SET_BUSY_TIMEOUT,
    PRAGMA_SET_SYNC_NORMAL,
    PRAGMA_SET_WAL,
    SQL_BEGIN,
    SQL_COMMIT,
} from './local-storage';
import type { SqlDatabase, SqlResult, SqlRow, SqlTransaction } from './local-storage';
import {
    PRAGMA_GET_BUSY_TIMEOUT,
    PRAGMA_GET_JOURNAL_MODE,
    PRAGMA_GET_SYNCHRONOUS,
    PRUNE_PAGE_ROWS,
    SQL_CREATE_TABLE,
    SQL_DELETE_THROUGH,
    SQL_INSERT,
    SQL_OLDEST_PAGE,
    SQL_TOTAL_BYTES,
    createStoreSink,
    utf8ByteLength,
} from './log-store-sink';
import type { StoreSetup, StoreSinkOptions } from './log-store-sink';

const T0 = Date.UTC(2026, 11, 15, 10, 11, 12, 345);

interface FakeRow {
    readonly seq: number;
    readonly bytes: number;
    readonly line: string;
}

function result(rows: SqlRow[]): SqlResult {
    return { rows: { length: rows.length, item: (index: number): SqlRow => rows[index] as SqlRow } };
}

/** A result whose statement stays in progress until `rows.length` is read, which makes Qt fetch every row. */
function unfinishedResult(rows: SqlRow[], finish: () => void): SqlResult {
    return {
        rows: {
            get length(): number {
                finish();
                return rows.length;
            },
            item: (index: number): SqlRow => rows[index] as SqlRow,
        },
    };
}

/**
 * In-memory stand-in for Qt's LocalStorage database: rows with AUTOINCREMENT `seq`, the pragmas the sink sets,
 * Qt's transaction semantics (roll back and rethrow on a throw) and per-statement failure injection.
 * Like SQLite, `PRAGMA journal_mode=WAL` stays in progress until its result is read; meanwhile an explicit
 * `COMMIT` throws and Qt's own commit at the end of a transaction fails silently, rolling the transaction back.
 */
class FakeDatabase implements SqlDatabase {
    rows: FakeRow[] = [];
    lastSeq = 0;
    tableExists = false;
    journalMode = 'delete';
    synchronous = 2;
    busyTimeout = 5000;
    /** When true, the pragma setters run without changing anything (a Qt that ignores the workaround). */
    ignoresSettings = false;
    /** One-shot override for the next `SUM(bytes)` read, to simulate a wrong running total. */
    totalOverride: number | undefined = undefined;
    transactions = 0;
    /** A write statement whose result was not read yet; blocks every commit. */
    statementInProgress = false;
    /** After this statement runs, a statement stays in progress for good (an unknown cause in Qt or SQLite). */
    leavesStatementInProgress: string | undefined = undefined;
    readonly statements: string[] = [];
    readonly failing = new Set<string>();

    transaction(callback: (tx: SqlTransaction) => void): void {
        this.transactions += 1;
        const saved = { rows: [...this.rows], lastSeq: this.lastSeq, tableExists: this.tableExists };
        try {
            callback({ executeSql: (sql: string, args?: readonly unknown[]) => this.execute(sql, args ?? []) });
        } catch (error) {
            this.restore(saved);
            throw error;
        }
        if (this.statementInProgress) {
            this.restore(saved);
        }
    }

    private restore(saved: { rows: FakeRow[]; lastSeq: number; tableExists: boolean }): void {
        this.rows = saved.rows;
        this.lastSeq = saved.lastSeq;
        this.tableExists = saved.tableExists;
    }

    /** Rows left by earlier sessions. */
    preload(count: number, bytes: number): void {
        this.tableExists = true;
        for (let i = 0; i < count; i += 1) {
            this.lastSeq += 1;
            this.rows.push({ seq: this.lastSeq, bytes, line: `old ${this.lastSeq}` });
        }
    }

    count(sql: string): number {
        return this.statements.filter((statement) => statement === sql).length;
    }

    totalBytes(): number {
        return this.rows.reduce((sum, row) => sum + row.bytes, 0);
    }

    private execute(sql: string, args: readonly unknown[]): SqlResult {
        this.statements.push(sql);
        if (this.failing.has(sql)) {
            throw new Error(`fake failure: ${sql}`);
        }
        if (sql === this.leavesStatementInProgress) {
            this.statementInProgress = true;
        }
        switch (sql) {
            case SQL_COMMIT:
                if (this.statementInProgress) {
                    throw new Error('cannot commit transaction - SQL statements in progress');
                }
                return result([]);
            case SQL_BEGIN:
                return result([]);
            case SQL_CREATE_TABLE:
                this.tableExists = true;
                return result([]);
            case PRAGMA_SET_BUSY_TIMEOUT:
                if (!this.ignoresSettings) {
                    this.busyTimeout = BUSY_TIMEOUT_MS;
                }
                return result([{ timeout: this.busyTimeout }]);
            case PRAGMA_SET_WAL:
                if (!this.ignoresSettings) {
                    this.journalMode = 'wal';
                }
                this.statementInProgress = true;
                return unfinishedResult([{ journal_mode: this.journalMode }], () => {
                    this.statementInProgress = sql === this.leavesStatementInProgress;
                });
            case PRAGMA_SET_SYNC_NORMAL:
                if (!this.ignoresSettings) {
                    this.synchronous = 1;
                }
                return result([]);
            case PRAGMA_GET_JOURNAL_MODE:
                return result([{ journal_mode: this.journalMode }]);
            case PRAGMA_GET_SYNCHRONOUS:
                return result([{ synchronous: this.synchronous }]);
            case PRAGMA_GET_BUSY_TIMEOUT:
                return result([{ timeout: this.busyTimeout }]);
            case SQL_INSERT: {
                if (!this.tableExists) {
                    throw new Error('no such table: log');
                }
                this.lastSeq += 1;
                this.rows.push({ seq: this.lastSeq, bytes: args[0] as number, line: args[1] as string });
                return result([]);
            }
            case SQL_TOTAL_BYTES: {
                const total = this.totalOverride ?? this.totalBytes();
                this.totalOverride = undefined;
                return result([{ total }]);
            }
            case SQL_OLDEST_PAGE: {
                const after = args[0] as number;
                const limit = args[1] as number;
                return result(
                    this.rows
                        .filter((row) => row.seq > after)
                        .slice(0, limit)
                        .map((row) => ({ seq: row.seq, bytes: row.bytes })),
                );
            }
            case SQL_DELETE_THROUGH: {
                const cutoff = args[0] as number;
                this.rows = this.rows.filter((row) => row.seq > cutoff);
                return result([]);
            }
            default:
                throw new Error(`unexpected SQL: ${sql}`);
        }
    }
}

function entry(sequence: number, message = 'm'): LogEntry {
    return { sequence, time: T0, message };
}

function lineBytes(logEntry: LogEntry): number {
    return utf8ByteLength(formatLogEntry(logEntry));
}

function start(
    fake: FakeDatabase,
    options: StoreSinkOptions = {},
): { sink: ReturnType<typeof createStoreSink>; setup: StoreSetup | undefined } {
    let setup: StoreSetup | undefined;
    const sink = createStoreSink(() => fake, { ...options, onSetup: (s) => (setup = s) });
    return { sink, setup };
}

function writeAll(sink: ReturnType<typeof createStoreSink>, sequences: number[]): void {
    for (const sequence of sequences) {
        sink.write(entry(sequence));
    }
}

describe('utf8ByteLength', () => {
    it('counts ASCII as one byte per character', () => {
        expect(utf8ByteLength('abc')).toBe(3);
    });

    it('counts two- and three-byte characters', () => {
        expect(utf8ByteLength('é')).toBe(2);
        expect(utf8ByteLength('€')).toBe(3);
    });

    it('counts a surrogate pair as four bytes', () => {
        expect(utf8ByteLength('😀')).toBe(4);
    });

    it('counts a lone surrogate as three bytes, like its U+FFFD replacement', () => {
        expect(utf8ByteLength('\ud800')).toBe(3);
        expect(utf8ByteLength('\udc00x')).toBe(4);
        expect(utf8ByteLength('x\ud800')).toBe(4);
    });
});

describe('createStoreSink setup', () => {
    it('bounds lock waits first, creates the table, applies WAL and NORMAL, reads them back, then checks commits', () => {
        const fake = new FakeDatabase();
        const { setup } = start(fake);
        expect(fake.statements).toEqual([
            SQL_COMMIT,
            PRAGMA_SET_BUSY_TIMEOUT,
            SQL_BEGIN,
            SQL_CREATE_TABLE,
            SQL_COMMIT,
            PRAGMA_SET_WAL,
            SQL_BEGIN,
            SQL_COMMIT,
            PRAGMA_SET_SYNC_NORMAL,
            SQL_BEGIN,
            PRAGMA_GET_JOURNAL_MODE,
            PRAGMA_GET_SYNCHRONOUS,
            PRAGMA_GET_BUSY_TIMEOUT,
            SQL_COMMIT,
            SQL_BEGIN,
            SQL_TOTAL_BYTES,
        ]);
        expect(setup).toEqual({ settingsApplied: true, busyTimeoutApplied: true });
    });

    it('finishes each setting statement, so entries commit', () => {
        const fake = new FakeDatabase();
        const { sink } = start(fake);
        sink.write(entry(1));
        expect(fake.statementInProgress).toBe(false);
        expect(fake.rows).toHaveLength(1);
    });

    it('switches off when a setup statement stays in progress, since no entry would commit', () => {
        const fake = new FakeDatabase();
        fake.leavesStatementInProgress = PRAGMA_SET_SYNC_NORMAL;
        expect(start(fake).sink).toBe(DISCARDING_LOG_SINK);
    });

    it('uses a short busy timeout and a never-reused seq', () => {
        expect(BUSY_TIMEOUT_MS).toBeLessThanOrEqual(100);
        expect(PRAGMA_SET_BUSY_TIMEOUT).toBe(`PRAGMA busy_timeout=${BUSY_TIMEOUT_MS}`);
        expect(SQL_CREATE_TABLE).toContain('seq INTEGER PRIMARY KEY AUTOINCREMENT');
    });

    it('switches off for the session when neither WAL nor the busy timeout took effect (DEC-10)', () => {
        const fake = new FakeDatabase();
        fake.ignoresSettings = true;
        const { sink, setup } = start(fake);
        expect(setup).toEqual({ settingsApplied: false, busyTimeoutApplied: false });
        const statements = fake.statements.length;
        expect(() => writeAll(sink, [1, 2])).not.toThrow();
        expect(fake.rows).toHaveLength(0);
        expect(fake.statements).toHaveLength(statements);
    });

    it('keeps storing when WAL took effect but the busy timeout did not (DEC-10)', () => {
        const fake = new FakeDatabase();
        fake.failing.add(PRAGMA_SET_BUSY_TIMEOUT);
        const { sink, setup } = start(fake);
        expect(setup).toEqual({ settingsApplied: true, busyTimeoutApplied: false });
        sink.write(entry(1));
        expect(fake.rows).toHaveLength(1);
    });

    it('keeps storing when WAL took effect but neither NORMAL nor the busy timeout did (DEC-10)', () => {
        const fake = new FakeDatabase();
        fake.failing.add(PRAGMA_SET_BUSY_TIMEOUT);
        fake.failing.add(PRAGMA_SET_SYNC_NORMAL);
        const { sink, setup } = start(fake);
        expect(setup).toEqual({ settingsApplied: false, busyTimeoutApplied: false });
        sink.write(entry(1));
        expect(fake.rows).toHaveLength(1);
    });

    it('keeps storing when the busy timeout took effect but WAL did not (DEC-10)', () => {
        const fake = new FakeDatabase();
        fake.failing.add(PRAGMA_SET_WAL);
        const { sink, setup } = start(fake);
        expect(setup).toEqual({ settingsApplied: false, busyTimeoutApplied: true });
        expect(fake.journalMode).toBe('delete');
        sink.write(entry(1));
        expect(fake.rows).toHaveLength(1);
    });

    it('switches off when the read-back throws, since neither setting is known to apply (DEC-10)', () => {
        const fake = new FakeDatabase();
        fake.failing.add(PRAGMA_GET_JOURNAL_MODE);
        const { sink, setup } = start(fake);
        expect(setup).toEqual({ settingsApplied: false, busyTimeoutApplied: false });
        expect(() => sink.write(entry(1))).not.toThrow();
        expect(fake.rows).toHaveLength(0);
    });

    it('returns the discarding sink when the database cannot be opened', () => {
        const sink = createStoreSink(() => {
            throw new Error('cannot open');
        });
        expect(sink).toBe(DISCARDING_LOG_SINK);
    });

    it('returns the discarding sink when the table cannot be created', () => {
        const fake = new FakeDatabase();
        fake.failing.add(SQL_CREATE_TABLE);
        expect(start(fake).sink).toBe(DISCARDING_LOG_SINK);
    });

    it('does not throw when the setup observer throws', () => {
        const fake = new FakeDatabase();
        expect(() =>
            createStoreSink(() => fake, {
                onSetup: () => {
                    throw new Error('observer');
                },
            }),
        ).not.toThrow();
    });
});

describe('createStoreSink write', () => {
    it('stores one formatted row per entry before returning', () => {
        const fake = new FakeDatabase();
        const { sink } = start(fake);
        const logged = entry(1, 'hello');
        sink.write(logged);
        expect(fake.rows).toEqual([{ seq: 1, bytes: lineBytes(logged), line: formatLogEntry(logged) }]);
        expect(lineBytes(entry(1))).toBe(29);
    });

    it('records the UTF-8 byte length of the line', () => {
        const fake = new FakeDatabase();
        const { sink } = start(fake);
        const logged = entry(1, 'é😀');
        sink.write(logged);
        expect(fake.rows[0]?.bytes).toBe(formatLogEntry(logged).length + 3);
    });

    it('keeps insertion order across sessions on one database', () => {
        const fake = new FakeDatabase();
        writeAll(start(fake).sink, [1, 2]);
        writeAll(start(fake).sink, [1]);
        expect(fake.rows.map((row) => row.seq)).toEqual([1, 2, 3]);
        expect(fake.rows.map((row) => row.line)).toEqual([
            formatLogEntry(entry(1)),
            formatLogEntry(entry(2)),
            formatLogEntry(entry(1)),
        ]);
    });

    it('swallows an insert failure', () => {
        const fake = new FakeDatabase();
        const { sink } = start(fake);
        fake.failing.add(SQL_INSERT);
        expect(() => sink.write(entry(1))).not.toThrow();
        expect(fake.rows).toHaveLength(0);
    });

    it('swallows an entry that cannot be formatted', () => {
        const fake = new FakeDatabase();
        const { sink } = start(fake);
        expect(() => sink.write({ sequence: 1, time: Number.NaN, message: 'm' })).not.toThrow();
        expect(fake.rows).toHaveLength(0);
    });

    it('stops touching the database after three consecutive failures', () => {
        const fake = new FakeDatabase();
        const { sink } = start(fake);
        fake.failing.add(SQL_INSERT);
        writeAll(sink, [1, 2, 3]);
        const transactions = fake.transactions;
        fake.failing.delete(SQL_INSERT);
        writeAll(sink, [4, 5]);
        expect(fake.transactions).toBe(transactions);
        expect(fake.rows).toHaveLength(0);
    });

    it('resets the failure count after a successful insert', () => {
        const fake = new FakeDatabase();
        const { sink } = start(fake);
        fake.failing.add(SQL_INSERT);
        writeAll(sink, [1, 2]);
        fake.failing.delete(SQL_INSERT);
        writeAll(sink, [3]);
        fake.failing.add(SQL_INSERT);
        writeAll(sink, [4, 5]);
        fake.failing.delete(SQL_INSERT);
        writeAll(sink, [6]);
        expect(fake.rows.map((row) => row.line)).toEqual([formatLogEntry(entry(3)), formatLogEntry(entry(6))]);
    });
});

describe('createStoreSink size bound', () => {
    const rowBytes = lineBytes(entry(1));

    it('deletes the fewest oldest rows that bring the total back under the limit', () => {
        const fake = new FakeDatabase();
        const { sink } = start(fake, { limitBytes: 3 * rowBytes });
        writeAll(sink, [1, 2, 3, 4, 5]);
        expect(fake.rows.map((row) => row.seq)).toEqual([3, 4, 5]);
        expect(fake.totalBytes()).toBeLessThanOrEqual(3 * rowBytes);
    });

    it('keeps every row while the total equals the limit', () => {
        const fake = new FakeDatabase();
        const { sink } = start(fake, { limitBytes: 3 * rowBytes });
        writeAll(sink, [1, 2, 3]);
        expect(fake.rows).toHaveLength(3);
        expect(fake.count(SQL_DELETE_THROUGH)).toBe(0);
    });

    it('cuts exactly when the limit falls inside a row', () => {
        const fake = new FakeDatabase();
        const { sink } = start(fake, { limitBytes: 3 * rowBytes - 1 });
        writeAll(sink, [1, 2, 3]);
        expect(fake.rows.map((row) => row.seq)).toEqual([2, 3]);
    });

    it('starts from the bytes already stored', () => {
        const fake = new FakeDatabase();
        fake.preload(5, 10);
        const { sink } = start(fake, { limitBytes: 60 });
        sink.write(entry(1));
        // 50 + 29 = 79 bytes; deleting the two oldest 10-byte rows frees the 19 bytes over the limit.
        expect(fake.rows.map((row) => row.seq)).toEqual([3, 4, 5, 6]);
    });

    it('prunes an over-limit database at setup, paging by seq', () => {
        const fake = new FakeDatabase();
        fake.preload(600, 10);
        start(fake, { limitBytes: 1000 });
        expect(fake.rows).toHaveLength(100);
        expect(fake.rows[0]?.seq).toBe(501);
        expect(fake.count(SQL_OLDEST_PAGE)).toBe(2);
        expect(PRUNE_PAGE_ROWS).toBe(256);
    });

    it('keeps the inserted row and does not throw when pruning fails', () => {
        const fake = new FakeDatabase();
        const { sink } = start(fake, { limitBytes: 2 * rowBytes });
        fake.failing.add(SQL_DELETE_THROUGH);
        expect(() => writeAll(sink, [1, 2, 3])).not.toThrow();
        expect(fake.rows.map((row) => row.seq)).toEqual([1, 2, 3]);
    });

    it('keeps storing when only pruning fails', () => {
        const fake = new FakeDatabase();
        const { sink } = start(fake, { limitBytes: 2 * rowBytes });
        fake.failing.add(SQL_DELETE_THROUGH);
        writeAll(sink, [1, 2, 3, 4, 5, 6, 7]);
        expect(fake.rows).toHaveLength(7);
        fake.failing.delete(SQL_DELETE_THROUGH);
        writeAll(sink, [8]);
        expect(fake.rows.map((row) => row.seq)).toEqual([7, 8]);
    });

    it('re-reads the total instead of deleting when the rows run out', () => {
        const fake = new FakeDatabase();
        fake.preload(2, 10);
        fake.totalOverride = 1000;
        const { sink } = start(fake, { limitBytes: 100 });
        expect(fake.rows).toHaveLength(2);
        expect(fake.count(SQL_DELETE_THROUGH)).toBe(0);
        expect(fake.count(SQL_TOTAL_BYTES)).toBe(2);
        sink.write(entry(1));
        expect(fake.rows).toHaveLength(3);
        expect(fake.count(SQL_DELETE_THROUGH)).toBe(0);
    });
});
