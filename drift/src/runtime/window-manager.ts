// Global entry point for window lifecycle events: routes each tileable window to the
// strip for its single activity+desktop, leaves sticky/multi-assigned windows unmanaged,
// and moves a window between strips when its activity/desktop assignment changes.
// Per-window activity/desktop subscriptions live here because an unmanaged window belongs
// to no strip; strip ownership itself is tracked by StripManager.
//
// Also matches each newly added window against `settings.windowRules` (docs:
// 2026-09-06-window-rules-design), once, at add-time: a `float: true` match makes the
// window free-floating in its row instead of tiling it; a `width`/`align` match is applied to
// the column right after it's placed. `screen` is matched but never acted on — logged via
// `debug()` so the gap stays visible, since nothing in Drift moves windows across monitors.
// Untileable but floatable windows (dialogs without a parent, utility windows) are free-floating too
// (docs: 2026-12-16-free-floating-rows-design).

import type { Settings } from '../config/settings';
import {
    matchRule,
    parseWindowRules,
    resolveWidth,
    type WindowRule,
    type WindowRuleOverrides,
} from '../core/window-rules';
import { toFloatingLayering } from '../core/layering';
import { createMemoryWindowMarks } from '../core/window-marks';
import type { WindowMarks } from '../core/window-marks';
import { debug } from '../debug';
import { formatWindow } from '../debug/log-format';
import type { WindowAdapter } from '../kwin/window-adapter';
import { Layering } from './layering';
import type { StripManager } from './strip-manager';

/** How adoption treats an already-open window. `tile`, `float` and `unassigned` windows are now managed (a
 * later `windowAdded` for them is a no-op). */
export type AdoptionAdmission =
    | { readonly kind: 'ignored' }
    | { readonly kind: 'unassigned' }
    | { readonly kind: 'float'; readonly assignment: { readonly activity: string; readonly desktop: string } }
    | {
          readonly kind: 'tile';
          readonly assignment: { readonly activity: string; readonly desktop: string };
          readonly rule: WindowRule | null;
      };

type Admission =
    | { readonly kind: 'ignored' }
    | { readonly kind: 'float' }
    | { readonly kind: 'tile'; readonly rule: WindowRule | null };

export class WindowManager {
    private readonly unsubscribeByWindow = new Map<string, () => void>();
    private readonly undocked = new Set<string>();
    /** Every free-floating window: undocked, rule-floated, or untileable but floatable. */
    private readonly floating = new Set<string>();
    private readonly windowRules: WindowRule[];
    /** The window KWin last reported as active (managed or not), to recognize KWin's focus
     * hand-off while it closes (see `activateWindow`). */
    private activeWindow: WindowAdapter | null = null;
    /** The tiled window that was active when it started closing, until its `windowRemoved`. */
    private closingActiveWindowId: string | null = null;
    private readonly layering: Layering;

    constructor(
        private readonly stripManager: StripManager,
        settings: Settings,
        private readonly marks: WindowMarks = createMemoryWindowMarks(),
    ) {
        const { rules, warnings } = parseWindowRules(settings.windowRules);
        this.windowRules = rules;
        warnings.forEach((warning) => debug(warning));
        this.layering = new Layering(toFloatingLayering(settings.floatingLayering), marks);
    }

    addWindow(win: WindowAdapter): void {
        const admission = this.admit(win);
        if (admission.kind === 'float') {
            this.placeFloating(win);
            return;
        }
        if (admission.kind !== 'tile') {
            return;
        }
        this.place(win);
        if (admission.rule !== null) {
            this.applyColumnOverrides(win, admission.rule);
        }
    }

    /** Admits a window found at start: same eligibility, subscription and float rule as `addWindow`, but
     * leaves placement to the adoption build. */
    admitForAdoption(win: WindowAdapter): AdoptionAdmission {
        const admission = this.admit(win);
        if (admission.kind === 'ignored') {
            return admission;
        }
        const assignment = win.singleAssignment();
        if (assignment === null) {
            return { kind: 'unassigned' };
        }
        if (admission.kind === 'float') {
            this.layering.assign(win, 'floating');
            return { kind: 'float', assignment };
        }
        this.layering.assign(win, 'tiled');
        return { kind: 'tile', assignment, rule: admission.rule };
    }

