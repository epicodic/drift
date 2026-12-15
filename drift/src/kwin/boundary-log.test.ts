import { beforeEach, describe, expect, it } from 'vitest';
import { DISCARDING_LOG_SINK, startLog } from '../debug';
import type { LogEntry, LogSink } from '../debug';
import { logCall, logSignal } from './boundary-log';

function recordingSink(): { sink: LogSink; entries: LogEntry[] } {
    const entries: LogEntry[] = [];
    return { sink: { write: (entry: LogEntry): void => void entries.push(entry) }, entries };
}

function messages(entries: LogEntry[]): string[] {
    return entries.slice(1).map((entry) => entry.message); // drop the start entry
}

describe('boundary log helpers', () => {
    beforeEach(() => {
        startLog({ enabled: false, version: '0', sink: DISCARDING_LOG_SINK });
    });

    it('writes a call entry with identity and fields when on', () => {
        const { sink, entries } = recordingSink();
        startLog({ enabled: true, version: '0', sink });
        logCall('setKeepAbove', { id: 'w1', resourceClass: 'c', caption: 't' }, () => ({ keepAbove: true }));
        expect(messages(entries)).toEqual(['call setKeepAbove win=w1 class=c title="t" keepAbove=true']);
    });

    it('writes a signal entry', () => {
        const { sink, entries } = recordingSink();
        startLog({ enabled: true, version: '0', sink });
        logSignal('desktopsChanged', undefined, () => ({ desktops: ['d1'] }));
        expect(messages(entries)).toEqual(['signal desktopsChanged desktops=[d1]']);
    });

    it('reads neither identity nor fields when off', () => {
        let reads = 0;
        const win = {
            get id(): string {
                reads += 1;
                return 'w1';
            },
            resourceClass: 'c',
            caption: 't',
        };
        logCall('setKeepAbove', win, () => {
            reads += 1;
            return {};
        });
        logSignal('minimizedChanged', win);
        expect(reads).toBe(0);
    });

    it('swallows a failure while building the message', () => {
        const { sink, entries } = recordingSink();
        startLog({ enabled: true, version: '0', sink });
        expect(() =>
            logSignal('frameGeometryChanged', null, () => {
                throw new Error('boom');
            }),
        ).not.toThrow();
        expect(messages(entries)).toEqual([]);
    });
});
