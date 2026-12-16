import { describe, expect, it } from 'vitest';
import { DEFAULT_WINDOW_RULES } from '../core/default-window-rules';
import { DEFAULT_SETTINGS } from './settings';
import { SETTINGS_DEFINITIONS } from './settings-definitions';

describe('DEFAULT_SETTINGS', () => {
    it('uses Meta+Left and Meta+Right to focus the previous and next columns', () => {
        expect(DEFAULT_SETTINGS.shortcutFocusLeft).toBe('Meta+Left');
        expect(DEFAULT_SETTINGS.shortcutFocusRight).toBe('Meta+Right');
    });

    it('auto-hides the minimap after 1200ms by default', () => {
        expect(DEFAULT_SETTINGS.minimapAutoHideMs).toBe(1200);
    });

    it('shows minimap thumbnails by default', () => {
        expect(DEFAULT_SETTINGS.minimapShowThumbnails).toBe(true);
    });

    it('defaults the strip-drag dwell to 400ms', () => {
        expect(DEFAULT_SETTINGS.stripDragDwellMs).toBe(400);
    });

    it('defaults the column-stack drag dwell to 200ms', () => {
        expect(DEFAULT_SETTINGS.columnDragDwellMs).toBe(200);
    });

    it('defaults the reorder threshold fraction to 0.85 (near-final-position, not center-crossing)', () => {
        expect(DEFAULT_SETTINGS.reorderThresholdFraction).toBe(0.85);
    });

    it('defaults the stack overlap fraction to 0.5', () => {
        expect(DEFAULT_SETTINGS.stackOverlapFraction).toBe(0.5);
    });

    it('defaults dragPanEnabled to true', () => {
        expect(DEFAULT_SETTINGS.dragPanEnabled).toBe(true);
    });

    it('defaults dragPanVerticalTriggerPx to 20', () => {
        expect(DEFAULT_SETTINGS.dragPanVerticalTriggerPx).toBe(20);
    });

    it('defaults dragPanHorizontalTolerancePx to 10', () => {
        expect(DEFAULT_SETTINGS.dragPanHorizontalTolerancePx).toBe(10);
    });

    it('defaults pullIndicatorEnabled to true', () => {
        expect(DEFAULT_SETTINGS.pullIndicatorEnabled).toBe(true);
    });

    it('defaults pullIndicatorOpacity to 0.5, matching focusFlashOpacity', () => {
        expect(DEFAULT_SETTINGS.pullIndicatorOpacity).toBe(0.5);
    });

    it('defaults the strip-drag edge border to 2px', () => {
        expect(DEFAULT_SETTINGS.stripDragEdgeBorderPx).toBe(2);
    });

    it('uses Meta+Page_Up and Meta+Page_Down to page to the strip above/below', () => {
        expect(DEFAULT_SETTINGS.shortcutStripUp).toBe('Meta+Page_Up');
        expect(DEFAULT_SETTINGS.shortcutStripDown).toBe('Meta+Page_Down');
    });

    it('uses Meta+Ctrl+Page_Up and Meta+Ctrl+Page_Down to move the whole focused column to the strip above/below', () => {
        expect(DEFAULT_SETTINGS.shortcutMoveColumnToStripAbove).toBe('Meta+Ctrl+Page_Up');
        expect(DEFAULT_SETTINGS.shortcutMoveColumnToStripBelow).toBe('Meta+Ctrl+Page_Down');
    });

    it('uses Meta+Home and Meta+End to focus the first/last column', () => {
        expect(DEFAULT_SETTINGS.shortcutFocusFirst).toBe('Meta+Home');
        expect(DEFAULT_SETTINGS.shortcutFocusLast).toBe('Meta+End');
    });

    it('uses Meta+Ctrl+Home and Meta+Ctrl+End to move the focused column to the start/end', () => {
        expect(DEFAULT_SETTINGS.shortcutMoveWindowToStart).toBe('Meta+Ctrl+Home');
        expect(DEFAULT_SETTINGS.shortcutMoveWindowToEnd).toBe('Meta+Ctrl+End');
    });

    it('uses Meta+Alt+Home and Meta+Alt+End to pan the viewport to the start/end', () => {
        expect(DEFAULT_SETTINGS.shortcutViewportShiftToStart).toBe('Meta+Alt+Home');
        expect(DEFAULT_SETTINGS.shortcutViewportShiftToEnd).toBe('Meta+Alt+End');
    });

    it('uses Meta+Plus and Meta+Minus to step the focused column width, defaulting the step to 80px', () => {
        expect(DEFAULT_SETTINGS.shortcutIncreaseColumnWidth).toBe('Meta+Plus');
        expect(DEFAULT_SETTINGS.shortcutDecreaseColumnWidth).toBe('Meta+Minus');
        expect(DEFAULT_SETTINGS.columnWidthStep).toBe(80);
    });

    it('uses Meta+Shift+Plus and Meta+Shift+Minus to step the focused tile height, defaulting the step to 80px', () => {
        expect(DEFAULT_SETTINGS.shortcutIncreaseWindowHeight).toBe('Meta+Shift+Plus');
        expect(DEFAULT_SETTINGS.shortcutDecreaseWindowHeight).toBe('Meta+Shift+Minus');
        expect(DEFAULT_SETTINGS.windowHeightStep).toBe(80);
    });

    it('enables the focus flash by default', () => {
        expect(DEFAULT_SETTINGS.focusFlashEnabled).toBe(true);
    });

    it('defaults the focus flash border width to 4px and blur radius to 24px', () => {
        expect(DEFAULT_SETTINGS.focusFlashBlurRadius).toBe(24);
    });

    it('defaults the focus flash duration to 300ms', () => {
        expect(DEFAULT_SETTINGS.focusFlashDurationMs).toBe(300);
    });

    it('defaults the focus flash peak opacity to 0.5', () => {
        expect(DEFAULT_SETTINGS.focusFlashOpacity).toBe(0.5);
    });

    it('enables strip hints (minimap labels/colors) by default', () => {
        expect(DEFAULT_SETTINGS.stripHintsEnabled).toBe(true);
    });

    it('enables the strip-change OSD by default', () => {
        expect(DEFAULT_SETTINGS.stripOsdEnabled).toBe(true);
    });

    it('defaults the strip OSD duration to 500ms', () => {
        expect(DEFAULT_SETTINGS.stripOsdDurationMs).toBe(500);
    });

    it('defaults the strip OSD arc depth to 60px', () => {
        expect(DEFAULT_SETTINGS.stripOsdDepth).toBe(60);
    });

    it('defaults the strip OSD label size to 10% of the screen height', () => {
        expect(DEFAULT_SETTINGS.stripOsdLabelSizePercent).toBe(10);
    });

    it('defaults the strip OSD peak opacity to 0.5', () => {
        expect(DEFAULT_SETTINGS.stripOsdOpacity).toBe(0.5);
    });

    it('keeps tiled windows below others by default', () => {
        expect(DEFAULT_SETTINGS.floatingLayering).toBe(0);
    });

    it('no longer defines undockKeepAbove', () => {
        expect('undockKeepAbove' in DEFAULT_SETTINGS).toBe(false);
    });

    it('turns diagnostic logging off by default', () => {
        expect(DEFAULT_SETTINGS.loggingEnabled).toBe(false);
    });

    it('declares the logging switch for the generated kcfg', () => {
        expect(SETTINGS_DEFINITIONS).toContainEqual({ name: 'loggingEnabled', type: 'Bool', default: false });
    });

    it('no longer defines the removed debug console setting', () => {
        expect(SETTINGS_DEFINITIONS.map((definition) => definition.name)).not.toContain('debugConsoleEnabled');
    });

    it('uses Meta+Space to toggle floating', () => {
        expect(DEFAULT_SETTINGS.shortcutToggleFloating).toBe('Meta+Space');
    });

    it('defaults window rules to the bundled starter set', () => {
        expect(DEFAULT_SETTINGS.windowRules).toBe(DEFAULT_WINDOW_RULES);
    });

    it('defaults every margin to 8px', () => {
        expect(DEFAULT_SETTINGS.topMargin).toBe(8);
        expect(DEFAULT_SETTINGS.bottomMargin).toBe(8);
        expect(DEFAULT_SETTINGS.leftMargin).toBe(8);
        expect(DEFAULT_SETTINGS.rightMargin).toBe(8);
    });

    it('defaults the horizontal and vertical gaps to 8px', () => {
        expect(DEFAULT_SETTINGS.horizontalGap).toBe(8);
        expect(DEFAULT_SETTINGS.verticalGap).toBe(8);
    });
});
