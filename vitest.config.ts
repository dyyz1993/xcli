import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['__tests__/**/*.test.ts', 'packages/*/__tests__/**/*.test.ts'],
    exclude: ['node_modules/**', 'dist/**'],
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
