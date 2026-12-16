import { describe, expect, it } from 'vitest';
import { MarkSet, createMemoryWindowMarks, isWindowMark } from './window-marks';

describe('MarkSet', () => {
    it('reports an add once and nothing on a repeat', () => {
        const set = new MarkSet();
        expect(set.add('{a}', 'skipTaskbar')).toEqual([{ windowId: '{a}', mark: 'skipTaskbar', present: true }]);
        expect(set.add('{a}', 'skipTaskbar')).toEqual([]);
        expect(set.has('{a}', 'skipTaskbar')).toBe(true);
        expect(set.has('{a}', 'undocked')).toBe(false);
    });

    it('reports a remove once and nothing for an absent mark', () => {
        const set = new MarkSet();
        set.add('{a}', 'undocked');
        expect(set.remove('{a}', 'undocked')).toEqual([{ windowId: '{a}', mark: 'undocked', present: false }]);
        expect(set.remove('{a}', 'undocked')).toEqual([]);
        expect(set.remove('{b}', 'skipTaskbar')).toEqual([]);
        expect(set.has('{a}', 'undocked')).toBe(false);
    });

    it('forgets both marks of a window', () => {
        const set = new MarkSet();
        set.add('{a}', 'skipTaskbar');
        set.add('{a}', 'undocked');
        set.add('{b}', 'undocked');
        expect(set.forgetWindow('{a}')).toEqual([
            { windowId: '{a}', mark: 'skipTaskbar', present: false },
            { windowId: '{a}', mark: 'undocked', present: false },
        ]);
        expect(set.forgetWindow('{a}')).toEqual([]);
        expect(set.has('{b}', 'undocked')).toBe(true);
    });

    it('keeps only the given windows', () => {
        const set = new MarkSet();
        set.add('{a}', 'skipTaskbar');
        set.add('{b}', 'undocked');
        set.add('{c}', 'skipTaskbar');
        expect(set.retainOnly(new Set(['{b}']))).toEqual([
            { windowId: '{a}', mark: 'skipTaskbar', present: false },
            { windowId: '{c}', mark: 'skipTaskbar', present: false },
        ]);
        expect(set.windowsWith('skipTaskbar')).toEqual(new Set());
        expect(set.windowsWith('undocked')).toEqual(new Set(['{b}']));
    });

    it('lists the windows that carry a mark', () => {
        const set = new MarkSet();
        set.add('{a}', 'skipTaskbar');
        set.add('{b}', 'skipTaskbar');
        set.add('{b}', 'undocked');
        expect(set.windowsWith('skipTaskbar')).toEqual(new Set(['{a}', '{b}']));
        expect(set.windowsWith('undocked')).toEqual(new Set(['{b}']));
    });
});

describe('createMemoryWindowMarks', () => {
    it('behaves like the mark set and runs a batch at once', () => {
        const marks = createMemoryWindowMarks();
        marks.batch(() => {
            marks.add('{a}', 'skipTaskbar');
            marks.add('{a}', 'undocked');
        });
        expect(marks.has('{a}', 'skipTaskbar')).toBe(true);
        marks.remove('{a}', 'skipTaskbar');
        expect(marks.windowsWith('undocked')).toEqual(new Set(['{a}']));
        marks.forgetWindow('{a}');
        expect(marks.has('{a}', 'undocked')).toBe(false);
        marks.add('{b}', 'undocked');
        marks.retainOnly(new Set());
        expect(marks.has('{b}', 'undocked')).toBe(false);
    });

    it('gives independent instances', () => {
        const first = createMemoryWindowMarks();
        first.add('{a}', 'undocked');
        expect(createMemoryWindowMarks().has('{a}', 'undocked')).toBe(false);
    });
});

describe('isWindowMark', () => {
    it('accepts the layer marks', () => {
        expect(isWindowMark('keepBelow')).toBe(true);
        expect(isWindowMark('keepAbove')).toBe(true);
    });

    it('accepts only known marks', () => {
        expect(isWindowMark('skipTaskbar')).toBe(true);
        expect(isWindowMark('undocked')).toBe(true);
        expect(isWindowMark('pinned')).toBe(false);
        expect(isWindowMark(1)).toBe(false);
    });
});
