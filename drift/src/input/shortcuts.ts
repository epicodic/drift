// Binds global shortcuts to Drift actions. Under declarativescript there is no
// `registerShortcut` global — each shortcut is a QML `ShortcutHandler` element from
// `org.kde.kwin`, created via `Qt.createQmlObject` parented to the QML root (docs §4).

import type { Settings } from '../config/settings';
import { debug } from '../debug';

export interface ShortcutActions {
    focusLeft(): void;
    focusRight(): void;
    cycleAlignLeft(): void;
    cycleAlignRight(): void;
    shiftViewportLeft(): void;
    shiftViewportRight(): void;
    navigateUp(): void;
    navigateDown(): void;
    moveWindowToStripAbove(): void;
    moveWindowToStripBelow(): void;
    absorbRight(): void;
    expel(): void;
    moveWindowLeft(): void;
    moveWindowRight(): void;
    stripUp(): void;
    stripDown(): void;
    moveColumnToStripAbove(): void;
    moveColumnToStripBelow(): void;
    focusFirst(): void;
    focusLast(): void;
    moveWindowToStart(): void;
    moveWindowToEnd(): void;
    shiftViewportToStart(): void;
    shiftViewportToEnd(): void;
    increaseColumnWidth(): void;
    decreaseColumnWidth(): void;
    increaseWindowHeight(): void;
    decreaseWindowHeight(): void;
    toggleFloating(): void;
}

/** Registers every Drift shortcut; returns a function that releases them all and reports how many it
 * released (zero on later calls). The names stay known to the global shortcut service. */
export function registerShortcuts(parent: QmlObject, settings: Settings, actions: ShortcutActions): () => number {
    const stops: Array<() => void> = [];
    const register = (name: string, text: string, sequence: string, onActivated: () => void): void => {
        stops.push(createShortcut(parent, name, text, sequence, onActivated));
    };
    register('DriftFocusLeft', 'Drift: Focus Column Left', settings.shortcutFocusLeft, actions.focusLeft);
    register('DriftFocusRight', 'Drift: Focus Column Right', settings.shortcutFocusRight, actions.focusRight);
    register(
        'DriftCycleAlignLeft',
        'Drift: Cycle Column Align Left',
        settings.shortcutCycleAlignLeft,
        actions.cycleAlignLeft,
    );
    register(
        'DriftCycleAlignRight',
        'Drift: Cycle Column Align Right',
        settings.shortcutCycleAlignRight,
        actions.cycleAlignRight,
    );
    register(
        'DriftViewportShiftLeft',
        'Drift: Shift Viewport Left',
        settings.shortcutViewportShiftLeft,
        actions.shiftViewportLeft,
    );
    register(
        'DriftViewportShiftRight',
        'Drift: Shift Viewport Right',
        settings.shortcutViewportShiftRight,
        actions.shiftViewportRight,
    );
    register('DriftNavigateUp', 'Drift: Navigate Up', settings.shortcutNavigateUp, actions.navigateUp);
    register('DriftNavigateDown', 'Drift: Navigate Down', settings.shortcutNavigateDown, actions.navigateDown);
    register(
        'DriftMoveWindowToStripAbove',
        'Drift: Move Window To Strip Above',
        settings.shortcutMoveWindowToStripAbove,
        actions.moveWindowToStripAbove,
    );
    register(
        'DriftMoveWindowToStripBelow',
        'Drift: Move Window To Strip Below',
        settings.shortcutMoveWindowToStripBelow,
        actions.moveWindowToStripBelow,
    );
    register('DriftAbsorbRight', 'Drift: Absorb Column Right', settings.shortcutAbsorbRight, actions.absorbRight);
    register('DriftExpel', 'Drift: Expel Focused Tile', settings.shortcutExpel, actions.expel);
    register('DriftMoveWindowLeft', 'Drift: Move Window Left', settings.shortcutMoveWindowLeft, actions.moveWindowLeft);
    register(
        'DriftMoveWindowRight',
        'Drift: Move Window Right',
        settings.shortcutMoveWindowRight,
        actions.moveWindowRight,
    );
    register('DriftStripUp', 'Drift: Strip Up', settings.shortcutStripUp, actions.stripUp);
    register('DriftStripDown', 'Drift: Strip Down', settings.shortcutStripDown, actions.stripDown);
    register(
        'DriftMoveColumnToStripAbove',
        'Drift: Move Column To Strip Above',
        settings.shortcutMoveColumnToStripAbove,
        actions.moveColumnToStripAbove,
    );
    register(
        'DriftMoveColumnToStripBelow',
        'Drift: Move Column To Strip Below',
        settings.shortcutMoveColumnToStripBelow,
        actions.moveColumnToStripBelow,
    );
    register('DriftFocusFirst', 'Drift: Focus First Column', settings.shortcutFocusFirst, actions.focusFirst);
    register('DriftFocusLast', 'Drift: Focus Last Column', settings.shortcutFocusLast, actions.focusLast);
    register(
        'DriftMoveWindowToStart',
        'Drift: Move Window To Start',
        settings.shortcutMoveWindowToStart,
        actions.moveWindowToStart,
    );
    register(
        'DriftMoveWindowToEnd',
        'Drift: Move Window To End',
        settings.shortcutMoveWindowToEnd,
        actions.moveWindowToEnd,
    );
    register(
        'DriftViewportShiftToStart',
        'Drift: Shift Viewport To Start',
        settings.shortcutViewportShiftToStart,
        actions.shiftViewportToStart,
    );
    register(
        'DriftViewportShiftToEnd',
        'Drift: Shift Viewport To End',
        settings.shortcutViewportShiftToEnd,
        actions.shiftViewportToEnd,
    );
    register(
        'DriftIncreaseColumnWidth',
        'Drift: Increase Column Width',
        settings.shortcutIncreaseColumnWidth,
        actions.increaseColumnWidth,
    );
    register(
        'DriftDecreaseColumnWidth',
        'Drift: Decrease Column Width',
        settings.shortcutDecreaseColumnWidth,
        actions.decreaseColumnWidth,
    );
    register(
        'DriftIncreaseWindowHeight',
        'Drift: Increase Window Height',
        settings.shortcutIncreaseWindowHeight,
        actions.increaseWindowHeight,
    );
    register(
        'DriftDecreaseWindowHeight',
        'Drift: Decrease Window Height',
        settings.shortcutDecreaseWindowHeight,
        actions.decreaseWindowHeight,
    );
    register('DriftToggleFloating', 'Drift: Toggle Floating', settings.shortcutToggleFloating, actions.toggleFloating);
    return () => {
        const pending = stops.splice(0);
        pending.forEach((stop) => {
            try {
                stop();
            } catch (error) {
                debug(`shortcut release failed (${String(error)})`);
            }
        });
        return pending.length;
    };
}

/** Creates one global shortcut; returns a function that disconnects and destroys its handler. */
export function createShortcut(
    parent: QmlObject,
    name: string,
    text: string,
    sequence: string,
    onActivated: () => void,
): () => void {
    const qml = `import QtQuick 6.0
import org.kde.kwin 3.0
ShortcutHandler {
    name: ${JSON.stringify(name)}
    text: ${JSON.stringify(text)}
    sequence: ${JSON.stringify(sequence)}
}`;
    const handler = Qt.createQmlObject(qml, parent) as QmlShortcutHandler;
    const onHandlerActivated = (): void => {
        debug(`shortcut activated: ${name}`);
        onActivated();
    };
    handler.activated.connect(onHandlerActivated);
    return () => {
        handler.activated.disconnect(onHandlerActivated);
        handler.destroy();
    };
}
