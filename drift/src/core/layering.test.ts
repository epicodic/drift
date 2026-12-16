import { describe, expect, it } from 'vitest';
import { layerFlags, toFloatingLayering } from './layering';

describe('toFloatingLayering', () => {
    it('maps 1 to floatingKeepAbove and everything else to tiledKeepBelow', () => {
        expect(toFloatingLayering(1)).toBe('floatingKeepAbove');
        expect(toFloatingLayering(0)).toBe('tiledKeepBelow');
        expect(toFloatingLayering(7)).toBe('tiledKeepBelow');
        expect(toFloatingLayering(Number.NaN)).toBe('tiledKeepBelow');
    });
});

describe('layerFlags', () => {
    it('keeps a tiled window below under tiledKeepBelow', () => {
        expect(layerFlags('tiledKeepBelow', 'tiled', false)).toEqual({ keepBelow: true, keepAbove: false });
    });

    it('lifts keepBelow from a fullscreen or maximized tiled window', () => {
        expect(layerFlags('tiledKeepBelow', 'tiled', true)).toEqual({ keepBelow: false, keepAbove: false });
    });

    it('leaves a floating window in the normal layer under tiledKeepBelow', () => {
        expect(layerFlags('tiledKeepBelow', 'floating', false)).toEqual({ keepBelow: false, keepAbove: false });
    });

    it('keeps a floating window above under floatingKeepAbove', () => {
        expect(layerFlags('floatingKeepAbove', 'floating', false)).toEqual({ keepBelow: false, keepAbove: true });
    });

    it('leaves a tiled window in the normal layer under floatingKeepAbove', () => {
        expect(layerFlags('floatingKeepAbove', 'tiled', false)).toEqual({ keepBelow: false, keepAbove: false });
    });
});
