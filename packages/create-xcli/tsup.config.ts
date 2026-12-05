import { defineConfig } from 'tsup';

// Two entries, both leaving the framework external: the library, and the
// executable that `npm create xcli` runs. The shebang of the executable is
// added here so that the source file stays plain TypeScript.
export default defineConfig([
  {
    entry: ['src/index.ts'],
    format: ['esm'],
    dts: false,
    clean: true,
    sourcemap: true,
    external: ['@dyyz1993/xcli-core'],
  },
  {
    entry: ['bin/create-xcli.ts'],
    format: ['esm'],
    dts: false,
    clean: false,
    sourcemap: true,
    external: ['@dyyz1993/xcli-core'],
    banner: {
      js: '#!/usr/bin/env node',
    },
  },
]);
