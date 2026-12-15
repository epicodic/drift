// Pure formatting for diagnostic log entries (story 001, A4). No KWin globals, no channel state:
// importable by the KWin adapters and by runtime code alike.

import type { Rect } from '../core/coordinates';

/** What a log entry needs to identify a window (REQ-6). `WindowAdapter` satisfies it structurally. */
export interface WindowIdentity {
    readonly id: string;
    readonly resourceClass: string;
    readonly caption: string;
}

const UNREADABLE = '?';

// Reading a property of a deleted KWin window may throw; one unreadable field must not lose the entry.
export function readOr<T>(read: () => T): T | typeof UNREADABLE {
    try {
        return read();
    } catch (error) {
        void error;
        return UNREADABLE;
    }
}

function quotedCaption(win: WindowIdentity): string {
    return readOr(() => String(JSON.stringify(win.caption)));
}

/** `win=<id> class=<resourceClass> title=<JSON-quoted caption>`; `win=none` for no window. */
export function formatWindow(win: WindowIdentity | null): string {
    if (win === null) {
        return 'win=none';
    }
    const id = readOr(() => win.id);
    const resourceClass = readOr(() => win.resourceClass);
    return `win=${id} class=${resourceClass} title=${quotedCaption(win)}`;
}

/** Identity of a related window (e.g. a transient parent) as fields `<key>`, `<key>Class`, `<key>Title`. */
export function windowFields(key: string, win: WindowIdentity | null): Record<string, unknown> {
    if (win === null) {
        return { [key]: 'none' };
    }
    return {
        [key]: readOr(() => win.id),
        [`${key}Class`]: readOr(() => win.resourceClass),
        [`${key}Title`]: quotedCaption(win),
    };
}

export function formatRect(rect: Rect): string {
    return `${rect.x},${rect.y},${rect.width},${rect.height}`;
}

export function formatList(values: readonly unknown[]): string {
    return `[${values.map((value) => String(value)).join(',')}]`;
}

function isRect(value: unknown): value is Rect {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const candidate = value as Record<string, unknown>;
    return (
        typeof candidate.x === 'number' &&
        typeof candidate.y === 'number' &&
        typeof candidate.width === 'number' &&
        typeof candidate.height === 'number'
    );
}

function formatValue(value: unknown): string {
    if (typeof value === 'string') {
        return value;
    }
    if (Array.isArray(value)) {
        return formatList(value);
    }
    if (isRect(value)) {
        return formatRect(value);
    }
    return String(value);
}

/** `k1=v1 k2=v2` in insertion order. */
export function formatFields(fields: Readonly<Record<string, unknown>>): string {
    return Object.keys(fields)
        .map((key) => `${key}=${formatValue(fields[key])}`)
        .join(' ');
}

function entryMessage(
    kind: string,
    name: string,
    win: WindowIdentity | null | undefined,
    fields: Readonly<Record<string, unknown>> | undefined,
): string {
    const parts = [kind, name];
    if (win !== undefined) {
        parts.push(formatWindow(win));
    }
    if (fields !== undefined) {
        const formatted = formatFields(fields);
        if (formatted !== '') {
            parts.push(formatted);
        }
    }
    return parts.join(' ');
}

/** `call <name> [<window>] [<fields>]`. Pass `undefined` for no window part, `null` for `win=none`. */
export function callMessage(
    name: string,
    win: WindowIdentity | null | undefined,
    fields?: Readonly<Record<string, unknown>>,
): string {
    return entryMessage('call', name, win, fields);
}

/** `signal <name> [<window>] [<fields>]`. */
export function signalMessage(
    name: string,
    win: WindowIdentity | null | undefined,
    fields?: Readonly<Record<string, unknown>>,
): string {
    return entryMessage('signal', name, win, fields);
}
