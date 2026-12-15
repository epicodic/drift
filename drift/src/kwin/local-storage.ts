// Shared QML LocalStorage (SQLite) plumbing for the stores in `kwin/`: the opener, the SQL interfaces Qt exposes, and
// the setup pragmas with the helpers that apply them.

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

/**
 * The part of Qt's LocalStorage database the stores use: commits when the callback returns, rolls back and rethrows
 * when it throws.
 */
export interface SqlDatabase {
    transaction(callback: (tx: SqlTransaction) => void): void;
}

// `LocalStorage` is not a global in a declarativescript JS library; a QML helper object parented to the root
// exposes it (A1 Q1, route c). The root keeps the helper alive for the whole session.
const LOCAL_STORAGE_QML =
    'import QtQuick\nimport QtQuick.LocalStorage\nQtObject {\n' +
    '    function open(name, version, description, size) {\n' +
    '        return LocalStorage.openDatabaseSync(name, version, description, size);\n' +
    '    }\n}';

interface QmlLocalStorageHelper extends QmlObject {
    open(name: string, version: string, description: string, estimatedSize: number): SqlDatabase;
}

/** Opens a LocalStorage database by name; `version` and `description` are passed to Qt unchanged. */
export type LocalStorageOpener = (name: string, version: string, description: string) => SqlDatabase;

/**
 * Builds a QML LocalStorage helper parented to `root`, once per opener, and returns an opener that uses it.
 * Throws if the helper cannot be built; callers decide how to degrade.
 */
export function createLocalStorageOpener(root: QmlObject): LocalStorageOpener {
    const helper = Qt.createQmlObject(LOCAL_STORAGE_QML, root) as QmlLocalStorageHelper;
    return (name, version, description) => helper.open(name, version, description, 0);
}

export const BUSY_TIMEOUT_MS = 100;
export const MAX_CONSECUTIVE_FAILURES = 3;

export const SQL_COMMIT = 'COMMIT';
export const SQL_BEGIN = 'BEGIN';
export const PRAGMA_SET_BUSY_TIMEOUT = `PRAGMA busy_timeout=${BUSY_TIMEOUT_MS}`;
export const PRAGMA_SET_WAL = 'PRAGMA journal_mode=WAL';
export const PRAGMA_SET_SYNC_NORMAL = 'PRAGMA synchronous=NORMAL';

/** Runs a pragma that SQLite refuses inside a transaction, by ending and reopening Qt's transaction (A1 Q3). */
export function applySetting(db: SqlDatabase, pragma: string): void {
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
export function finishStatement(sqlResult: SqlResult): void {
    void sqlResult.rows.length;
}
