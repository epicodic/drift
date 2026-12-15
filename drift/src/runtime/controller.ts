// Root orchestrator constructed by main.ts's init(). Owns the StripManager and
// WindowManager, wires the workspace signals and global shortcuts, starts the script,
// and tears it down again in stop(). Contains coordination only — no layout, camera,
// or geometry math.

import type { Settings } from '../config/settings';
import { rectsEqualRounded, type Rect } from '../core/coordinates';
import type { WindowMarks } from '../core/window-marks';
import { debug } from '../debug';
import { createWindowMarks } from '../kwin/mark-store';
import { createFocusFlashOverlay, type FocusFlashOverlay } from '../kwin/focus-flash-overlay';
import { createMinimapOverlay, type MinimapOverlay } from '../kwin/minimap-overlay';
import { createPullIndicatorOverlay, type PullIndicatorOverlay } from '../kwin/pull-indicator-overlay';
import { createQmlTimer, type QmlTimerHandle } from '../kwin/qml-timer';
import { createStripOsd, type StripOsd } from '../kwin/strip-osd';
import { WorkspaceAdapter } from '../kwin/workspace-adapter';
import { ANIMATION_TICK_MS } from '../viewport/shared-ticker';
import { registerShortcuts } from '../input/shortcuts';
import { stripHue, stripLabel } from '../ui/strip-identity';
import { adoptRunningWindows } from './adopt-windows';
import { logStateSnapshot } from './state-snapshot';
import type { StripStack } from './strip-stack';
import { StripManager } from './strip-manager';
import { TransientLinks } from './transient-links';
import { WindowManager } from './window-manager';
import { initWorkspaceSignals } from './workspace-signals';

// How long to wait after registering shortcuts before checking whether kglobalaccel
// actually granted them — the grant may not be settled the instant the ShortcutHandler
// QML objects are constructed.
// const SHORTCUT_CONFLICT_CHECK_DELAY_MS = 1000; // disabled, see start()

// How often to re-check WorkspaceAdapter.workingArea() against a panel/dock's reserved
// strut. Needed because there's no KWin signal for "a client area changed" — a panel
// resizing in place fires nothing, and even a startup-time area (KWin may not have
// finished registering a panel's strut yet when this script's Controller is first
// constructed) only self-corrects on the next check. Cheap: one clientArea() read per
// screen, only applied downstream when the result actually differs from last time.
const WORKING_AREA_RECHECK_MS = 1000;

export class Controller {
    private readonly workspaceAdapter = new WorkspaceAdapter();
    private readonly stripManager: StripManager;
    private readonly windowManager: WindowManager;
    private readonly transientLinks: TransientLinks;
    private readonly minimapOverlay: MinimapOverlay;
    private readonly focusFlashOverlay: FocusFlashOverlay;
    private readonly stripOsd: StripOsd;
    private readonly pullIndicatorOverlay: PullIndicatorOverlay;
    private readonly animationTimer: QmlTimerHandle;
    private readonly areaRecheckTimer: QmlTimerHandle;
    private stopWorkspaceSignals: () => number = () => 0;
    private stopShortcuts: () => number = () => 0;
    private stopped = false;
    private area: Rect;
    private readonly marks: WindowMarks;

