# Architecture

## Overview

[Niri](https://github.com/YaLTeR/niri) popularized "scrollable tiling" on Wayland.
Windows sit in columns on an infinite horizontal strip.
The viewport scrolls across the strip instead of reflowing a fixed grid.

Niri requires replacing the compositor.
That is not an option on KDE Plasma.
[Karousel](https://github.com/peterfajdiga/karousel) brings a similar model to KWin, but has no multi-monitor support and relies on an external companion script for animation.

Drift is a KWin script that brings scrollable tiling to KDE Plasma without replacing the compositor.
KWin remains the window manager; Drift only arranges and moves windows through the normal KWin scripting API.

## Core Concepts

### Virtual Coordinate System

Drift keeps its own 1D horizontal coordinate space, independent of screen pixels.
Every column has a virtual `x` position and width in that space.
The space grows or shrinks as columns are added, removed, or resized — there is no fixed size.
Real screen geometry is derived from virtual coordinates only at the point a window's geometry is written; see [Data Flow](#data-flow).

### Columns

A column is one tiled window's slot in the strip.
Columns are ordered left to right; a column's virtual `x` is the sum of the widths (plus gaps) of all columns to its left.
Column height always equals the available screen height (minus any reserved margin).
A column can hold more than one window stacked vertically — an ordered list of *tiles*, each with its own height, summing to the column's fixed total.
Absorb (`Meta+I`) pulls the column to the right into the focused column's stack as a new tile; expel (`Meta+O`) pops the focused tile back out into its own column to the right, matching PaperWM's model.
`Meta+Up`/`Meta+Down` move tile focus within a stack when there's an adjacent tile to move to, falling back to paging between strips otherwise (see [Strips](#strips)); `focusLeft`/`focusRight` keep moving between columns and land on whichever tile was last focused there.
See [`docs/agents/specs/2026-09-03-vertical-tiling-design.md`](agents/specs/2026-09-03-vertical-tiling-design.md).
Resizing a column's width shifts every column to its right — never resizes them — and grows or shrinks the strip's total virtual width.

### Viewport vs. Layout

The **grid** ([`drift/src/core/grid.ts`](../drift/src/core/grid.ts)) is the layout: it knows column order, width, and focus, with no idea what is currently visible.
The **viewport** ([`drift/src/viewport/viewport.ts`](../drift/src/viewport/viewport.ts)) is a "camera": it only tracks the current horizontal scroll offset and the visible/content width.
Keeping them separate means a layout change (resize, add, remove) never implicitly moves the camera — the viewport only scrolls in response to an explicit reveal request, e.g. after a focus change.

### Focus Model

Exactly one column can be focused at a time, tracked by the grid as a column id.
Focus changes on window activation (clicking a window, alt-tabbing) or on the `focusLeft`/`focusRight` shortcuts, which move focus to the adjacent column in strip order.
Every focus change triggers `revealFocused()`, which asks the viewport for the minimal scroll offset that brings the whole focused column into view, then animates to it (see [Data Flow](#data-flow)) so the user keeps their mental map of the layout.
Closing the active window never changes the strip.
KWin hands focus to the next window from its own focus chain before it reports the close, and that window can sit in another strip.
`WindowManager` recognizes this hand-off (the previously active tiled window is already `deleted`).
If KWin's pick is in the closed window's strip, Drift keeps it, so focus returns to the most recently used window there.
Otherwise Drift ignores the pick, and when the window is removed its strip focuses the column to the right, else the one to the left, else no window.

Two further shortcut pairs move the camera without moving focus: `cycleAlignLeft`/`cycleAlignRight` step the *already-focused* column through left/centered/right positions in the viewport, and `shiftViewportLeft`/`shiftViewportRight` pan the camera by a fixed step regardless of what is focused (see [Algorithms](algorithms.md)).

### Activities and Virtual Desktops

Drift keeps one independent `StripStack` per `(activity, virtual desktop)` combination, so windows on different activities or desktops never affect each other's layout.
A `StripStack` in turn owns one or more strips, each a `Grid`/`Viewport` pair — a `Strip` (see [Strips](#strips) below).
`StripManager` creates `StripStack`s lazily and prunes them once their activity or desktop no longer exists; `WindowManager` routes each window to the `StripStack` for its current activity+desktop and moves it between stacks if that assignment changes.
A window on multiple activities/desktops (or none) is left unmanaged.
Grids always span every screen, so screen is not part of the key.

### Strips

Each `StripStack` holds an ordered set of strips, addressed by an integer index that can be positive, negative, or zero — the stack is unbounded in both directions.
A strip is exactly what a `Strip` has always been: its own `Grid` + `Viewport` + `Animator` + `GeometrySync` + `ColumnRegistry`.
Strip `0` is created eagerly as the stack's starting position; every strip, in either direction, is created lazily after that (paging past the edge of the existing strips, or moving a window into a new one) and pruned once empty and inactive — including strip `0`, which is no longer special-cased once the stack has grown beyond it, the same lazy-create/prune shape `StripManager` already applies to activity/desktop keys.
`StripStack` tracks an `activeStripIndex` and pages between strips with a second, vertical `Animator`, so a strip transition animates as a one-strip-height vertical slide rather than a jump — see the `shortcutNavigateUp`/`shortcutNavigateDown` (falls back to strip paging once in-column focus has nowhere left to go) and `shortcutMoveWindowToStripAbove`/`shortcutMoveWindowToStripBelow` shortcuts.
A window parked in an inactive strip is moved off-screen rather than minimized, so the strip transition has something to animate, and has `skipTaskbar` toggled while parked so it doesn't clutter the taskbar.
Activating such a window (from the taskbar, Alt-Tab, a notification) pages `StripStack` to the strip that owns it before delegating to that strip's `Strip`, extending the "every focus change triggers a reveal" model from [Focus Model](#focus-model) up one level.
KWin's Alt-Tab switcher and Overview/Present Windows are not affected by `skipTaskbar`, though, so a window parked in an inactive strip can still show up there, positioned off-screen — a known, accepted limitation rather than an oversight.
Each `StripStack` also keeps its free-floating windows in a `FloatingRows` (`core/floating-rows.ts`): a row and a resting rect per window. They are parked, shown and slid with their row, never scrolled sideways, and keep a row from being pruned.
See [`docs/agents/specs/2026-09-01-row-navigation-design.md`](agents/specs/2026-09-01-row-navigation-design.md) for the original design, including the vertical coordinate math, and [`docs/agents/specs/2026-09-02-symmetric-row-stack-design.md`](agents/specs/2026-09-02-symmetric-row-stack-design.md) for how the strip-0 boundary was later removed.

### Minimap

`buildMinimapSnapshot` ([`drift/src/ui/minimap.ts`](../drift/src/ui/minimap.ts)) is a pure, KWin-free function mirroring `debug/snapshot.ts`'s role: it reads the active strip's `Grid`/`Viewport`/`ColumnRegistry` and produces a plain `MinimapSnapshot` (columns, their tiles, and the current viewport rect). `MinimapOverlay` ([`drift/src/kwin/minimap-overlay.ts`](../drift/src/kwin/minimap-overlay.ts)) is the only piece that touches KWin: it builds a `PlasmaCore.Dialog` via `Qt.createQmlObject`, renders the snapshot as proportionally-sized column rectangles with icons or live `WindowThumbnail`s, and manages the auto-hide timer. It is shown by `Controller.focusAndShowMinimap`, which wraps every focus/move/strip shortcut so any of them (re)triggers the overlay. See [`docs/agents/specs/2026-09-01-minimap-design.md`](agents/specs/2026-09-01-minimap-design.md).

### Focus-Flash Overlay

`FocusFlashOverlay` ([`drift/src/kwin/focus-flash-overlay.ts`](../drift/src/kwin/focus-flash-overlay.ts)) is a transparent, click-through `PlasmaCore.Dialog` sized and positioned to exactly match the newly-focused window's frame, with a `ShaderEffect` running the custom SDF fragment shader ([`drift/shaders/focus_glow.frag`](../drift/shaders/focus_glow.frag)) that draws an inward-only glow along its border. Each tick it samples `flashOpacity(elapsedMs, durationMs)` (pure, in [`drift/src/ui/focus-flash.ts`](../drift/src/ui/focus-flash.ts)) against a real clock to fade the glow in and back out. It is shown on every focus change, wired from `workspace-signals.ts`. See [`docs/agents/specs/2026-09-05-focus-flash-highlight-design.md`](agents/specs/2026-09-05-focus-flash-highlight-design.md) for the original design and [`docs/agents/specs/2026-09-05-focus-flash-glow-shader-design.md`](agents/specs/2026-09-05-focus-flash-glow-shader-design.md) for why it's a shader rather than a layered effects stack.

### Undock / Redock

`WindowManager.toggleFloating` ([`drift/src/runtime/window-manager.ts`](../drift/src/runtime/window-manager.ts)) moves a window between two states without any dedicated "floating" model of its own: **undocking** removes it from its strip through the exact same path a real close takes (`Strip.removeWindow`, gap-fill, re-render, reveal-focused), then adds it to its row as a free-floating window; **redocking** re-adds it through the exact same path a brand-new window takes (`singleAssignment()` → `StripManager.addTo()` → `Strip.addWindow()`) and removes it from its row's free-floating windows. `runtime/layering.ts` applies `floatingLayering` to every tiled and free-floating window. The state is small: the `undocked` and `floating` window-id sets in `WindowManager`, one `FloatingRows` per `StripStack`, and the per-window roles in `Layering`; there is no remembered pre-undock position, so undock/redock is deliberately symmetric with close/reopen. See [`docs/agents/specs/2026-09-06-manual-undock-redock-design.md`](agents/specs/2026-09-06-manual-undock-redock-design.md).

## Module Map

| Module | Purpose |
|---|---|
| [`drift/src/core/`](../drift/src/core) | Pure, KWin-free layout model: `Grid`, `Column`, the coordinate math in `coordinates.ts`, the adoption inference in `adoption.ts` (rows, columns and stacks of already-open windows from their geometry), and `window-marks.ts` (the mark set Drift remembers: `skipTaskbar`, `undocked`, `keepBelow`, `keepAbove`), `floating-rows.ts` (the row and resting rect of each free-floating window) and `layering.ts` (which layer flag a window carries). Fully unit-tested. |
| [`drift/src/viewport/`](../drift/src/viewport) | Pure "camera" (`Viewport`) and the timer-driven scroll animation (`Animator`), plus `AxisMotion` (per-column x / per-tile y-height position smoothing) and `SharedTicker` (lets both share one real `Timer`). Fully unit-tested. |
| [`drift/src/kwin/`](../drift/src/kwin) | The only code that touches the live KWin API: `WindowAdapter` (incl. `setKeepAbove`/`setSkipTaskbar`), `WorkspaceAdapter`, `GeometrySync`, `createQmlTimer`, `createLogSink` (`log-sink.ts`) and `createWindowMarks` (`mark-store.ts`), both opening their database through the shared QML `LocalStorage` glue in `local-storage.ts`, `MinimapOverlay`, and `FocusFlashOverlay` (the on-screen overlays). With logging on, the window and workspace adapters log at the KWin boundary through `boundary-log.ts`: `logCall` before every state-changing KWin call (`setFrameGeometry`, `activate`, ...) and `logSignal` before every handled KWin signal reaches Drift; with logging off both return after one boolean check. Thin by design; only `toRealRect`/`toVirtualX`, `GeometrySync`'s echo tracking, `boundary-log.ts` and the KWin-free `log-store-sink.ts` and `mark-store.ts` are unit-tested. |
| [`drift/src/ui/`](../drift/src/ui) | Pure, KWin-free view-model builders consumed by the `kwin/` overlays: `buildMinimapSnapshot` (minimap.ts) and `flashOpacity` (focus-flash.ts). Fully unit-tested, mirroring `drift/src/debug/`'s role. |
| [`drift/src/input/`](../drift/src/input) | Wires KWin interaction events (drag lifecycle, global shortcuts) to `core`/`viewport` calls, including drag-reorder (`drag.ts`) and drag-to-stack's hover resolution (`drag-hover.ts`). |
| [`drift/src/config/`](../drift/src/config) | Settings defaults and `kwinrc` config loading. |
| [`drift/src/runtime/`](../drift/src/runtime) | Orchestration layer that composes the pure modules and adapters: `Controller` (root), `Strip` (one strip = `Grid` + `Viewport` + `Animator` + `ColumnRegistry`), `StripStack` (one or more strips of `Strip`s, see [Strips](#strips)), `StripManager` (one `StripStack` per activity+desktop, see [Activities and Virtual Desktops](#activities-and-virtual-desktops)), `WindowManager` (routes/reassigns windows to stacks), `Layering` in `layering.ts` (applies and marks the layer flags), and `adopt-windows` (adopts the windows already open when Drift starts). Also holds the extracted `window-events` handlers and `workspace-signals` registration. |
| [`drift/src/utils/`](../drift/src/utils) | Small cross-cutting helpers: `SignalManager`, which tracks adapter disconnect thunks and tears them all down in one call. |
| [`drift/src/debug/`](../drift/src/debug) | Tiling-state model for the REQ-7 snapshots in the diagnostic log (`buildRowSnapshot`; formatted by `formatSnapshot`), and `log-format.ts`, the pure entry formatter shared by the boundary log and runtime code (window identity `win=<id> class=<resourceClass> title="<caption>"`, rects, `key=value` fields). `drift/src/debug.ts` is the single diagnostic log channel; entries go to an injected sink. With logging on, `kwin/log-sink.ts` and `kwin/log-store-sink.ts` store them in a LocalStorage database (WAL, one transaction per entry, newest 10 MB kept), and `drift/bin/export-log.py` prints them. |
| [`drift/src/main.ts`](../drift/src/main.ts) | Entry points called by the QML host. `init` reads settings, calls `startLog`, then constructs and starts the `Controller`; `shutdown` stops it when KWin unloads or disables the script. Contains no other logic. |

Design principle: `core/` and `viewport/` never import from `kwin/`.
All KWin API access is isolated to `kwin/`, so the layout and animation logic can be unit-tested without a running compositor.
The `runtime/` layer is where the whole application is composed: it draws on the `kwin/` adapters and the `input/` bindings, which `core/` and `viewport/` never do.

Drift remembers the window properties it sets that outlive it.
`StripStack` records `skipTaskbar` on the windows of a row it parks and clears it on the row it shows, `WindowManager` records `undocked` when the user undocks a window and clears it on redock, and `Layering` records `keepBelow` and `keepAbove` when it sets them and clears only flags it marked.
A window's marks are dropped when it closes; windows floated by a rule are not marked.
`kwin/mark-store.ts` keeps the marks in memory and writes each effective change to the LocalStorage database `drift-marks`, separate from the diagnostic log; a row switch writes in one transaction.
If the database cannot be opened or read, Drift starts with no marks and keeps them in memory only; failed writes are logged and retried, and after three failures in a row the store stops writing for the session.
Window ids are the string form of KWin's `internalId` (`WindowAdapter.id`).

When Drift starts, `runtime/adopt-windows.ts` adopts the windows that are already open, before any workspace signal is connected.
It clears `skipTaskbar` on windows marked `skipTaskbar` and drops the marks of windows that no longer exist.
Windows marked `undocked`, rule-floated windows and untileable floatable windows are adopted as free-floating windows into the row band of their frame centre; an undock-marked window that is no longer tileable is adopted as floating if it is floatable, and its undock mark is dropped.
Layer flags that Drift marked on windows that got no role are cleared.
The remaining tileable windows are grouped into rows, columns and stacks from their geometry (`core/adoption.ts`, measured against the unmargined working area that also spaces the rows).
`StripManager.adopt`, `StripStack.adopt` and `Strip.adoptColumns` build them in one pass, with rule widths applied and the rule alignment of each row's focused column.
The active window keeps focus and its row becomes active; Drift activates no window.
Each row renders once without animation through `GeometrySync.applyIfMoved`, so a window already in place gets no geometry write.
A failure is logged, and Drift keeps tiling windows opened afterwards.

## Data Flow

The following walks through a focus-shortcut press, the most representative end-to-end flow.

```mermaid
sequenceDiagram
    participant User
    participant Shortcuts as input/shortcuts
    participant Grid as core/Grid
    participant Viewport as viewport/Viewport
    participant Animator as viewport/Animator
    participant GeometrySync as kwin/GeometrySync
    participant Window as KWin Window

    User->>Shortcuts: Meta+D (focusRight)
    Shortcuts->>Grid: focusRight()
    Grid-->>Shortcuts: newly focused column
    Shortcuts->>Viewport: offsetToReveal(rect.x, rect.width)
    Viewport-->>Shortcuts: target offset
    Shortcuts->>Animator: animate(current, target, duration)
    loop every ANIMATION_TICK_MS
        Animator->>Viewport: scrollTo(offset)
        Animator->>GeometrySync: apply(window, columnRect, offset) for each column
        GeometrySync->>Window: setFrameGeometry(realRect)
    end
```

Each tick, `Strip`'s `render()` recomputes every tiled window's real geometry from its column's virtual rect and the current viewport offset (`GeometrySync.apply`, which calls `toRealRect`), and writes it via `WindowAdapter.setFrameGeometry`.
The same `render()`/`revealFocused()` pair runs after a window is added, removed, or resized, and after drag-reorder — so all layout changes funnel through one path from virtual coordinates to real screen geometry.
`GeometrySync` also records what it last wrote per window (`isEcho`), so `window-events.ts` can distinguish a `frameGeometryChanged` signal caused by Drift's own write from one caused by the user interactively resizing a window.

## Script Stop

When KWin unloads or disables the script, it destroys the QML root, whose `Component.onDestruction` calls `shutdown`.
`Controller.stop` disconnects the workspace signals, the logging-only window signals and the shortcuts first, so no handler runs against a half-stopped instance.
It then disconnects every per-window subscription, stops and destroys the QML timers, and destroys the overlays.
It moves no window and changes no window mark, so the next start adopts the windows as they are.
Connections made from JavaScript to objects that outlive the script, such as `Workspace` and windows, survive the script unless they are disconnected, which is why every adapter subscription returns a disconnect function.
Shortcut names stay registered with the global shortcut service; a later instance registers the same names and only it reacts.
