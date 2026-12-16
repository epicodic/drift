# Glossary

Concepts used across Drift's source, docs, and build tooling, with a short description and a source pointer where useful.

## Scrollable Tiling Model

- **Scrollable tiling** — a layout model where windows sit in columns on an infinite horizontal strip and the viewport scrolls sideways instead of reflowing a fixed grid, popularized by [niri](https://github.com/YaLTeR/niri).
- **Strip** — the virtual, unbounded horizontal sequence of columns managed by one `Grid`/`Viewport`/`Animator`/`GeometrySync`/`ColumnRegistry` combination; a `StripStack` holds one or more strips, addressed by an integer index that can be positive, negative, or zero (see the `Strip` entry under Runtime & Orchestration for the implementing class).
- **Column** — one tiled window's slot in the strip, ordered left to right, always spanning the full usable screen height.
- **Tile** — one window within a column's vertical stack; a column can hold an ordered list of tiles stacked vertically, each with its own height.
- **Absorb** (`Meta+I`) — pulls the column to the right into the focused column's stack as a new tile.
- **Expel** (`Meta+O`) — pops the focused tile back out into its own column to the right, matching PaperWM's model.
- **Activity / virtual desktop** — Plasma workspace dimensions; each `(activity, virtual desktop)` pair gets its own independent `StripStack`, so unrelated workspaces never affect each other's layout.
- **Align-cycle** — a shortcut that steps the already-focused column through three viewport positions: flush left, centered, flush right.
- **Drag-reorder** — dragging a window's edge past `reorderThresholdFraction` of the way across a neighbor swaps their column order live, with the displaced column sliding into place.
- **Drag-to-stack** — the mouse equivalent of absorb/expel: dragging a window whose own top-left corner lands in another tile's (same column or a neighbor's) top or bottom quarter live-previews it landing above or below there, once the target holds steady past the stack dwell (see `resolveStackTarget` under Input Handling, and [`docs/agents/specs/2026-09-07-drag-reorder-stack-refinement-design.md`](agents/specs/2026-09-07-drag-reorder-stack-refinement-design.md)).
- **Neighbor push** — resizing a column's width shifts every column to its right without resizing them, growing or shrinking the strip's total virtual width.
- **Undock / Redock** (`Meta+Space`, `toggleFloating`) — pulls a single window out of its strip into a free-floating window of its row, or puts a floating window back into the strip for its current activity+desktop; symmetric with close/reopen, no remembered position (see [`docs/agents/specs/2026-09-06-manual-undock-redock-design.md`](agents/specs/2026-09-06-manual-undock-redock-design.md)).
- **Free-floating window** — a window Drift does not tile (undocked, rule-floated, or an untileable dialog/utility window without a parent); it belongs to one row and slides with it ([`drift/src/core/floating-rows.ts`](../drift/src/core/floating-rows.ts)).
- **`floatingLayering`** — the setting that keeps tiled windows below (`tiledKeepBelow`, default) or free-floating windows above (`floatingKeepAbove`) ([`drift/src/runtime/layering.ts`](../drift/src/runtime/layering.ts)).
- **Focus model** — exactly one column is focused at a time, tracked by the grid as a column id; every focus change triggers a reveal.
- **Reveal** (`revealFocused`) — scrolling the viewport to the minimal offset that brings the focused column fully into view.

## Layout & Coordinates

- **Virtual coordinate system** — Drift's own 1D horizontal coordinate space for column layout, independent of screen pixels.
- **Grid** — the pure layout model: column order, width, and focus, with no notion of what is currently visible ([`drift/src/core/grid.ts`](../drift/src/core/grid.ts)).
- **Origin (`originX`)** — the virtual x of the strip's leftmost column's left edge; can go negative after a left-edge resize.
- **`columnRect` / `virtualWidth`** — pure derivations that turn column widths and gap into virtual rects and the strip's total extent ([`drift/src/core/coordinates.ts`](../drift/src/core/coordinates.ts)).
- **Resize edge** — whether a width change came from the left or right edge of a window, determined by comparing the old and new rect's `x` (`resizedEdge`).
- **Echo** — a `frameGeometryChanged` event caused by Drift's own write, distinguished via `GeometrySync.isEcho` so it is not mistaken for a user-driven resize.
- **Gap** — the fixed spacing kept between adjacent columns in the strip.

