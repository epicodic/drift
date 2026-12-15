// Logging at the KWin boundary (story 001, A4; ADR-2). Adapters call these before every state-changing
// KWin call and before every handled KWin signal reaches Drift. When logging is off they return after one
// boolean check: no identity getter is read and no field closure runs.

import { debug, isLogEnabled } from '../debug';
import { callMessage, signalMessage } from '../debug/log-format';
import type { WindowIdentity } from '../debug/log-format';

type Fields = () => Record<string, unknown>;

function write(build: () => string): void {
    let message: string;
    try {
        message = build();
    } catch (error) {
        void error; // logging must never prevent the KWin call or the handler
        return;
    }
    debug(message);
}

/** Logs a state-changing call into KWin. `win` undefined: no window part; null: `win=none`. */
export function logCall(name: string, win: WindowIdentity | null | undefined, fields?: Fields): void {
    if (!isLogEnabled()) {
        return;
    }
    write(() => callMessage(name, win, fields === undefined ? undefined : fields()));
}

/** Logs a KWin signal Drift handles, before its handler runs. */
export function logSignal(name: string, win: WindowIdentity | null | undefined, fields?: Fields): void {
    if (!isLogEnabled()) {
        return;
    }
    write(() => signalMessage(name, win, fields === undefined ? undefined : fields()));
}
