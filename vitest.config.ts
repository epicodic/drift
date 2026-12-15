import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

const DRIFT_VERSION = (JSON.parse(readFileSync('drift/metadata.json', 'utf8')) as { KPlugin: { Version: string } })
    .KPlugin.Version;

export default defineConfig({
    define: { __DRIFT_VERSION__: JSON.stringify(DRIFT_VERSION) },
    test: {
        include: ['drift/src/**/*.test.ts'],
        environment: 'node',
        passWithNoTests: true,
    },
});
