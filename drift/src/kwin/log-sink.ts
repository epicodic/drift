import { DISCARDING_LOG_SINK } from '../debug';
import type { LogSink } from '../debug';
import { LOG_DATABASE_NAME, createStoreSink } from './log-store-sink';
import type { SqlDatabase } from './log-store-sink';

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

/**
 * Creates the sink that stores diagnostic log entries in LocalStorage (`log-store-sink.ts`). Called only when
 * logging is enabled. Never throws: if the helper cannot be built, entries are discarded (REQ-12).
 */
export function createLogSink(root: QmlObject): LogSink {
    try {
        const helper = Qt.createQmlObject(LOCAL_STORAGE_QML, root) as QmlLocalStorageHelper;
        return createStoreSink(() => helper.open(LOG_DATABASE_NAME, '1', 'Drift diagnostic log', 0));
    } catch (error) {
        void error;
        return DISCARDING_LOG_SINK;
    }
}
