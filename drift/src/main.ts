// Drift entry point. `init` and `shutdown` are the two exported functions the QML host
// calls (docs §6.2). `init` receives the QML root as the parent for runtime QML objects,
// and the resolved URL of `ui/main.qml`'s own directory (used to locate shipped sibling
// files like contents/bin/setup-shortcuts.sh). All orchestration now lives in runtime/ —
// this file only boots and stops the Controller and starts the log channel.

import { loadSettings } from './config/settings';
import { DISCARDING_LOG_SINK, startLog } from './debug';
import { createLogSink } from './kwin/log-sink';
import { Controller } from './runtime/controller';
import { DRIFT_VERSION } from './version';

// The running Controller of this script instance. Each load of the script gets its own module
// instance, so this never refers to a Controller of an earlier load.
let running: Controller | null = null;

export function init(root: QmlObject, scriptUiDirUrl: unknown): void {
    const settings = loadSettings();
    startLog({
        enabled: settings.loggingEnabled,
        version: DRIFT_VERSION,
        sink: settings.loggingEnabled ? createLogSink(root) : DISCARDING_LOG_SINK,
    });
    // Qt.resolvedUrl() returns a QUrl value, not a plain string (confirmed live) — coerce
    // once here so downstream code can treat it as an ordinary string.
    const controller = new Controller(root, settings, String(scriptUiDirUrl));
    running = controller;
    controller.start();
}

/** Stops the running Controller; called by the QML host when KWin unloads or disables the script. */
export function shutdown(): void {
    const controller = running;
    running = null;
    if (controller !== null) {
        controller.stop();
    }
}
