import { describe, expect, it } from 'vitest';
import {
    callMessage,
    formatFields,
    formatList,
    formatRect,
    formatWindow,
    signalMessage,
    windowFields,
} from './log-format';
import type { WindowIdentity } from './log-format';

const KONSOLE: WindowIdentity = { id: '{a1}', resourceClass: 'org.kde.konsole', caption: '~ : zsh' };

describe('formatWindow', () => {
    it('writes id, class and the full quoted title', () => {
        expect(formatWindow(KONSOLE)).toBe('win={a1} class=org.kde.konsole title="~ : zsh"');
    });

    it('writes win=none for no window', () => {
        expect(formatWindow(null)).toBe('win=none');
    });

    it('escapes quotes and newlines so the entry stays one line', () => {
        const win = { id: '{a2}', resourceClass: 'x', caption: 'say "hi"\nthere' };
        expect(formatWindow(win)).toBe('win={a2} class=x title="say \\"hi\\"\\nthere"');
    });

    it('tells apart two windows with equal class and title by id', () => {
        expect(formatWindow({ ...KONSOLE, id: '{b1}' })).not.toBe(formatWindow(KONSOLE));
    });

    it('writes ? for an identity field that throws (deleted window)', () => {
        const win = {
            id: '{a3}',
            resourceClass: 'x',
            get caption(): string {
                throw new Error('deleted');
            },
        };
        expect(formatWindow(win)).toBe('win={a3} class=x title=?');
    });
});

describe('windowFields', () => {
    it('names a related window under a key', () => {
        expect(windowFields('transientFor', KONSOLE)).toEqual({
            transientFor: '{a1}',
            transientForClass: 'org.kde.konsole',
            transientForTitle: '"~ : zsh"',
        });
    });

    it('writes none for no related window', () => {
        expect(windowFields('transientFor', null)).toEqual({ transientFor: 'none' });
    });
});

describe('formatRect, formatList, formatFields', () => {
    it('formats a rect as x,y,width,height', () => {
        expect(formatRect({ x: 1, y: -2, width: 300.5, height: 40 })).toBe('1,-2,300.5,40');
    });

    it('formats a list in brackets', () => {
        expect(formatList(['a', 2])).toBe('[a,2]');
    });

    it('formats fields in insertion order with rects and lists', () => {
        const fields = { rect: { x: 0, y: 0, width: 10, height: 20 }, ids: ['d1', 'd2'], on: true, name: 'DP-1' };
        expect(formatFields(fields)).toBe('rect=0,0,10,20 ids=[d1,d2] on=true name=DP-1');
    });
});

describe('callMessage and signalMessage', () => {
    it('prefixes call entries and puts the window before the fields', () => {
        expect(callMessage('setKeepAbove', KONSOLE, { keepAbove: true })).toBe(
            'call setKeepAbove win={a1} class=org.kde.konsole title="~ : zsh" keepAbove=true',
        );
    });

    it('writes win=none for a null target and omits empty fields', () => {
        expect(callMessage('clearActiveWindow', null)).toBe('call clearActiveWindow win=none');
    });

    it('omits the window part for workspace-level signals', () => {
        expect(signalMessage('currentDesktopChanged', undefined, { desktop: 'd2' })).toBe(
            'signal currentDesktopChanged desktop=d2',
        );
    });
});
