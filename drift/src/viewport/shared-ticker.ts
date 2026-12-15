// A `Strip` only gets one real KWin-provided `Timer`, but the camera pan (`Animator`)
// and column-position smoothing (`AxisMotion`) are independent concerns that may both
// need to tick at once. `SharedTicker` hands out independent Timer-shaped handles: the
// real timer starts once any handle is active, and stops only once every handle has
// stopped.

import type { Timer } from './animator';

/** Internal render-tick rate driving every `SharedTicker`/`Animator`/`DwellTimer` in the
 * codebase — an implementation detail (~60fps), not user-tunable behavior, so it lives here
 * as a constant rather than in `Settings` (docs/agents/specs/2026-09-06-settings-consolidation-design.md). */
export const ANIMATION_TICK_MS = 16;

export class SharedTicker {
    private readonly callbacks = new Map<number, () => void>();
    private nextId = 1;

    constructor(
        private readonly timer: Timer,
        private readonly intervalMs: number,
    ) {}

    subscribe(): Timer {
        const id = this.nextId++;
        return {
            start: (_intervalMs, onTick) => {
                const isFirstActiveSubscriber = this.callbacks.size === 0;
                this.callbacks.set(id, onTick);
                if (isFirstActiveSubscriber) {
                    this.timer.start(this.intervalMs, () => {
                        for (const callback of this.callbacks.values()) {
                            callback();
                        }
                    });
                }
            },
            stop: () => {
                // An idle handle leaves the real timer alone: another ticker may share it.
                if (!this.callbacks.delete(id)) {
                    return;
                }
                if (this.callbacks.size === 0) {
                    this.timer.stop();
                }
            },
        };
    }

    /** Stops every active handle at once. Touches the real timer only if a handle was active, so a
     * ticker that shares its timer with others never stops their ticks while idle. */
    stopAll(): void {
        if (this.callbacks.size === 0) {
            return;
        }
        this.callbacks.clear();
        this.timer.stop();
    }
}
