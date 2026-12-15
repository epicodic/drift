// Gated REQ-7 state snapshot logger (story 001, A5): collects the tiling state and the untiled KWin
// windows and logs them as one line. Does nothing, and reads no KWin state, while logging is off
// (REQ-12, ADR-2). Never throws: a failed collection is logged as a one-line failure instead.

import { formatSnapshot } from '../core/debug-format';
import { debug, isLogEnabled } from '../debug';
import { readOr } from '../debug/log-format';
import { buildUntiledSnapshot, tiledWindowIds } from '../debug/snapshot';
import type { SnapshotTrigger, StackSnapshot } from '../debug/snapshot';
import type { WorkspaceAdapter } from '../kwin/workspace-adapter';

export type SnapshotLogger = (trigger: SnapshotTrigger) => void;

export interface SnapshotSource {
    snapshotStacks(): StackSnapshot[];
}

export function logStateSnapshot(
    trigger: SnapshotTrigger,
    source: SnapshotSource,
    workspace: Pick<WorkspaceAdapter, 'windowList'>,
): void {
    if (!isLogEnabled()) {
        return;
    }
    try {
        const stacks = source.snapshotStacks();
        const untiled = buildUntiledSnapshot(workspace.windowList(), tiledWindowIds(stacks));
        debug(formatSnapshot({ trigger, stacks, untiled }));
    } catch (error) {
        debug(`snapshot trigger=${trigger} failed: ${readOr(() => String(error))}`);
    }
}
