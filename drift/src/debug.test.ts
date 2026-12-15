import { describe, expect, it } from 'vitest';
import { debug } from './debug';

describe('debug', () => {
    it('accepts any arguments without throwing', () => {
        expect(() => debug('value:', 42, { a: 1 })).not.toThrow();
    });
});
