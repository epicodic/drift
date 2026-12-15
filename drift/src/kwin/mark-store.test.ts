import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DISCARDING_LOG_SINK, formatLogEntry, startLog } from '../debug';
import type { LogEntry } from '../debug';
import type { SqlDatabase, SqlResult, SqlRow, SqlTransaction } from './local-storage';
import { SQL_CREATE_MARKS, SQL_DELETE_MARK, SQL_INSERT_MARK, SQL_SELECT_MARKS, openMarkStore } from './mark-store';

interface StoredMark {
    window: string;
    mark: string;
}

interface Statement {
    sql: string;
    args: readonly unknown[];
}

function result(rows: SqlRow[]): SqlResult {
    return { rows: { length: rows.length, item: (index: number): SqlRow => rows[index] as SqlRow } };
}

/** A LocalStorage database holding the `marks` table; commits when the callback returns, rolls back on a throw. */
class FakeMarkDatabase implements SqlDatabase {
    rows: StoredMark[] = [];
    transactions = 0;
    readonly statements: Statement[] = [];
    readonly failing = new Set<string>();

    transaction(callback: (tx: SqlTransaction) => void): void {
        this.transactions += 1;
        const saved = this.rows.map((row) => ({ ...row }));
        try {
            callback({ executeSql: (sql: string, args?: readonly unknown[]) => this.execute(sql, args ?? []) });
        } catch (error) {
            this.rows = saved;
            throw error;
        }
    }

    writes(): Statement[] {
        return this.statements.filter(({ sql }) => sql === SQL_INSERT_MARK || sql === SQL_DELETE_MARK);
    }

    private execute(sql: string, args: readonly unknown[]): SqlResult {
        this.statements.push({ sql, args });
        if (this.failing.has(sql)) {
            throw new Error(`fake failure: ${sql}`);
        }
        const [window, mark] = args as [string, string];
        switch (sql) {
            case SQL_SELECT_MARKS:
                return result(this.rows.map((row) => ({ ...row })));
            case SQL_INSERT_MARK:
                if (!this.rows.some((row) => row.window === window && row.mark === mark)) {
                    this.rows.push({ window, mark });
                }
                return result([]);
            case SQL_DELETE_MARK:
                this.rows = this.rows.filter((row) => !(row.window === window && row.mark === mark));
                return result([]);
            default: // SQL_CREATE_MARKS, COMMIT, BEGIN and the pragmas
                return result([]);
        }
    }
}

let lines: string[] = [];

beforeEach(() => {
    lines = [];
    startLog({
        enabled: true,
        version: '0',
        sink: { write: (entry: LogEntry) => void lines.push(formatLogEntry(entry)) },
    });
});

afterEach(() => {
    startLog({ enabled: false, version: '0', sink: DISCARDING_LOG_SINK });
});

function opened(fake: FakeMarkDatabase): { marks: ReturnType<typeof openMarkStore>; setupTransactions: number } {
    const marks = openMarkStore(() => fake);
    return { marks, setupTransactions: fake.transactions };
}

describe('openMarkStore load', () => {
    it('creates the table and fills the set from stored rows, ignoring unknown marks', () => {
        const fake = new FakeMarkDatabase();
        fake.rows = [
            { window: '{a}', mark: 'skipTaskbar' },
            { window: '{b}', mark: 'undocked' },
            { window: '{c}', mark: 'pinned' },
        ];
        const { marks } = opened(fake);

        expect(fake.statements.map(({ sql }) => sql)).toContain(SQL_CREATE_MARKS);
        expect(marks.has('{a}', 'skipTaskbar')).toBe(true);
        expect(marks.windowsWith('undocked')).toEqual(new Set(['{b}']));
        expect(marks.has('{c}', 'skipTaskbar')).toBe(false);
        expect(lines.some((line) => line.includes('window marks: loaded 2'))).toBe(true);
    });

    it('keeps marks across a reopen of the same database', () => {
        const fake = new FakeMarkDatabase();
        opened(fake).marks.add('{a}', 'undocked');

        expect(opened(fake).marks.has('{a}', 'undocked')).toBe(true);
    });
});