    /** Registers a window the user had undocked before Drift started: it stays free-floating, and the undock
     * toggle redocks it. Adoption places it in its row. */
    adoptUndocked(win: WindowAdapter): AdoptionAdmission {
        if (!win.isTileable() || this.unsubscribeByWindow.has(win.id)) {
            return { kind: 'ignored' };
        }
        this.subscribe(win);
        this.undocked.add(win.id);
        this.floating.add(win.id);
        const assignment = win.singleAssignment();
        if (assignment === null) {
            return { kind: 'unassigned' };
        }
        this.layering.assign(win, 'floating');
        return { kind: 'float', assignment };
    }

    /** Clears layer flags Drift marked on windows that got no role this start (adoption). */
    clearStaleLayers(windows: readonly WindowAdapter[]): void {
        this.layering.clearStale(windows);
    }

    removeWindow(win: WindowAdapter): void {
        // A closed window loses both marks, whether or not Drift managed it (ADR-1).
        this.marks.forgetWindow(win.id);
        const unsubscribe = this.unsubscribeByWindow.get(win.id);
        if (unsubscribe !== undefined) {
            unsubscribe();
            this.unsubscribeByWindow.delete(win.id);
        }
        this.undocked.delete(win.id);
        this.floating.delete(win.id);
        this.layering.forget(win.id);
        const refocusRow = win.id === this.closingActiveWindowId;
        if (refocusRow) {
            this.closingActiveWindowId = null;
        }
        if (win.id === this.activeWindow?.id) {
            this.activeWindow = null;
        }
        this.stripManager.remove(win, refocusRow);
    }

    /** Teardown when Drift stops: disconnects every managed window's signals. Unlike `removeWindow` it
     * keeps the window where it is and touches no mark. Returns how many windows it released; a window
     * whose disconnect fails still counts, since Drift forgets it either way. */
    dispose(): number {
        const count = this.unsubscribeByWindow.size;
        this.unsubscribeByWindow.forEach((unsubscribe, id) => {
            try {
                unsubscribe();
            } catch (error) {
                debug(`window disconnect failed id=${id} (${String(error)})`);
            }
        });
        this.unsubscribeByWindow.clear();
        return count;
    }

    /** Returns whether `win` was actually a Drift-managed window — used to gate the
     * focus-flash highlight to managed windows only (docs:
     * 2026-09-05-focus-flash-highlight-design). */
    activateWindow(win: WindowAdapter | null): boolean {
        const previous = this.activeWindow;
        this.activeWindow = win;
        // KWin closes a window as markAsDeleted() → activateNextWindow() → windowRemoved. The
        // next window comes from KWin's focus chain for the whole desktop. Keep it when it is in
        // the closed window's row; otherwise following it would page to another row, so ignore
        // it and let removeWindow refocus the closed window's own row instead (backlog B-18).
        if (previous !== null && this.stripManager.ownerOf(previous.id) !== null && previous.isDeleted()) {
            if (win !== null && this.stripManager.inSameRow(previous.id, win.id)) {
                return this.stripManager.activate(win);
            }
            this.closingActiveWindowId = previous.id;
            return false;
        }
        if (win === null) {
            return false;
        }
        return this.stripManager.activate(win);
    }

    /** Toggles `win` between docked (tiled in its row) and undocked (free-floating in the same row) — docs:
     * 2026-09-06-manual-undock-redock-design. */
    toggleFloating(win: WindowAdapter | null): void {
        if (win === null) {
            return;
        }
        if (this.undocked.has(win.id)) {
            this.undocked.delete(win.id);
            this.floating.delete(win.id);
            this.marks.remove(win.id, 'undocked');
            this.stripManager.remove(win);
            if (win.singleAssignment() === null) {
                this.layering.release(win);
            } else {
                this.place(win);
            }
            return;
        }
        if (!this.stripManager.isTiled(win.id)) {
            return;
        }
        this.stripManager.remove(win);
        this.undocked.add(win.id);
        // Only the user's undock is remembered; rule floats are re-applied from the rule at every start (REQ-8).
        this.marks.add(win.id, 'undocked');
        this.placeFloating(win);
    }