## Runtime & Orchestration

- **Controller** — the root runtime object that composes the whole application ([`drift/src/runtime/controller.ts`](../drift/src/runtime/controller.ts)).
- **Strip** — one strip: `Grid` + `Viewport` + `Animator` + `GeometrySync` + `ColumnRegistry` ([`drift/src/runtime/strip.ts`](../drift/src/runtime/strip.ts)).
- **StripStack** — one or more strips for a given activity+desktop; owns strip creation/pruning and the active strip index ([`drift/src/runtime/strip-stack.ts`](../drift/src/runtime/strip-stack.ts)).
- **StripManager** — creates and prunes one `StripStack` per activity+desktop pair ([`drift/src/runtime/strip-manager.ts`](../drift/src/runtime/strip-manager.ts)).
- **WindowManager** — routes and reassigns each window to the `StripStack` for its current activity+desktop ([`drift/src/runtime/window-manager.ts`](../drift/src/runtime/window-manager.ts)).
- **ColumnRegistry** — maps `(columnId, tileId)` pairs to the live `WindowAdapter` tiled there ([`drift/src/runtime/column-registry.ts`](../drift/src/runtime/column-registry.ts)).
- **window-events** — handlers for KWin window signals (geometry changed, minimized, fullscreen) that dispatch into the grid/viewport ([`drift/src/runtime/window-events.ts`](../drift/src/runtime/window-events.ts)).
- **workspace-signals** — registers workspace-level KWin signal listeners such as `windowAdded`/`windowRemoved`/`windowActivated` ([`drift/src/runtime/workspace-signals.ts`](../drift/src/runtime/workspace-signals.ts)).

## Viewport & Animation

- **Viewport** — a pure "camera": tracks the current scroll offset and visible/content width, never the layout itself ([`drift/src/viewport/viewport.ts`](../drift/src/viewport/viewport.ts)).
- **`offsetToReveal`** — computes the minimal scroll offset that brings a given rect fully into view.
- **Animator / Animation** — drives an eased, clock-driven interpolation from a current offset to a target offset ([`drift/src/viewport/animator.ts`](../drift/src/viewport/animator.ts)).
- **`easeOutCubic`** — the default easing function: a fast start with a gentle settle.
- **AxisMotion** — animates a value (a column's real x, or a tile's real y/height) from wherever it currently sits to its new logical value whenever the layout changes for a reason other than the user actively dragging or resizing it; `Strip` owns three independent instances, keyed by column id (x) or window id (y, height) ([`drift/src/viewport/axis-motion.ts`](../drift/src/viewport/axis-motion.ts)).
- **SharedTicker** — hands out independent `Timer`-shaped handles that share one real timer, so the camera pan and per-column/per-tile motions can tick independently ([`drift/src/viewport/shared-ticker.ts`](../drift/src/viewport/shared-ticker.ts)).
- **EdgeDwell** — detects the pointer held past a screen edge (or other identified zone) for a dwell period and fires once, used for strip-flip during cross-strip drag and for drag-to-stack ([`drift/src/viewport/edge-dwell.ts`](../drift/src/viewport/edge-dwell.ts)).
- **`alignOffsets` / `nextAlignStep`** — computes the three align-cycle candidate offsets and steps between them ([`drift/src/viewport/align-cycle.ts`](../drift/src/viewport/align-cycle.ts)).

## Input Handling

