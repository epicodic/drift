// Wraps a KWin Window. This is the only place window geometry and window signals
// are read or written, isolating the version-fragile KWin API (docs §6.1).
// Untestable without a live compositor (docs §8) — kept deliberately thin.
// Every state-changing call and handled signal is logged here (story 001, A4; ADR-2).

import { Rect } from '../core/coordinates';
import { debug, isLogEnabled } from '../debug';
import { formatWindow, readOr, windowFields } from '../debug/log-format';
import { logCall, logSignal } from './boundary-log';
import { FOCUS_FLASH_OVERLAY_WINDOW_TITLE } from './focus-flash-overlay';
import { MINIMAP_OVERLAY_WINDOW_TITLE } from './minimap-overlay';
import { STRIP_OSD_WINDOW_TITLE } from './strip-osd';

function isDriftOverlay(caption: string): boolean {
    return (
        caption === MINIMAP_OVERLAY_WINDOW_TITLE ||
        caption === FOCUS_FLASH_OVERLAY_WINDOW_TITLE ||
        caption === STRIP_OSD_WINDOW_TITLE
    );
}

export class WindowAdapter {
    constructor(private readonly window: Window) {}

    /** The window's internal id as a primitive string, so `===`, `Map` and `Set` compare by value. */
    get id(): string {
        return String(this.window.internalId);
    }

    get caption(): string {
        return this.window.caption;
    }

    get resourceClass(): string {
        return this.window.resourceClass;
    }

    icon(): QIcon {
        return this.window.icon;
    }

    /** The underlying KWin window, for binding directly to QML's
     * `WindowThumbnail.client` (docs: 2026-09-01-minimap-thumbnails-design). The only
     * place `this.window` itself — rather than a value derived from it — leaves
     * `WindowAdapter`. */
    windowHandle(): Window {
        return this.window;
    }

    /** True once KWin has started tearing the window down (closed or crashed) — it is still
     * reachable, but `windowRemoved` for it is about to follow. */
    isDeleted(): boolean {
        return this.window.deleted;
    }

    /** A normal, non-transient, non-fullscreen window that Drift should tile. */
    isTileable(): boolean {
        return (
            this.window.normalWindow &&
            !this.window.transient &&
            !this.window.modal &&
            this.window.managed &&
            this.window.pid > -1 &&
            this.window.resizeable &&
            !this.window.fullScreen &&
            !this.window.skipTaskbar &&
            !this.window.onScreenDisplay &&
            !this.window.deleted &&
            !isDriftOverlay(this.window.caption)
        );
    }

    /** A window Drift keeps free-floating in a row when it does not tile it: a normal, dialog or utility
     * window that is no transient, special or popup window, not hidden from the taskbar by its client, and no
     * Drift overlay; fullscreen windows stay unmanaged (docs: 2026-12-16-free-floating-rows-design). */
    isFloatable(): boolean {
        return (
            (this.window.normalWindow || this.window.dialog || this.window.utility) &&
            !this.window.transient &&
            !this.window.specialWindow &&
            !this.window.popupWindow &&
            this.window.managed &&
            this.window.pid > -1 &&
            !this.window.skipTaskbar &&
            !this.window.onScreenDisplay &&
            !this.window.deleted &&
            !this.window.fullScreen &&
            !isDriftOverlay(this.window.caption)
        );
    }

    frameGeometry(): Rect {
        const geometry = this.window.frameGeometry;
        return { x: geometry.x, y: geometry.y, width: geometry.width, height: geometry.height };
    }

    setFrameGeometry(rect: Rect): void {
        logCall('setFrameGeometry', this, () => ({ rect }));
        this.window.frameGeometry = Qt.rect(rect.x, rect.y, rect.width, rect.height);
    }

    minWidth(): number {
        return this.window.minSize.width;
    }

    maxWidth(): number {
        return this.window.maxSize.width;
    }

    isMinimized(): boolean {
        return this.window.minimized;
    }

    isFullScreen(): boolean {
        return this.window.fullScreen;
    }

    isTransient(): boolean {
        return this.window.transient;
    }

    transientFor(): WindowAdapter | null {
        return this.window.transientFor === null ? null : new WindowAdapter(this.window.transientFor);
    }

    /** Toggles taskbar visibility without affecting tiling: used to hide a window's taskbar
     * entry while its strip is inactive (docs: 2026-09-01-row-navigation-design). Safe to call on
     * an already-managed window — `isTileable()` is only read once, at the moment `WindowManager`
     * first sees the window (`window-manager.ts`), never on a live-changed signal. */
    setSkipTaskbar(skipTaskbar: boolean): void {
        logCall('setSkipTaskbar', this, () => ({ skipTaskbar }));
        this.window.skipTaskbar = skipTaskbar;
    }

    /** Whether the window currently stays above normal windows. */
    keepAbove(): boolean {
        return this.window.keepAbove;
    }

    /** Whether the window currently stays below normal windows. */
    keepBelow(): boolean {
        return this.window.keepBelow;
    }

    /** Sets whether the window stays above normal windows — `floatingKeepAbove` layering
     * (docs: 2026-12-16-free-floating-rows-design). */
    setKeepAbove(keepAbove: boolean): void {
        logCall('setKeepAbove', this, () => ({ keepAbove }));
        this.window.keepAbove = keepAbove;
    }

    /** Sets whether the window stays below normal windows — `tiledKeepBelow` layering. */
    setKeepBelow(keepBelow: boolean): void {
        logCall('setKeepBelow', this, () => ({ keepBelow }));
        this.window.keepBelow = keepBelow;
    }

    activities(): string[] {
        return this.window.activities;
    }

    desktops(): KwinDesktop[] {
        return this.window.desktops;
    }

