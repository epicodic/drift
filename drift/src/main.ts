// Drift entry point. `init` is the single exported boot function the QML host calls
// (docs §6.2), receiving the QML root as the parent for runtime QML objects, and the
// resolved URL of `ui/main.qml`'s own directory (used to locate shipped sibling files
// like contents/bin/setup-shortcuts.sh). All orchestration now lives in runtime/ —
// this file only boots the Controller and starts the log channel.

import { loadSettings } from './config/settings';
import { DISCARDING_LOG_SINK, startLog } from './debug';
import { createLogSink } from './kwin/log-sink';
import { Controller } from './runtime/controller';
import { DRIFT_VERSION } from './version';

export function init(root: QmlObject, scriptUiDirUrl: unknown): void {
    const settings = loadSettings();
    startLog({
        enabled: settings.loggingEnabled,
        version: DRIFT_VERSION,
        sink: settings.loggingEnabled ? createLogSink(root) : DISCARDING_LOG_SINK,
    });
    // Qt.resolvedUrl() returns a QUrl value, not a plain string (confirmed live) — coerce
    // once here so downstream code can treat it as an ordinary string.
    new Controller(root, settings, String(scriptUiDirUrl)).start();
}
