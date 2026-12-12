import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@aurora-x4/contracts': src('./packages/contracts/src/index.ts'),
      '@aurora-x4/save-reader': src('./packages/save-reader/src/index.ts'),
      '@aurora-x4/log-ingest': src('./packages/log-ingest/src/index.ts'),
    },
  },
  test: {
    include: ['apps/*/test/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
    testTimeout: 60_000,
    pool: 'forks',
    execArgv: ['--expose-gc'],
  },
});
