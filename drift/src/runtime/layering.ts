// Applies the `floatingLayering` setting to managed windows and records every flag it sets as a window mark
// (docs: 2026-12-16-free-floating-rows-design). Clears only flags it holds the mark for, so a flag the user
// set by hand survives.

import { layerFlags, type FloatingLayering, type LayerFlags, type WindowRole } from '../core/layering';
import type { WindowMarks } from '../core/window-marks';
import type { WindowAdapter } from '../kwin/window-adapter';

const NO_FLAGS: LayerFlags = { keepBelow: false, keepAbove: false };

export class Layering {
    private readonly roles = new Map<string, WindowRole>();
    private readonly maximized = new Set<string>();

    constructor(
        private readonly layering: FloatingLayering,
        private readonly marks: WindowMarks,
    ) {}

    /** Gives `win` its role and applies the flags for it. */
    assign(win: WindowAdapter, role: WindowRole): void {
        this.roles.set(win.id, role);
        this.apply(win);
    }

    /** Re-applies after a fullscreen change. */
    refresh(win: WindowAdapter): void {
        this.apply(win);
    }

    /** Records a maximize or restore, then re-applies. */
    setMaximized(win: WindowAdapter, maximized: boolean): void {
        if (maximized) {
            this.maximized.add(win.id);
        } else {
            this.maximized.delete(win.id);
        }
        this.apply(win);
    }

    /** Drift stops managing a still-open window: clears its flags and forgets it. */
    release(win: WindowAdapter): void {
        this.forget(win.id);
        this.write(win, NO_FLAGS);
    }

    /** A closed window: forgets it without touching KWin. */
    forget(windowId: string): void {
        this.roles.delete(windowId);
        this.maximized.delete(windowId);
    }

    /** Clears marked flags on every window in `windows` that has no role (adoption, after a restart). */
    clearStale(windows: readonly WindowAdapter[]): void {
        for (const win of windows) {
            if (!this.roles.has(win.id)) {
                this.write(win, NO_FLAGS);
            }
        }
    }

    private apply(win: WindowAdapter): void {
        const role = this.roles.get(win.id);
        if (role === undefined) {
            return;
        }
        this.write(win, layerFlags(this.layering, role, win.isFullScreen() || this.maximized.has(win.id)));
    }

    private write(win: WindowAdapter, flags: LayerFlags): void {
        // KWin clears keepAbove when keepBelow is set (and the reverse). Drift therefore never sets a flag
        // over the opposite one the user set by hand, i.e. one the window holds without Drift's mark.
        const belowMarked = this.marks.has(win.id, 'keepBelow');
        const aboveMarked = this.marks.has(win.id, 'keepAbove');
        const userAbove = win.keepAbove() && !aboveMarked;
        const userBelow = win.keepBelow() && !belowMarked;
        if (flags.keepBelow && !belowMarked) {
            if (!userAbove) {
                win.setKeepBelow(true);
                this.marks.add(win.id, 'keepBelow');
            }
        } else if (!flags.keepBelow && belowMarked) {
            win.setKeepBelow(false);
            this.marks.remove(win.id, 'keepBelow');
        }
        if (flags.keepAbove && !aboveMarked) {
            if (!userBelow) {
                win.setKeepAbove(true);
                this.marks.add(win.id, 'keepAbove');
            }
        } else if (!flags.keepAbove && aboveMarked) {
            win.setKeepAbove(false);
            this.marks.remove(win.id, 'keepAbove');
        }
    }
}
