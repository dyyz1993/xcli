import { defineConfig } from 'tsup';

// The base config this package used to import lived in the mpage repo root;
// inlined so this repo stands on its own. NO_DTS=1 skips declaration output.
const noDts = !!process.env.NO_DTS;

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  dts: noDts ? false : { resolve: false },
  clean: true,
  sourcemap: true,
  external: ['jiti', 'zod'],
});
