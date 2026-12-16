// The row and resting rect of every free-floating window in one strip stack (docs:
// 2026-12-16-free-floating-rows-design). The resting rect is the window's frame while its row is active;
// a parked row places it `placedRect(resting, verticalOffsetY)`. Pure and KWin-free.
import type { Rect } from './coordinates';

interface FloatingEntry {
    readonly stripIndex: number;
    readonly resting: Rect;
}

export class FloatingRows {
    private readonly entries = new Map<string, FloatingEntry>();

    assign(windowId: string, stripIndex: number, resting: Rect): void {
        this.entries.set(windowId, { stripIndex, resting });
    }

    /** Returns whether the window was assigned. */
    remove(windowId: string): boolean {
        return this.entries.delete(windowId);
    }

    stripOf(windowId: string): number | null {
        return this.entries.get(windowId)?.stripIndex ?? null;
    }

    resting(windowId: string): Rect | null {
        return this.entries.get(windowId)?.resting ?? null;
    }

    moveTo(windowId: string, stripIndex: number): void {
        const entry = this.entries.get(windowId);
        if (entry !== undefined) {
            this.entries.set(windowId, { stripIndex, resting: entry.resting });
        }
    }

    setResting(windowId: string, resting: Rect): void {
        const entry = this.entries.get(windowId);
        if (entry !== undefined) {
            this.entries.set(windowId, { stripIndex: entry.stripIndex, resting });
        }
    }

    /** Window ids in `stripIndex`, in assignment order. */
    idsIn(stripIndex: number): string[] {
        const ids: string[] = [];
        this.entries.forEach((entry, windowId) => {
            if (entry.stripIndex === stripIndex) {
                ids.push(windowId);
            }
        });
        return ids;
    }

    size(): number {
        return this.entries.size;
    }
}

/** Where a window resting at `resting` sits in a row rendered with `verticalOffsetY`. */
export function placedRect(resting: Rect, verticalOffsetY: number): Rect {
    return { x: resting.x, y: resting.y - verticalOffsetY, width: resting.width, height: resting.height };
}
