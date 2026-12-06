#!/usr/bin/env node
/**
 * Drives the built package the way a product does, in a plain Node process:
 * from another directory, imported by name, with plugins in a directory of the
 * product's own. Fails loudly when that does not work.
 *
 * The unit tests run the sources under Vitest, where every `.js` a test
 * imports goes through Vite and `require()` does not exist, and nothing there
 * reads `dist/`. This reads `dist/`: a TypeScript plugin, an ESM one, a
 * CommonJS one, a plugins directory whose path has a space and a "#" in it,
 * and a plugin whose dependency the installer installs when asked to (a
 * tarball packed at run time; nothing leaves the machine).
 *
 *    pnpm run build && pnpm run test:artifact
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');
const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));

const entry = join(repo, pkg.exports['.'].import);
if (!existsSync(entry)) {
  console.error(`No build at ${entry}: run the build first.`);
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), 'xcli-artifact-'));
try {
  // The program and the plugins, out of the repository and into a temporary place.
  const kit = join(work, 'smoke');
  cpSync(join(here, 'artifact-smoke'), kit, { recursive: true });

  // The product: a program that imports the framework by name, as a dependency.
  const product = join(work, 'product');
  const link = join(product, 'node_modules', ...pkg.name.split('/'));
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(repo, link, process.platform === 'win32' ? 'junction' : 'dir');
  cpSync(join(kit, 'product.mjs'), join(product, 'run.mjs'));

  // The product's home, with a plugins directory a space and a "#" in its path.
  const home = join(work, 'home');

  const run = spawnSync(process.execPath, [join(product, 'run.mjs')], {
    cwd: product,
    env: {
      ...process.env,
      HOME: home,
      EXPECTED_VERSION: pkg.version,
      PLUGINS_DIR: join(home, 'acme plugins #1'),
      SRC: join(kit, 'plugins'),
      SMOKE_PACKAGE: join(kit, 'dep-package'),
    },
    encoding: 'utf8',
  });
  process.stdout.write(run.stdout);
  process.stderr.write(run.stderr);
  if (run.error) console.error(run.error.message);

  const verdict = run.status === 0 ? 'passed' : 'FAILED';
  console.log(
    `artifact smoke ${verdict} on Node ${process.version} (exit ${run.status}): ${entry}`
  );
  process.exit(run.status ?? 1);
} finally {
  rmSync(work, { recursive: true, force: true });
}
