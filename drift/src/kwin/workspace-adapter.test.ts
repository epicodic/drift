import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DISCARDING_LOG_SINK, startLog } from '../debug';
import type { LogEntry } from '../debug';
import { WorkspaceAdapter } from './workspace-adapter';

describe('WorkspaceAdapter boundary logging of writes', () => {
    let events: string[];

    beforeEach(() => {
        events = [];
        startLog({
            enabled: true,
            version: '0',
            sink: { write: (e: LogEntry) => void events.push(`log:${e.message}`) },
        });
        events = [];
    });

    afterEach(() => {
        startLog({ enabled: false, version: '0', sink: DISCARDING_LOG_SINK });
        vi.unstubAllGlobals();
    });

    it('logs clearActiveWindow with win=none before clearing', () => {
        vi.stubGlobal('Workspace', {
            set activeWindow(value: Window | null) {
                events.push(`write:activeWindow=${String(value)}`);
            },
        });
        new WorkspaceAdapter().clearActiveWindow();
        expect(events).toEqual(['log:call clearActiveWindow win=none', 'write:activeWindow=null']);
    });
});
