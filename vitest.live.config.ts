import { defineConfig } from 'vitest/config';

/**
 * The installer against the public network: `__tests__/live/`. Kept apart
 * from `vitest.config.ts`, so that `pnpm run test` stays hermetic — these
 * reach GitHub, the npm registry and jsDelivr, and take minutes. CI runs them
 * in their own job on every pull request.
 */
export default defineConfig({
  test: {
    include: ['__tests__/live/**/*.test.ts'],
    testTimeout: 180_000,
    hookTimeout: 60_000,
    // One network case at a time.
    fileParallelism: false,
  },
});