    private admit(win: WindowAdapter): Admission {
        if (this.unsubscribeByWindow.has(win.id)) {
            return { kind: 'ignored' };
        }
        if (!win.isTileable()) {
            // Window rules are not matched here: rules only shape tiling and rule floats.
            if (!win.isFloatable()) {
                return { kind: 'ignored' };
            }
            this.subscribe(win);
            this.floating.add(win.id);
            return { kind: 'float' };
        }
        this.subscribe(win);
        const rule = matchRule(this.windowRules, win.resourceClass, win.caption);
        if (rule?.screen !== undefined) {
            debug(
                `windowRules: rule matched with screen=${rule.screen}, but cross-monitor placement isn't implemented ` +
                    formatWindow(win),
            );
        }
        if (rule?.float === true) {
            this.undocked.add(win.id);
            this.floating.add(win.id);
            return { kind: 'float' };
        }
        return { kind: 'tile', rule };
    }

    private subscribe(win: WindowAdapter): void {
        const disconnectActivities = win.onActivitiesChanged(() => this.reassign(win));
        const disconnectDesktops = win.onDesktopsChanged(() => this.reassign(win));
        const disconnectFullScreen = win.onFullScreenChanged(() => this.layering.refresh(win));
        const disconnectMaximized = win.onMaximizedAboutToChange((maximized) =>
            this.layering.setMaximized(win, maximized),
        );
        this.unsubscribeByWindow.set(win.id, () => {
            disconnectActivities();
            disconnectDesktops();
            disconnectFullScreen();
            disconnectMaximized();
        });
    }

    private place(win: WindowAdapter): void {
        const assignment = win.singleAssignment();
        if (assignment !== null) {
            this.stripManager.addTo(assignment.activity, assignment.desktop, win);
            this.layering.assign(win, 'tiled');
        }
    }

    private reassign(win: WindowAdapter): void {
        const currentKey = this.stripManager.ownerOf(win.id);
        const assignment = win.singleAssignment();
        const newKey = assignment === null ? null : this.stripManager.keyOf(assignment.activity, assignment.desktop);
        if (currentKey === newKey) {
            return;
        }
        this.stripManager.remove(win);
        if (assignment === null) {
            this.layering.release(win);
            return;
        }
        if (this.floating.has(win.id)) {
            this.stripManager.addFloatingTo(assignment.activity, assignment.desktop, win);
            this.layering.assign(win, 'floating');
        } else {
            this.stripManager.addTo(assignment.activity, assignment.desktop, win);
            this.layering.assign(win, 'tiled');
        }
    }

    /** Assigns a free-floating window to the active row of its stack and gives it the floating layer. A window
     * on several desktops or activities stays unplaced until a reassignment gives it one of each. */
    private placeFloating(win: WindowAdapter): void {
        this.floating.add(win.id);
        const assignment = win.singleAssignment();
        if (assignment !== null) {
            this.stripManager.addFloatingTo(assignment.activity, assignment.desktop, win);
            this.layering.assign(win, 'floating');
        }
    }

    /** Resolves and applies a matched rule's `width`/`align` to the column `win` was just
     * placed into — distinct from `StripManager.applyRuleOverrides`, which this delegates
     * to once both fields are resolved. Screen handling lives in `admit`, not here,
     * since it must run even when the rule also floats the window (docs:
     * 2026-09-06-window-rules-design). */
    private applyColumnOverrides(win: WindowAdapter, rule: WindowRule): void {
        const overrides: WindowRuleOverrides = {};
        if (rule.width !== undefined) {
            const width = resolveWidth(rule.width, win.screenWidth());
            if (width !== undefined) {
                overrides.width = width;
            }
        }
        if (rule.align !== undefined) {
            overrides.align = rule.align;
        }
        if (overrides.width !== undefined || overrides.align !== undefined) {
            this.stripManager.applyRuleOverrides(win, overrides);
        }
    }
}