describe('openMarkStore writes', () => {
    it('writes one statement in one transaction per effective change, nothing on a no-op', () => {
        const fake = new FakeMarkDatabase();
        const { marks, setupTransactions } = opened(fake);

        marks.add('{a}', 'skipTaskbar');
        marks.add('{a}', 'skipTaskbar');
        marks.remove('{b}', 'undocked');
        marks.forgetWindow('{z}');

        expect(fake.writes()).toEqual([{ sql: SQL_INSERT_MARK, args: ['{a}', 'skipTaskbar'] }]);
        expect(fake.transactions - setupTransactions).toBe(1);

        marks.remove('{a}', 'skipTaskbar');
        expect(fake.writes()[1]).toEqual({ sql: SQL_DELETE_MARK, args: ['{a}', 'skipTaskbar'] });
        expect(fake.rows).toEqual([]);
    });

    it('deletes each present mark of a forgotten window and of windows outside retainOnly', () => {
        const fake = new FakeMarkDatabase();
        fake.rows = [
            { window: '{a}', mark: 'skipTaskbar' },
            { window: '{a}', mark: 'undocked' },
            { window: '{b}', mark: 'undocked' },
            { window: '{c}', mark: 'skipTaskbar' },
        ];
        const { marks } = opened(fake);

        marks.forgetWindow('{a}');
        marks.retainOnly(new Set(['{b}']));

        expect(fake.writes()).toEqual([
            { sql: SQL_DELETE_MARK, args: ['{a}', 'skipTaskbar'] },
            { sql: SQL_DELETE_MARK, args: ['{a}', 'undocked'] },
            { sql: SQL_DELETE_MARK, args: ['{c}', 'skipTaskbar'] },
        ]);
        expect(fake.rows).toEqual([{ window: '{b}', mark: 'undocked' }]);
    });
});

describe('openMarkStore batch', () => {
    it('writes all changes of a batch, nested batches included, in one transaction', () => {
        const fake = new FakeMarkDatabase();
        fake.rows = [{ window: '{c}', mark: 'skipTaskbar' }];
        const { marks, setupTransactions } = opened(fake);

        marks.batch(() => {
            marks.add('{a}', 'skipTaskbar');
            marks.batch(() => marks.add('{b}', 'skipTaskbar'));
            marks.remove('{c}', 'skipTaskbar');
            expect(fake.transactions - setupTransactions).toBe(0);
        });

        expect(fake.transactions - setupTransactions).toBe(1);
        expect(fake.writes()).toEqual([
            { sql: SQL_INSERT_MARK, args: ['{a}', 'skipTaskbar'] },
            { sql: SQL_INSERT_MARK, args: ['{b}', 'skipTaskbar'] },
            { sql: SQL_DELETE_MARK, args: ['{c}', 'skipTaskbar'] },
        ]);
    });

    it('writes only net changes: a mark added and removed in one batch writes nothing', () => {
        const fake = new FakeMarkDatabase();
        const { marks, setupTransactions } = opened(fake);

        marks.batch(() => {
            marks.add('{a}', 'skipTaskbar');
            marks.remove('{a}', 'skipTaskbar');
        });

        expect(fake.writes()).toEqual([]);
        expect(fake.transactions - setupTransactions).toBe(0);
    });

    it('flushes the batch and rethrows when the batched operation throws', () => {
        const fake = new FakeMarkDatabase();
        const { marks } = opened(fake);

        expect(() =>
            marks.batch(() => {
                marks.add('{a}', 'undocked');
                throw new Error('operation failed');
            }),
        ).toThrow('operation failed');
        expect(fake.rows).toEqual([{ window: '{a}', mark: 'undocked' }]);
    });
});

