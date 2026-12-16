// Minimal ambient declarations for the KWin 6 **declarativescript** (QML-hosted)
// scripting API. Scope: only the surface the spike touches (see docs §7.1). This
// differs from the plain-JS script API: the singletons are capitalized (`Workspace`),
// there is no bare `registerShortcut`/`print`, and timers and shortcuts are QML
// objects created via `Qt.createQmlObject` (docs §4, §6.2). Extend deliberately —
// the KWin API is version-fragile, so we own these types. Global (non-module) file.

interface QRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

interface QSize {
    width: number;
    height: number;
}

interface QPoint {
    x: number;
    y: number;
}

/** An opaque Qt icon value (`Window.icon`). Never introspected — passed straight
 * through to QML for rendering (docs: 2026-09-01-minimap-design). */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- intentionally opaque
interface QIcon {}

/** A KWin/Qt signal. Handlers are connected and disconnected, not awaited. */
interface Signal<Handler> {
    connect(handler: Handler): void;
    disconnect(handler: Handler): void;
}

/** A monitor/output. `Workspace.screens` exposes these (docs §4). */
interface Output {
    readonly name: string;
    readonly geometry: QRect;
}

/** A KWin virtual desktop. `Workspace.desktops` and `Window.desktops` expose these. */
interface KwinDesktop {
    readonly id: string;
    readonly name: string;
}

/** KWin's `QUuid`: an object at runtime whose `toString()` gives `{…}` in lowercase (A1, DEC-3). */
interface QUuid {
    toString(): string;
}

/** A managed window. Geometry is set by assigning `frameGeometry` (docs §4). */
interface Window {
    frameGeometry: QRect;
    readonly internalId: QUuid;
    readonly caption: string;
    readonly normalWindow: boolean;
    readonly transient: boolean;
    readonly transientFor: Window | null;
    readonly fullScreen: boolean;
    skipTaskbar: boolean;
    keepAbove: boolean;
    keepBelow: boolean;
    readonly dialog: boolean;
    readonly utility: boolean;
    /** Desktop, dock, splash, toolbar, notification, OSD and similar non-application windows. */
    readonly specialWindow: boolean;
    /** Menus, tooltips, combo-box popups and other popups. */
    readonly popupWindow: boolean;
    readonly onScreenDisplay: boolean;
    readonly deleted: boolean;
    readonly minSize: QSize;
    readonly maxSize: QSize;
    readonly move: boolean;
    readonly resize: boolean;
    readonly resizeable: boolean;
    readonly minimized: boolean;
    readonly icon: QIcon;
    readonly activities: string[];
    readonly desktops: KwinDesktop[];
    readonly output: Output;
    readonly modal: boolean;
    readonly managed: boolean;
    readonly pid: number;
    readonly resourceClass: string;
    readonly frameGeometryChanged: Signal<(oldGeometry: QRect) => void>;
    readonly minimizedChanged: Signal<() => void>;
    readonly fullScreenChanged: Signal<() => void>;
    /** KWin 6 `Window::maximizedAboutToChange(MaximizeMode)`: 0 is restored, 1-3 vertical/horizontal/full. */
    readonly maximizedAboutToChange: Signal<(mode: number) => void>;
    readonly activitiesChanged: Signal<() => void>;
    readonly desktopsChanged: Signal<() => void>;
    readonly interactiveMoveResizeStarted: Signal<() => void>;
    readonly interactiveMoveResizeFinished: Signal<() => void>;
    /** KWin 6 `Window::transientChanged`: transientFor changed. Connected for logging only (story 001, DEC-6). */
    readonly transientChanged: Signal<() => void>;
    /** KWin 6 `Window::outputChanged`: the window moved to another output. Connected for logging only. */
    readonly outputChanged: Signal<() => void>;
}

/** The KWin workspace singleton (capitalized under declarativescript, docs §4). */
interface WorkspaceApi {
    readonly screens: Output[];
    readonly virtualScreenGeometry: QRect;
    readonly cursorPos: QPoint;
    activeWindow: Window | null;
    readonly windowAdded: Signal<(window: Window) => void>;
    readonly windowRemoved: Signal<(window: Window) => void>;
    readonly windowActivated: Signal<(window: Window | null) => void>;
    readonly currentActivity: string;
    currentDesktop: KwinDesktop;
    readonly activities: string[];
    readonly desktops: KwinDesktop[];
    readonly currentActivityChanged: Signal<() => void>;
    readonly currentDesktopChanged: Signal<() => void>;
    readonly activitiesChanged: Signal<() => void>;
    readonly desktopsChanged: Signal<() => void>;
    clientArea(option: ClientAreaOption, output: Output, desktop: KwinDesktop): QRect;
    /** All KWin-managed windows in stacking order; read for REQ-7 snapshots. */
    readonly stackingOrder: readonly Window[];
}

declare const Workspace: WorkspaceApi;

