// Builds the animation clock from a QML `Timer` element (docs §6.2). Under
// declarativescript there is no JS timer primitive, so the timer is created via
// `Qt.createQmlObject` parented to the QML root. The returned object satisfies the
// animator's `Timer` contract structurally, so `viewport/` stays KWin-free.

// Matches the proven KWin declarativescript form (versioned QtQuick import).
const TIMER_QML = 'import QtQuick 6.0\nTimer {}';

/** The animation clock handed to runtime code; `destroy` releases the QML object when Drift stops. */
export interface QmlTimerHandle {
    start(intervalMs: number, onTick: () => void): void;
    stop(): void;
    /** Stops the timer, disconnects it and destroys its QML object; later calls do nothing. */
    destroy(): void;
}

export function createQmlTimer(parent: QmlObject): QmlTimerHandle {
    const timer = Qt.createQmlObject(TIMER_QML, parent) as QmlTimer;
    let handler: (() => void) | null = null;
    let destroyed = false;
    const onTriggered = (): void => {
        if (handler !== null) {
            handler();
        }
    };
    timer.repeat = true;
    timer.triggered.connect(onTriggered);
    return {
        start(intervalMs: number, onTick: () => void): void {
            if (destroyed) {
                return;
            }
            handler = onTick;
            timer.interval = intervalMs;
            timer.restart();
        },
        stop(): void {
            handler = null;
            if (!destroyed) {
                timer.stop();
            }
        },
        destroy(): void {
            if (destroyed) {
                return;
            }
            destroyed = true;
            handler = null;
            timer.stop();
            timer.triggered.disconnect(onTriggered);
            timer.destroy();
        },
    };
}
