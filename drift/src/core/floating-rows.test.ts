import { describe, expect, it } from 'vitest';
import { FloatingRows, placedRect } from './floating-rows';

const RECT = { x: 10, y: 20, width: 300, height: 200 };

describe('FloatingRows', () => {
    it('assigns a window to a row with a resting rect', () => {
        const rows = new FloatingRows();

        rows.assign('w', 2, RECT);

        expect(rows.stripOf('w')).toBe(2);
        expect(rows.resting('w')).toEqual(RECT);
        expect(rows.idsIn(2)).toEqual(['w']);
        expect(rows.size()).toBe(1);
    });

    it('returns null and empty lists for unknown windows and rows', () => {
        const rows = new FloatingRows();

        expect(rows.stripOf('x')).toBeNull();
        expect(rows.resting('x')).toBeNull();
        expect(rows.idsIn(0)).toEqual([]);
    });

    it('moves a window to another row and keeps its resting rect', () => {
        const rows = new FloatingRows();
        rows.assign('w', 0, RECT);

        rows.moveTo('w', -1);

        expect(rows.idsIn(0)).toEqual([]);
        expect(rows.idsIn(-1)).toEqual(['w']);
        expect(rows.resting('w')).toEqual(RECT);
    });

    it('updates the resting rect', () => {
        const rows = new FloatingRows();
        rows.assign('w', 0, RECT);
        const moved = { x: 50, y: 60, width: 300, height: 200 };

        rows.setResting('w', moved);

        expect(rows.resting('w')).toEqual(moved);
    });

    it('ignores moveTo and setResting for an unknown window', () => {
        const rows = new FloatingRows();

        rows.moveTo('x', 1);
        rows.setResting('x', RECT);

        expect(rows.size()).toBe(0);
    });

    it('removes a window and reports whether it was there', () => {
        const rows = new FloatingRows();
        rows.assign('w', 0, RECT);

        expect(rows.remove('w')).toBe(true);
        expect(rows.remove('w')).toBe(false);
        expect(rows.size()).toBe(0);
    });
});

describe('placedRect', () => {
    it('subtracts the vertical offset like GeometrySync', () => {
        expect(placedRect(RECT, -1000)).toEqual({ x: 10, y: 1020, width: 300, height: 200 });
        expect(placedRect(RECT, 0)).toEqual(RECT);
    });
});
