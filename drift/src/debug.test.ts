import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DISCARDING_LOG_SINK, debug, formatLogEntry, isLogEnabled, startLog } from './debug';
import type { LogEntry, LogSink } from './debug';

const T0 = Date.UTC(2026, 11, 15, 10, 11, 12, 345);

function recordingSink(): { sink: LogSink; entries: LogEntry[] } {
    const entries: LogEntry[] = [];
    return { sink: { write: (entry: LogEntry): void => void entries.push(entry) }, entries };
}

function startEnabled(sink: LogSink, now: () => number = () => T0): void {
    startLog({ enabled: true, version: '1.2.3', sink, now });
}

describe('log channel', () => {
    beforeEach(() => {
        startLog({ enabled: false, version: '0', sink: DISCARDING_LOG_SINK });
    });

    it('discards entries without touching the sink or the clock when off', () => {
        let clockReads = 0;
        let writes = 0;
        startLog({
            enabled: false,
            version: '1.2.3',
            sink: { write: (): void => void (writes += 1) },
            now: () => (clockReads += 1),
        });
        debug('ignored', { a: 1 });
        expect(writes).toBe(0);
        expect(clockReads).toBe(0);
        expect(isLogEnabled()).toBe(false);
    });

    it('writes a start entry naming the version as sequence 1', () => {
        const { sink, entries } = recordingSink();
        startEnabled(sink);
        expect(entries).toEqual([{ sequence: 1, time: T0, message: 'Drift 1.2.3 started' }]);
        expect(isLogEnabled()).toBe(true);
    });

    it('stamps entries with Date.now() when no clock is given', () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(T0 + 7);
        try {
            const { sink, entries } = recordingSink();
            startLog({ enabled: true, version: '1.2.3', sink });
            expect(entries[0]?.time).toBe(T0 + 7);
        } finally {
            clock.mockRestore();
        }
    });

    it('keeps order within one millisecond with increasing sequence numbers', () => {
        const { sink, entries } = recordingSink();
        startEnabled(sink);
        debug('first');
        debug('second');
        expect(entries.map((entry) => [entry.sequence, entry.time, entry.message])).toEqual([
            [1, T0, 'Drift 1.2.3 started'],
            [2, T0, 'first'],
            [3, T0, 'second'],
        ]);
    });

    it('stamps each entry with the wall clock at the time of the call', () => {
        const { sink, entries } = recordingSink();
        let time = T0;
        startEnabled(sink, () => time);
        time = T0 + 7;
        debug('later');
        expect(entries[1]?.time).toBe(T0 + 7);
    });

    it('formats messages like the former debug channel', () => {
        const { sink, entries } = recordingSink();
        startEnabled(sink);
        debug('value:', 42, { a: 1 });
        expect(entries[1]?.message).toBe('value: 42 {"a":1}');
    });

    it('swallows a throwing sink and keeps writing later entries', () => {
        const entries: LogEntry[] = [];
        let fail = true;
        const sink: LogSink = {
            write: (entry: LogEntry): void => {
                if (fail) {
                    throw new Error('store unavailable');
                }
                entries.push(entry);
            },
        };
        expect(() => startEnabled(sink)).not.toThrow();
        expect(() => debug('lost')).not.toThrow();
        fail = false;
        debug('kept');
        expect(entries.map((entry) => [entry.sequence, entry.message])).toEqual([[3, 'kept']]);
    });

    it('swallows a message that cannot be formatted', () => {
        const { sink, entries } = recordingSink();
        startEnabled(sink);
        const cyclic: { self?: unknown } = {};
        cyclic.self = cyclic;
        expect(() => debug(cyclic)).not.toThrow();
        debug('after');
        expect(entries.map((entry) => [entry.sequence, entry.message])).toEqual([
            [1, 'Drift 1.2.3 started'],
            [2, 'after'],
        ]);
    });

    it('restarts the sequence at every start', () => {
        const { sink, entries } = recordingSink();
        startEnabled(sink);
        debug('a');
        startEnabled(sink);
        expect(entries.map((entry) => entry.sequence)).toEqual([1, 2, 1]);
    });
});

describe('formatLogEntry', () => {
    it('renders ISO-8601 UTC time with milliseconds, sequence and message', () => {
        expect(formatLogEntry({ sequence: 42, time: T0, message: 'drag started' })).toBe(
            '2026-12-15T10:11:12.345Z #42 drag started',
        );
    });
});