    constructor(
        private readonly root: QmlObject,
        private readonly settings: Settings,
        private readonly scriptUiDirUrl: string,
    ) {
        this.area = this.workspaceAdapter.workingArea();
        this.minimapOverlay = createMinimapOverlay(
            root,
            settings.minimapAutoHideMs,
            settings.minimapShowThumbnails,
            settings.stripHintsEnabled,
        );
        this.focusFlashOverlay = createFocusFlashOverlay(
            root,
            ANIMATION_TICK_MS,
            settings.focusFlashBlurRadius,
            settings.focusFlashDurationMs,
            settings.focusFlashOpacity,
            settings.focusFlashEnabled,
        );
        this.stripOsd = createStripOsd(
            root,
            ANIMATION_TICK_MS,
            settings.stripOsdDepth,
            settings.stripOsdDurationMs,
            settings.stripOsdOpacity,
            settings.stripOsdLabelSizePercent,
            settings.stripOsdEnabled,
        );
        this.pullIndicatorOverlay = createPullIndicatorOverlay(
            root,
            ANIMATION_TICK_MS,
            settings.pullIndicatorOpacity,
            settings.pullIndicatorEnabled,
        );
        this.transientLinks = new TransientLinks();
        this.marks = createWindowMarks(root);
        this.animationTimer = createQmlTimer(root);
        this.stripManager = new StripManager(
            this.area,
            settings,
            this.animationTimer,
            this.workspaceAdapter,
            undefined,
            this.transientLinks,
            (index, direction) =>
                this.stripOsd.show(
                    stripLabel(index),
                    stripHue(index),
                    this.workspaceAdapter.screenGeometryAtCursor(),
                    direction,
                ),
            this.pullIndicatorOverlay,
            (trigger) => logStateSnapshot(trigger, this.stripManager, this.workspaceAdapter),
            this.marks,
        );
        this.windowManager = new WindowManager(this.stripManager, settings, this.marks);
        this.areaRecheckTimer = createQmlTimer(root);
    }

    start(): void {
        // Before any workspace signal is connected: start() runs synchronously, so no windowAdded can arrive
        // in between, and a window reported again later is already managed (WindowManager's admission guard).
        try {
            adoptRunningWindows({
                workspace: this.workspaceAdapter,
                windowManager: this.windowManager,
                stripManager: this.stripManager,
                marks: this.marks,
                area: this.area,
            });
        } catch (error) {
            debug(`adoption: failed (${String(error)})`);
        }
        this.stopWorkspaceSignals = initWorkspaceSignals(
            this.windowManager,
            this.stripManager,
            this.transientLinks,
            this.settings.popupPinningEnabled,
            this.workspaceAdapter,
            (win) => this.focusFlashOverlay.show(win),
        );
        this.stopShortcuts = registerShortcuts(this.root, this.settings, {
            focusLeft: () => this.focusAndShowMinimap((stack) => stack.focusLeft()),
            focusRight: () => this.focusAndShowMinimap((stack) => stack.focusRight()),
            cycleAlignLeft: () => this.stripManager.activeStripStack().cycleAlignLeft(),
            cycleAlignRight: () => this.stripManager.activeStripStack().cycleAlignRight(),
            shiftViewportLeft: () => this.stripManager.activeStripStack().shiftViewportLeft(),
            shiftViewportRight: () => this.stripManager.activeStripStack().shiftViewportRight(),
            navigateUp: () => this.focusAndShowMinimap((stack) => stack.navigateUp()),
            navigateDown: () => this.focusAndShowMinimap((stack) => stack.navigateDown()),
            moveWindowToStripAbove: () => this.focusAndShowMinimap((stack) => stack.moveWindowToStripAbove()),
            moveWindowToStripBelow: () => this.focusAndShowMinimap((stack) => stack.moveWindowToStripBelow()),
            absorbRight: () => this.focusAndShowMinimap((stack) => stack.absorbRight()),
            expel: () => this.focusAndShowMinimap((stack) => stack.expel()),
            moveWindowLeft: () => this.focusAndShowMinimap((stack) => stack.moveWindowLeft()),
            moveWindowRight: () => this.focusAndShowMinimap((stack) => stack.moveWindowRight()),
            stripUp: () => this.focusAndShowMinimap((stack) => stack.stripUp()),
            stripDown: () => this.focusAndShowMinimap((stack) => stack.stripDown()),
            moveColumnToStripAbove: () => this.focusAndShowMinimap((stack) => stack.moveColumnToStripAbove()),
            moveColumnToStripBelow: () => this.focusAndShowMinimap((stack) => stack.moveColumnToStripBelow()),
            focusFirst: () => this.focusAndShowMinimap((stack) => stack.focusFirst()),
            focusLast: () => this.focusAndShowMinimap((stack) => stack.focusLast()),
            moveWindowToStart: () => this.focusAndShowMinimap((stack) => stack.moveWindowToStart()),
            moveWindowToEnd: () => this.focusAndShowMinimap((stack) => stack.moveWindowToEnd()),
            shiftViewportToStart: () => this.stripManager.activeStripStack().shiftViewportToStart(),
            shiftViewportToEnd: () => this.stripManager.activeStripStack().shiftViewportToEnd(),
            increaseColumnWidth: () => this.stripManager.activeStripStack().increaseColumnWidth(),
            decreaseColumnWidth: () => this.stripManager.activeStripStack().decreaseColumnWidth(),
            increaseWindowHeight: () => this.stripManager.activeStripStack().increaseWindowHeight(),
            decreaseWindowHeight: () => this.stripManager.activeStripStack().decreaseWindowHeight(),
            toggleFloating: () => this.windowManager.toggleFloating(this.workspaceAdapter.activeWindow()),
        });
        this.areaRecheckTimer.start(WORKING_AREA_RECHECK_MS, () => this.recheckWorkingArea());
        void this.scriptUiDirUrl; // only used by the disabled conflict check above
        logStateSnapshot('start', this.stripManager, this.workspaceAdapter);
        console.log('Drift: initialized');
    }