describe('openMarkStore failures', () => {
    it('starts empty and memory-only when the database cannot be opened', () => {
        let opens = 0;
        const marks = openMarkStore(() => {
            opens += 1;
            throw new Error('no LocalStorage');
        });

        marks.add('{a}', 'skipTaskbar');
        marks.remove('{a}', 'skipTaskbar');
        marks.add('{b}', 'undocked');

        expect(marks.has('{b}', 'undocked')).toBe(true);
        expect(opens).toBe(1);
        expect(lines.filter((line) => line.includes('window marks:'))).toEqual([
            expect.stringContaining('window marks: store unavailable, starting empty'),
        ]);
    });

    it('starts empty, logs once and never writes when creating the table fails', () => {
        const fake = new FakeMarkDatabase();
        fake.rows = [{ window: '{a}', mark: 'skipTaskbar' }];
        fake.failing.add(SQL_CREATE_MARKS);
        const { marks, setupTransactions } = opened(fake);

        marks.add('{b}', 'undocked');
        marks.forgetWindow('{b}');
        marks.add('{c}', 'skipTaskbar');

        expect(marks.has('{a}', 'skipTaskbar')).toBe(false);
        expect(marks.has('{c}', 'skipTaskbar')).toBe(true);
        expect(fake.writes()).toEqual([]);
        expect(fake.transactions).toBe(setupTransactions);
        expect(lines.filter((line) => line.includes('window marks:'))).toEqual([
            expect.stringContaining('window marks: store unavailable, starting empty'),
        ]);
    });

    it('starts empty and never writes when the read fails', () => {
        const fake = new FakeMarkDatabase();
        fake.rows = [{ window: '{a}', mark: 'skipTaskbar' }];
        fake.failing.add(SQL_SELECT_MARKS);
        const { marks, setupTransactions } = opened(fake);

        marks.add('{b}', 'undocked');

        expect(marks.has('{a}', 'skipTaskbar')).toBe(false);
        expect(marks.has('{b}', 'undocked')).toBe(true);
        expect(fake.writes()).toEqual([]);
        expect(fake.transactions).toBe(setupTransactions);
    });

    it('keeps a failed change in memory, logs it and writes it with the next change', () => {
        const fake = new FakeMarkDatabase();
        const { marks } = opened(fake);
        fake.failing.add(SQL_INSERT_MARK);

        marks.add('{a}', 'undocked');
        expect(marks.has('{a}', 'undocked')).toBe(true);
        expect(fake.rows).toEqual([]);
        expect(lines.some((line) => line.includes('window marks: write failed'))).toBe(true);

        fake.failing.clear();
        marks.add('{b}', 'undocked');
        expect(fake.rows).toEqual([
            { window: '{a}', mark: 'undocked' },
            { window: '{b}', mark: 'undocked' },
        ]);
    });

    it('nets a retained failed add against a later remove of the same mark: nothing is written', () => {
        const fake = new FakeMarkDatabase();
        const { marks } = opened(fake);
        fake.failing.add(SQL_INSERT_MARK);
        marks.add('{a}', 'undocked');
        const writesAfterFailure = fake.writes().length;
        const transactionsAfterFailure = fake.transactions;

        fake.failing.clear();
        marks.remove('{a}', 'undocked');

        expect(fake.writes()).toHaveLength(writesAfterFailure);
        expect(fake.transactions).toBe(transactionsAfterFailure);
        expect(fake.rows).toEqual([]);
        expect(marks.has('{a}', 'undocked')).toBe(false);

        marks.add('{b}', 'undocked');
        expect(fake.writes().slice(writesAfterFailure)).toEqual([{ sql: SQL_INSERT_MARK, args: ['{b}', 'undocked'] }]);
        expect(fake.rows).toEqual([{ window: '{b}', mark: 'undocked' }]);
    });

    it('stops writing after three consecutive failed transactions', () => {
        const fake = new FakeMarkDatabase();
        const { marks } = opened(fake);
        fake.failing.add(SQL_INSERT_MARK);

        marks.add('{a}', 'skipTaskbar');
        marks.add('{b}', 'skipTaskbar');
        marks.add('{c}', 'skipTaskbar');
        expect(lines.some((line) => line.includes('window marks: store disabled for this session'))).toBe(true);

        fake.failing.clear();
        const before = fake.transactions;
        marks.add('{d}', 'skipTaskbar');
        expect(fake.transactions).toBe(before);
        expect(marks.has('{d}', 'skipTaskbar')).toBe(true);
    });

    it('resets the failure count after a successful write', () => {
        const fake = new FakeMarkDatabase();
        const { marks } = opened(fake);

        fake.failing.add(SQL_INSERT_MARK);
        marks.add('{a}', 'skipTaskbar');
        marks.add('{b}', 'skipTaskbar');
        fake.failing.clear();
        marks.add('{c}', 'skipTaskbar');
        fake.failing.add(SQL_INSERT_MARK);
        marks.add('{d}', 'skipTaskbar');
        marks.add('{e}', 'skipTaskbar');

        expect(lines.some((line) => line.includes('store disabled'))).toBe(false);
    });
});
