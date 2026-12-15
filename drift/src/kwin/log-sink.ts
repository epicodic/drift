import { DISCARDING_LOG_SINK } from '../debug';
import type { LogSink } from '../debug';

/**
 * Creates the sink that stores diagnostic log entries. Called only when logging is enabled; must not throw.
 * Discards entries until the log store lands (story 001, A3).
 */
export function createLogSink(root: QmlObject): LogSink {
    void root;
    return DISCARDING_LOG_SINK;
}
