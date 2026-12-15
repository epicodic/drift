import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DRIFT_VERSION } from './version';

describe('DRIFT_VERSION', () => {
    it('equals the version in metadata.json', () => {
        const metadata = JSON.parse(readFileSync('drift/metadata.json', 'utf8')) as {
            KPlugin: { Version: string };
        };
        expect(DRIFT_VERSION).toBe(metadata.KPlugin.Version);
    });
});