- **Shortcuts** — global keybindings wired to grid/viewport actions via a QML `ShortcutHandler` ([`drift/src/input/shortcuts.ts`](../drift/src/input/shortcuts.ts)).
- **Drag reorder** (`registerDragReorder`) — converts a dragged window's own edges to virtual x and asks `Grid.insertionIndexForEdges` whether it should swap with a neighbor past `reorderThresholdFraction` ([`drift/src/input/drag.ts`](../drift/src/input/drag.ts)).
- **Stack hover** (`resolveStackTarget`) — pure geometry that picks which candidate tile (same-column sibling or neighbor's tile) a drag is aimed at, and above/below it, from horizontal rect overlap and a band on the dragged window's own top-left corner ([`drift/src/input/drag-hover.ts`](../drift/src/input/drag-hover.ts)).

## KWin & Plasma Integration

- **KWin script** — the plain KWin scripting mechanism Drift runs as, alongside the compositor rather than replacing it.
- **declarativescript** — the KWin script type (`X-Plasma-API`) that hosts the script's logic inside a QML root, giving access to `Timer`/`ShortcutHandler`/`PlasmaCore.Dialog`.
- **WindowAdapter** — the only code that wraps a live KWin `Window` ([`drift/src/kwin/window-adapter.ts`](../drift/src/kwin/window-adapter.ts)).
- **WorkspaceAdapter** — wraps the live KWin `Workspace` global ([`drift/src/kwin/workspace-adapter.ts`](../drift/src/kwin/workspace-adapter.ts)).
- **GeometrySync** — converts virtual rects to real screen geometry and writes them via `WindowAdapter`, tracking echoes ([`drift/src/kwin/geometry-sync.ts`](../drift/src/kwin/geometry-sync.ts)).
- **`toRealRect` / `toVirtualX`** — pure conversions between virtual layout coordinates and real screen coordinates.
- **`qmlBase` / `QmlObject`** — the QML root `Item` exposed to the bundle's JS, used as the parent for dynamically created QML objects (`Timer`, `ShortcutHandler`, `Dialog`).
- **Timer** — a QML `Timer` wrapped behind a small interface, since KWin's `QJSEngine` has no native `setTimeout`/`setInterval`.

## Debugging & UI

- **Diagnostic log** — the stored sequence of log entries; replaces the removed debug console.
- **Minimap** — an overview visualization of all columns, tiles, strips, and the current viewport ([`drift/src/ui/minimap.ts`](../drift/src/ui/minimap.ts), [`drift/src/kwin/minimap-overlay.ts`](../drift/src/kwin/minimap-overlay.ts)).
- **Focus-flash** — a brief glow that hugs the newly-focused window's edge on every focus change, driven by a sinusoidal opacity envelope (`flashOpacity` in [`drift/src/ui/focus-flash.ts`](../drift/src/ui/focus-flash.ts)) and rendered by a custom SDF fragment shader ([`drift/src/kwin/focus-flash-overlay.ts`](../drift/src/kwin/focus-flash-overlay.ts), [`drift/shaders/focus_glow.frag`](../drift/shaders/focus_glow.frag)).
- **SDF (signed distance field)** — a shading technique that computes each pixel's distance to a shape's outline rather than sampling/blurring a texture; used by the focus-flash glow so its alpha falls off smoothly from the inside edge without ever blurring (and hue-shifting) actual pixel color.
- **Snapshot** (`buildRowSnapshot`/`formatSnapshot`) — the plain-data model of the tiling state, logged as a single-line REQ-7 snapshot at start, row switch and drag start/end ([`drift/src/debug/snapshot.ts`](../drift/src/debug/snapshot.ts)).
- **Debug sink** — a pluggable output channel for `debug()` log entries ([`drift/src/debug.ts`](../drift/src/debug.ts)).

## Configuration

- **Settings** — the typed configuration object with defaults, loaded from `kwinrc` via `KWin.readConfig` ([`drift/src/config/settings.ts`](../drift/src/config/settings.ts)).
- **KConfigXT** — KDE's declarative config-schema mechanism (`config/main.xml` + `ui/config.ui`) that powers the script's "Configure..." dialog in System Settings.

## Build & Tooling

- **Rollup** — bundles the TypeScript/JavaScript sources into the single plain script (`main.js`) that KWin's `QJSEngine` can load (`rollup.config.mjs`).
- **Vitest** — the test runner for the JavaScript/TypeScript test suite (`make test`).
- **ESLint / Prettier** — JavaScript/TypeScript lint and formatting tools (`make lint`).
- **qmllint** — validates the QML sources as part of `make lint`.
- **kpackagetool6** — installs or upgrades the built script as a KWin script package (`make install`).
- **metadata.json** — the KWin script package manifest: name, API type, main QML file, and minimum Plasma version.

## Related Projects

- **niri** — the Wayland compositor that popularized scrollable tiling; Drift draws on its model without requiring a compositor swap.
- **Karousel** — the other scrollable-tiling KWin script; more mature and keybinding-rich, but lacks multi-monitor/Activities support and needs a companion animation effect.
- **PaperWM** — the GNOME extension whose stacking model (absorb/expel) Drift's vertical tiling matches.
