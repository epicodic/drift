// One-line text form of a REQ-7 state snapshot (story 001). Pure and KWin-free: takes the plain
// `StateSnapshot` model built in `debug/snapshot.ts`, so it is testable without a compositor.

import { formatFields, formatRect, formatWindow, windowFields } from '../debug/log-format';
import type { WindowIdentity } from '../debug/log-format';
import type { StateSnapshot } from '../debug/snapshot';
import type { Rect } from './coordinates';

const SEGMENT_SEPARATOR = ' | ';

function rectText(rect: Rect | null): string {
    return rect ? formatRect(rect) : '?';
}

function parentText(parent: WindowIdentity | null): string {
    return parent ? formatFields(windowFields('parent', parent)) : 'parent=none';
}

/**
 * One-line REQ-7 snapshot. Segments are joined by " | " and are positional: a row belongs to the
 * preceding stack, a col to the preceding row, a tile to the preceding col; untiled windows come last.
 * Titles are JSON-quoted by `formatWindow`, so " | " outside double quotes always separates segments.
 */
export function formatSnapshot(snapshot: StateSnapshot): string {
    const segments = [
        `snapshot trigger=${snapshot.trigger} stacks=${snapshot.stacks.length} untiled=${snapshot.untiled.length}`,
    ];
    for (const stack of snapshot.stacks) {
        segments.push(`stack activity=${stack.activity} desktop=${stack.desktop} activeRow=${stack.activeRow}`);
        for (const row of stack.rows) {
            segments.push(
                `row=${row.index} active=${row.active} offset=${row.offset} target=${row.targetOffset} ` +
                    `offsetY=${row.offsetY} focused=${row.focusedColumnId === null ? 'none' : row.focusedColumnId}`,
            );
            for (const column of row.columns) {
                segments.push(`col=${column.id} width=${column.width} hidden=${column.hidden}`);
                for (const tile of column.tiles) {
                    segments.push(
                        `tile=${tile.tileId} ${formatWindow(tile.window)} virtual=${formatRect(tile.virtual)} ` +
                            `real=${rectText(tile.real)} hidden=${tile.hidden} parked=${tile.parked} ` +
                            `fullscreen=${tile.fullScreen} ${parentText(tile.parent)}`,
                    );
                }
            }
        }
    }
    for (const entry of snapshot.untiled) {
        segments.push(
            `untiled kind=${entry.kind} ${formatWindow(entry.window)} real=${rectText(entry.real)} ` +
                `minimized=${entry.minimized} ${parentText(entry.parent)}`,
        );
    }
    return segments.join(SEGMENT_SEPARATOR);
}