// Mirrors KWin's own enum (verified against Karousel's live-used `_playground/karousel`
// source). A `const enum` compiles away to plain numeric literals, matching the runtime API.
const enum ClientAreaOption {
    PlacementArea,
    MovementArea,
    MaximizeArea,
    MaximizeFullArea,
    FullScreenArea,
    WorkArea,
    FullArea,
    ScreenArea,
}

/** Reads a value declared in the package's config/main.xml (docs §5). Backed by kwinrc. */
interface KWinApi {
    readConfig<T>(key: string, defaultValue: T): T;
}

declare const KWin: KWinApi;

/** Base for any QML object built at runtime via `Qt.createQmlObject`. */
interface QmlObject {
    destroy(): void;
}

/** A QML `Timer` element — the animation clock source (docs §6.2). */
interface QmlTimer extends QmlObject {
    interval: number;
    repeat: boolean;
    running: boolean;
    readonly triggered: Signal<() => void>;
    start(): void;
    stop(): void;
    restart(): void;
}

/** A QML `ShortcutHandler` element from `org.kde.kwin` — one global shortcut. */
interface QmlShortcutHandler extends QmlObject {
    readonly activated: Signal<() => void>;
}

/** A QML `DBusCall` element from `org.kde.kwin` — a one-shot, async, session-bus DBus
 * method call. `call()` never blocks; the reply arrives via `finished` (success, with
 * the reply's arguments) or `failed` (error, no detail). */
interface QmlDBusCall extends QmlObject {
    service: string;
    path: string;
    dbusInterface: string;
    method: string;
    arguments: unknown[];
    call(): void;
    readonly finished: Signal<(returnValue: unknown[]) => void>;
    readonly failed: Signal<() => void>;
}

/** The dynamically-created minimap overlay dialog. `strips`/`viewportBox` are plain
 * data (see `PanelStrip`/`PanelViewportBox` in `kwin/minimap-overlay.ts`), typed
 * loosely here since this file has no app-specific types (docs: 2026-09-01-minimap-design,
 * 2026-09-01-minimap-thumbnails-design, 2026-09-02-multi-strip-minimap-design). */
interface QmlMinimapDialog extends QmlObject {
    strips: unknown[];
    viewportBox: unknown;
    panelWidth: number;
    panelHeight: number;
    stripHeight: number;
    showThumbnails: boolean;
    showStripHints: boolean;
    x: number;
    y: number;
    width: number;
    height: number;
    visible: boolean;
}

/** The dynamically-created focus-flash overlay dialog: a blurred border rectangle flashed
 * around a window's live frame geometry (docs: 2026-09-05-focus-flash-highlight-design). */
interface QmlFocusFlashDialog extends QmlObject {
    blurRadius: number;
    bleedRadius: number;
    x: number;
    y: number;
    width: number;
    height: number;
    opacity: number;
    visible: boolean;
}

/** The dynamically-created strip-change OSD dialog: a circular-segment arc on each of the top and
 * bottom screen edges plus a label badge, flashed whenever the active strip actually changes
 * (docs: 2026-09-14-strip-navigation-hints-design). `frameColor` is plain data (see `StripColor`
 * in `ui/strip-identity.ts`), typed loosely here since this file has no app-specific types.
 * `centerX`/`centerY`/`radius` are `stripOsdArc`'s circumcircle in arc-local px, `arcDepth` its
 * apex distance from the screen edge. */
interface QmlStripOsdDialog extends QmlObject {
    frameColor: unknown;
    arcDepth: number;
    centerX: number;
    centerY: number;
    radius: number;
    topEdge: boolean;
    label: string;
    labelPixelSize: number;
    x: number;
    y: number;
    width: number;
    height: number;
    opacity: number;
    visible: boolean;
}

/** The dynamically-created pull indicator overlay dialog: a filled circular-segment arc grown
 * beneath a dragged window's top edge while a pull-to-rearrange gesture is in progress (docs:
 * 2026-09-16-drag-pull-threshold-indicator-design). `centerX`/`centerY`/`radius` are the
 * circumcircle `pull-indicator.ts:pullIndicatorCircle` computes, in item-local px; `alpha` is
 * `pullIndicatorAlpha(...) * pullIndicatorOpacity`. */
interface QmlPullIndicatorDialog extends QmlObject {
    centerX: number;
    centerY: number;
    radius: number;
    alpha: number;
    x: number;
    y: number;
    width: number;
    height: number;
    opacity: number;
    visible: boolean;
}

/** Subset of the QML `Qt` object exposed to scripts. */
interface QtNamespace {
    rect(x: number, y: number, width: number, height: number): QRect;
    createQmlObject(qml: string, parent: QmlObject): QmlObject;
    /** Resolves a URL relative to the calling QML file's own location. Returns a QUrl
     * value, not a plain string (confirmed live) — callers must coerce via `String(...)`
     * before doing any string operations on it. */
    resolvedUrl(url: string): unknown;
}

declare const Qt: QtNamespace;

/** Script console output under declarativescript (KWin drops the plain-JS `print`). */
interface Console {
    log(...values: unknown[]): void;
    assert(condition: boolean, ...values: unknown[]): void;
}

declare const console: Console;
