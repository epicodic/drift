// Wraps the KWin workspace singleton. Reads screens for later multi-monitor work
// (docs §5); the spike uses the naive combined geometry for the viewport (§7.2).
// Untestable without a live compositor (docs §8) — kept deliberately thin.
// Every state-changing call and handled signal is logged here (story 001, A4; ADR-2).

import { combineInsets, insetOf, Rect, shrinkRect } from '../core/coordinates';
import { readOr, windowFields } from '../debug/log-format';
import { logCall, logSignal } from './boundary-log';
import { WindowAdapter } from './window-adapter';

export interface ScreenInfo {
    name: string;
    geometry: Rect;
}

export class WorkspaceAdapter {
    /** The full combined area across all outputs, bezels ignored (docs §4, §7.2). */
    combinedGeometry(): Rect {
        return toRect(Workspace.virtualScreenGeometry);
    }

    /** `combinedGeometry()` shrunk to exclude panels/docks, using KWin's own reserved-strut
     * accounting (`Workspace.clientArea`) rather than a hand-configured margin. Each screen's
     * own inset is measured against its raw geometry, and the largest inset on each edge is
     * applied to the combined area, so the result never overlaps any screen's panel. */
    workingArea(): Rect {
        const desktop = Workspace.currentDesktop;
        const insets = Workspace.screens.map((output) =>
            insetOf(
                toRect(output.geometry),
                toRect(Workspace.clientArea(ClientAreaOption.PlacementArea, output, desktop)),
            ),
        );
        return shrinkRect(this.combinedGeometry(), combineInsets(insets));
    }

    /**
     * All KWin-managed windows, read via `Workspace.stackingOrder` (read only; used for REQ-7 snapshots).
     * `windowList()` is not available to declarative scripts. Empty if unavailable.
     */
    windowList(): WindowAdapter[] {
        try {
            const windows: Iterable<Window> | undefined = Workspace.stackingOrder;
            if (windows === undefined || typeof windows[Symbol.iterator] !== 'function') {
                return [];
            }
            return Array.from(windows, (window) => new WindowAdapter(window));
        } catch (error) {
            void error; // a snapshot must never break because KWin lacks or fails this read
            return [];
        }
    }

    currentActivity(): string {
        return Workspace.currentActivity;
    }

    /** The id of the current virtual desktop. */
    currentDesktop(): string {
        return Workspace.currentDesktop.id;
    }

    activities(): string[] {
        return Workspace.activities;
    }

    /** The ids of all virtual desktops. */
    desktops(): string[] {
        return Workspace.desktops.map((desktop) => desktop.id);
    }

    onCurrentActivityChanged(handler: () => void): void {
        Workspace.currentActivityChanged.connect(() => {
            logSignal('currentActivityChanged', undefined, () => ({ activity: this.currentActivity() }));
            handler();
        });
    }

    onCurrentDesktopChanged(handler: () => void): void {
        Workspace.currentDesktopChanged.connect(() => {
            logSignal('currentDesktopChanged', undefined, () => ({ desktop: this.currentDesktop() }));
            handler();
        });
    }

    onActivitiesChanged(handler: () => void): void {
        Workspace.activitiesChanged.connect(() => {
            logSignal('activitiesChanged', undefined, () => ({ activities: this.activities() }));
            handler();
        });
    }

    onDesktopsChanged(handler: () => void): void {
        Workspace.desktopsChanged.connect(() => {
            logSignal('desktopsChanged', undefined, () => ({ desktops: this.desktops() }));
            handler();
        });
    }

    /** The mouse pointer's current position in global screen coordinates. */
    cursorPos(): { x: number; y: number } {
        const cursor = Workspace.cursorPos;
        return { x: cursor.x, y: cursor.y };
    }

    screens(): ScreenInfo[] {
        return Workspace.screens.map((output) => ({ name: output.name, geometry: toRect(output.geometry) }));
    }

    /** The screen geometry under the mouse pointer (used to center the minimap on the pointer's screen). */
    screenGeometryAtCursor(): Rect {
        const cursor = Workspace.cursorPos;
        const screen = this.screens().find(
            (candidate) =>
                cursor.x >= candidate.geometry.x &&
                cursor.x < candidate.geometry.x + candidate.geometry.width &&
                cursor.y >= candidate.geometry.y &&
                cursor.y < candidate.geometry.y + candidate.geometry.height,
        );
        return screen?.geometry ?? this.combinedGeometry();
    }

    activeWindow(): WindowAdapter | null {
        return Workspace.activeWindow ? new WindowAdapter(Workspace.activeWindow) : null;
    }

    /** Leaves no window focused (KWin's `activateWindow(nullptr)` resets focus). */
    clearActiveWindow(): void {
        logCall('clearActiveWindow', null);
        Workspace.activeWindow = null;
    }

    onWindowAdded(handler: (window: WindowAdapter) => void): void {
        Workspace.windowAdded.connect((window) => {
            const win = new WindowAdapter(window);
            logSignal('windowAdded', win, () => windowAddedFields(win));
            win.watchChangesForLog();
            handler(win);
        });
    }

    onWindowRemoved(handler: (window: WindowAdapter) => void): void {
        Workspace.windowRemoved.connect((window) => {
            const win = new WindowAdapter(window);
            logSignal('windowRemoved', win);
            handler(win);
        });
    }

    onWindowActivated(handler: (window: WindowAdapter | null) => void): void {
        Workspace.windowActivated.connect((window) => {
            const win = window ? new WindowAdapter(window) : null;
            logSignal('windowActivated', win);
            handler(win);
        });
    }

    /**
     * Whether `win`'s current frame geometry already covers its own output's fullscreen area.
     * Ported from Karousel's `Clients.isFullScreenGeometry`: KWin may resize a window to its
     * fullscreen geometry before flipping `Window.fullScreen`, so this shape check — not the
     * live boolean — is what must gate layout writes during that transition.
     */
    isFullScreenGeometry(win: WindowAdapter): boolean {
        const desktops = win.desktops();
        const desktop = desktops.length === 1 ? desktops[0] : Workspace.currentDesktop;
        const area = Workspace.clientArea(ClientAreaOption.FullScreenArea, win.output(), desktop);
        const geometry = win.frameGeometry();
        return Math.round(geometry.width) >= area.width && Math.round(geometry.height) >= area.height;
    }
}

function windowAddedFields(win: WindowAdapter): Record<string, unknown> {
    const fields = windowFields('transientFor', win.transientFor());
    fields.output = readOr(() => win.output().name);
    fields.desktops = readOr(() => win.desktops().map((desktop) => desktop.id));
    fields.activities = readOr(() => win.activities());
    fields.geom = readOr(() => win.frameGeometry());
    return fields;
}

function toRect(rect: QRect): Rect {
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}
