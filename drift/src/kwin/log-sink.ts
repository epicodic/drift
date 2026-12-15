import { DISCARDING_LOG_SINK } from '../debug';
import type { LogSink } from '../debug';
import { createLocalStorageOpener } from './local-storage';
import { LOG_DATABASE_NAME, createStoreSink } from './log-store-sink';

/**
 * Creates the sink that stores diagnostic log entries in LocalStorage (`log-store-sink.ts`). Called only when
 * logging is enabled. Never throws: if the helper cannot be built, entries are discarded (REQ-12).
 */
export function createLogSink(root: QmlObject): LogSink {
    try {
        const open = createLocalStorageOpener(root);
        return createStoreSink(() => open(LOG_DATABASE_NAME, '1', 'Drift diagnostic log'));
    } catch (error) {
        void error;
        return DISCARDING_LOG_SINK;
    }
}