    output(): Output {
        return this.window.output;
    }

    /** The width of the screen this window is currently on — used to resolve a window
     * rule's `"NN%"` width against the right monitor (docs: 2026-09-06-window-rules-design). */
    screenWidth(): number {
        return this.window.output.geometry.width;
    }

    /** The window's single activity+desktop, or null unless it is on exactly one of each. */
    singleAssignment(): { activity: string; desktop: string } | null {
        const activities = this.window.activities;
        const desktops = this.window.desktops;
        if (activities.length !== 1 || desktops.length !== 1) {
            return null;
        }
        return { activity: activities[0], desktop: desktops[0].id };
    }

    onActivitiesChanged(handler: () => void): () => void {
        const wrapped = (): void => {
            logSignal('activitiesChanged', this, () => ({ activities: this.activities() }));
            handler();
        };
        this.window.activitiesChanged.connect(wrapped);
        return () => this.window.activitiesChanged.disconnect(wrapped);
    }

    onDesktopsChanged(handler: () => void): () => void {
        const wrapped = (): void => {
            logSignal('desktopsChanged', this, () => ({ desktops: this.desktops().map((desktop) => desktop.id) }));
            handler();
        };
        this.window.desktopsChanged.connect(wrapped);
        return () => this.window.desktopsChanged.disconnect(wrapped);
    }

    isInteractiveResize(): boolean {
        return this.window.resize;
    }

    isInteractiveMove(): boolean {
        return this.window.move;
    }

    onInteractiveMoveResizeStarted(handler: () => void): () => void {
        const wrapped = (): void => {
            logSignal('interactiveMoveResizeStarted', this, () => ({
                move: this.isInteractiveMove(),
                resize: this.isInteractiveResize(),
                geom: this.frameGeometry(),
            }));
            handler();
        };
        this.window.interactiveMoveResizeStarted.connect(wrapped);
        return () => this.window.interactiveMoveResizeStarted.disconnect(wrapped);
    }

    onInteractiveMoveResizeFinished(handler: () => void): () => void {
        const wrapped = (): void => {
            logSignal('interactiveMoveResizeFinished', this, () => ({ geom: this.frameGeometry() }));
            handler();
        };
        this.window.interactiveMoveResizeFinished.connect(wrapped);
        return () => this.window.interactiveMoveResizeFinished.disconnect(wrapped);
    }

    onFrameGeometryChanged(handler: (oldGeometry: Rect) => void): () => void {
        const wrapped = (oldGeometry: QRect): void => {
            const old = { x: oldGeometry.x, y: oldGeometry.y, width: oldGeometry.width, height: oldGeometry.height };
            logSignal('frameGeometryChanged', this, () => ({
                old,
                new: this.frameGeometry(),
                move: this.isInteractiveMove(),
                resize: this.isInteractiveResize(),
                fullScreen: this.isFullScreen(),
            }));
            handler(old);
        };
        this.window.frameGeometryChanged.connect(wrapped);
        return () => this.window.frameGeometryChanged.disconnect(wrapped);
    }

    onMinimizedChanged(handler: () => void): () => void {
        const wrapped = (): void => {
            logSignal('minimizedChanged', this, () => ({ minimized: this.isMinimized() }));
            handler();
        };
        this.window.minimizedChanged.connect(wrapped);
        return () => this.window.minimizedChanged.disconnect(wrapped);
    }

    onFullScreenChanged(handler: () => void): () => void {
        const wrapped = (): void => {
            logSignal('fullScreenChanged', this, () => ({
                fullScreen: this.isFullScreen(),
                geom: this.frameGeometry(),
            }));
            handler();
        };
        this.window.fullScreenChanged.connect(wrapped);
        return () => this.window.fullScreenChanged.disconnect(wrapped);
    }

    /** `handler(maximized)` runs before KWin applies a maximize or restore. `maximized` is true only for a
     * full maximize (mode 3); a vertical- or horizontal-only maximize (modes 1 and 2) counts as not maximized. */
    onMaximizedAboutToChange(handler: (maximized: boolean) => void): () => void {
        const wrapped = (mode: number): void => {
            logSignal('maximizedAboutToChange', this, () => ({ mode }));
            handler(mode === 3);
        };
        this.window.maximizedAboutToChange.connect(wrapped);
        return () => this.window.maximizedAboutToChange.disconnect(wrapped);
    }

    /** Logging-only connections: records transient-parent and output changes, which Drift does not
     * otherwise handle. Connects nothing unless logging was enabled at Drift start. Returns a function
     * that disconnects them. */
    watchChangesForLog(): () => void {
        if (!isLogEnabled()) {
            return () => {};
        }
        const onTransientChanged = (): void => {
            logSignal('transientChanged', this, () => windowFields('transientFor', this.transientFor()));
        };
        const onOutputChanged = (): void => {
            logSignal('outputChanged', this, () => ({ output: readOr(() => this.output().name) }));
        };
        try {
            this.window.transientChanged.connect(onTransientChanged);
            this.window.outputChanged.connect(onOutputChanged);
        } catch (error) {
            debug(`logging-only connections failed ${formatWindow(this)} error=${String(error)}`);
        }
        return () => {
            try {
                this.window.transientChanged.disconnect(onTransientChanged);
                this.window.outputChanged.disconnect(onOutputChanged);
            } catch (error) {
                debug(`logging-only disconnect failed ${formatWindow(this)} error=${String(error)}`);
            }
        };
    }

    /** Makes this the workspace's active window (real KWin/keyboard focus, not just Drift's
     * internal notion of the focused column). */
    activate(): void {
        logCall('activate', this);
        Workspace.activeWindow = this.window;
    }
}
