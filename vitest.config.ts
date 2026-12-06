import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['__tests__/**/*.test.ts', 'packages/*/__tests__/**/*.test.ts'],
    // `__tests__/live/` reaches the public network: `pnpm run test:live`.
    exclude: ['node_modules/**', 'dist/**', '__tests__/live/**'],
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'lcov', 'html'],
      exclude: ['node_modules/', 'dist/', '__tests__/', 'packages/*/__tests__/', '*.config.ts'],
      all: true,
      reportOnFailure: true,
    },
  },
});