    /** Tears Drift down when KWin unloads or disables the script: inputs first (workspace signals,
     * logging-only window signals, shortcuts), then every window subscription, the timers and the
     * overlays. Moves no window and touches no mark, so the next start adopts the windows as they are.
     * Each step runs on its own, so one failure does not keep the others connected. Later calls do nothing. */
    stop(): void {
        if (this.stopped) {
            return;
        }
        this.stopped = true;
        let signals = 0;
        let shortcuts = 0;
        let windows = 0;
        let overlays = 0;
        this.teardownStep('workspace signals', () => {
            signals = this.stopWorkspaceSignals();
        });
        this.teardownStep('log watches', () => this.workspaceAdapter.dispose());
        this.teardownStep('shortcuts', () => {
            shortcuts = this.stopShortcuts();
        });
        this.teardownStep('windows', () => {
            windows = this.windowManager.dispose();
        });
        this.teardownStep('strips', () => this.stripManager.dispose());
        this.teardownStep('area timer', () => this.areaRecheckTimer.destroy());
        this.teardownStep('animation timer', () => this.animationTimer.destroy());
        const allOverlays = [this.minimapOverlay, this.focusFlashOverlay, this.stripOsd, this.pullIndicatorOverlay];
        for (const overlay of allOverlays) {
            this.teardownStep('overlay', () => {
                overlay.destroy();
                overlays += 1;
            });
        }
        debug(`teardown: stopped signals=${signals} windows=${windows} shortcuts=${shortcuts} overlays=${overlays}`);
        console.log('Drift: stopped');
    }

    private teardownStep(name: string, run: () => void): void {
        try {
            run();
        } catch (error) {
            debug(`teardown: ${name} failed (${String(error)})`);
        }
    }

    private focusAndShowMinimap(move: (stack: StripStack) => void): void {
        const stack = this.stripManager.activeStripStack();
        move(stack);
        const snapshot = stack.minimapSnapshot();
        this.minimapOverlay.show(snapshot, this.workspaceAdapter.screenGeometryAtCursor());
    }

    /** Re-reads `workingArea()` and, only if it actually changed, pushes the correction through
     * every strip (see `StripManager.updateArea`). Covers both the KWin startup race (a panel's
     * strut not yet registered when this script's Controller was first constructed) and a
     * panel/dock resizing live, since neither fires a signal we can listen for instead. */
    private recheckWorkingArea(): void {
        const area = this.workspaceAdapter.workingArea();
        if (rectsEqualRounded(area, this.area)) {
            return;
        }
        debug(`workingArea changed: ${JSON.stringify(this.area)} -> ${JSON.stringify(area)}`);
        this.area = area;
        this.stripManager.updateArea(area);
    }
}
