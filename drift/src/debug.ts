/**
 * Drift's single diagnostic log channel. Any module produces entries through `debug()`; a sink injected
 * at Drift start (`kwin/log-sink.ts`) stores them. Pure: no KWin access, no knowledge of the store.
 * While logging is off, entries are discarded before any formatting, clock read or sink call.
 */

/** One diagnostic log entry. */
export interface LogEntry {
    /** Position within the current Drift start, from 1; the start entry is 1. */
    readonly sequence: number;
    /** Wall-clock time in milliseconds since the Unix epoch. */
    readonly time: number;
    readonly message: string;
}

/** Stores entries. `write` is synchronous: the entry is stored when it returns. */
export interface LogSink {
    write(entry: LogEntry): void;
}

export interface LogOptions {
    readonly enabled: boolean;
    /** Drift's version, named in the start entry. */
    readonly version: string;
    readonly sink: LogSink;
    /** Wall clock in ms since the Unix epoch; defaults to `Date.now()`. */
    readonly now?: () => number;
}

/** Sink that drops every entry. */
export const DISCARDING_LOG_SINK: LogSink = {
    write(entry: LogEntry): void {
        void entry;
    },
};

function systemNow(): number {
    return Date.now();
}

let enabled = false;
let sink: LogSink = DISCARDING_LOG_SINK;
let now: () => number = systemNow;
let sequence = 0;

/** Configures the channel for this Drift start and, when enabled, writes the start entry. */
export function startLog(options: LogOptions): void {
    enabled = options.enabled;
    sink = options.sink;
    now = options.now === undefined ? systemNow : options.now;
    sequence = 0;
    debug(`Drift ${options.version} started`);
}

/** Whether entries are recorded; lets callers skip building expensive messages. */
export function isLogEnabled(): boolean {
    return enabled;
}

/** Produces one log entry. Never throws; failures are silent. */
export function debug(...args: unknown[]): void {
    if (!enabled) {
        return;
    }
    try {
        const message = formatArgs(args);
        sequence += 1;
        sink.write({ sequence, time: now(), message });
    } catch (error) {
        void error;
    }
}

/** Canonical text form: `<ISO-8601 UTC with ms> #<sequence> <message>`. */
export function formatLogEntry(entry: LogEntry): string {
    return `${new Date(entry.time).toISOString()} #${entry.sequence} ${entry.message}`;
}

function formatArgs(args: unknown[]): string {
    return args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ');
}
