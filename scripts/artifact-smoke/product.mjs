// The program of a product that depends on the framework by name and keeps
// its plugins in a directory of its own. artifact-smoke.mjs copies this next
// to a link to the built package and runs it in a plain Node process.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import * as framework from '@dyyz1993/xcli-core';

const { Core, PluginInstaller } = framework;
const pluginsDir = process.env.PLUGINS_DIR;
const src = process.env.SRC;

// What the CLI prints is captured, so that each command's output can be read.
const said = [];
const errored = [];
const log = console.log;
const error = console.error;
console.log = (...parts) => said.push(parts.map(String).join(' '));
console.error = (...parts) => errored.push(parts.map(String).join(' '));

let failed = 0;
const check = (label, holds, detail = '') => {
  error(`${holds ? 'PASS' : 'FAIL'}  ${label}${detail ? `  —  ${detail}` : ''}`);
  if (!holds) failed++;
};

try {
  // The version the build carries against the one package.json states: the
  // bundle cannot read the file, so the number is written into the source.
  check(
    'the build carries the version package.json states',
    framework.CORE_VERSION === process.env.EXPECTED_VERSION,
    `build says ${framework.CORE_VERSION}, package.json says ${process.env.EXPECTED_VERSION}`
  );

  const installer = new PluginInstaller({ pluginsDir, productName: 'acme' });
  for (const name of ['ts-plugin', 'esm-plugin', 'cjs-plugin']) {
    await installer.install({ type: 'local', dir: join(src, name) });
  }
  const modules = join(pluginsDir, 'node_modules');
  check(
    'installing links the framework and zod into the plugins directory',
    existsSync(join(modules, 'zod')) && existsSync(join(modules, '@dyyz1993', 'xcli-core')),
    modules
  );

  const core = new Core({
    name: 'acme',
    version: '1.0.0',
    description: 'Acme command line tool',
    configDirName: '.acme-smoke',
    envPrefix: 'ACME_SMOKE',
    pluginDirs: [pluginsDir],
  });
  // What the plugins compare what they imported with: this process's framework.
  globalThis.__running = framework;
  globalThis.__who = {};

  const scanned = await core.loader.scanAndLoad([pluginsDir]);
  check(
    'a TypeScript, an ESM and a CommonJS plugin load from a directory with a space and a "#" in its path',
    scanned.failed.length === 0 && scanned.loaded.length === 3,
    JSON.stringify(scanned.failed.map((f) => f.error))
  );

  for (const form of ['ts', 'esm', 'cjs']) {
    const who = globalThis.__who[form];
    check(
      `the ${form.toUpperCase()} plugin got the running framework, and a working zod`,
      who?.okSame === true && who?.failSame === true && who?.zod === 'function',
      JSON.stringify(who)
    );
  }

  for (const [command, form] of [
    ['ts-hello', 'TypeScript'],
    ['esm-hello', 'ESM'],
    ['cjs-hello', 'CommonJS'],
  ]) {
    said.length = 0;
    const code = await core.run([command, '--name', 'Ada']);
    check(
      `${command} runs`,
      code === 0 && said.join('\n').includes(`Hello from the ${form} plugin, Ada!`),
      `exit ${code}: ${said.join(' | ').slice(0, 160)}`
    );
  }

  // A failure the plugin returns through a runtime import of the framework:
  // the run fails, and it says why, as an error thrown from the handler would.
  said.length = 0;
  errored.length = 0;
  const code = await core.run(['ts-hello', '--name', 'nobody']);
  check(
    "a plugin's fail() fails the run and says why on stderr",
    code === 1 && errored.join('\n').includes('nobody to greet') && !said.join('\n').includes('✅'),
    `exit ${code}; stderr: ${errored.join(' | ').slice(0, 160)}`
  );

  // A plugin with a dependency of its own. The dependency is a package of the
  // kit, packed into a tarball here and now: nothing is fetched. Its
  // postinstall would write a marker file; a correct install runs none of it.
  const marker = join(pluginsDir, '..', 'postinstall-ran');
  // Where the dependency's postinstall would write: npm runs with this process's environment.
  process.env.SMOKE_MARKER = marker;
  const destination = join(pluginsDir, '..', 'packed');
  mkdirSync(destination);
  const packed = spawnSync(
    'npm',
    ['pack', process.env.SMOKE_PACKAGE, '--ignore-scripts', '--pack-destination', destination],
    { encoding: 'utf8', cwd: destination }
  );
  const tarball = join(destination, packed.stdout.trim().split('\n').pop());
  check(
    'the dependency is packed into a tarball',
    packed.status === 0 && existsSync(tarball),
    `${packed.status}; ${packed.stderr.slice(0, 160)}`
  );
  const withDependency = join(src, 'dep-plugin');
  const source = join(pluginsDir, '..', 'dep-plugin-source');
  cpSync(withDependency, source, { recursive: true });
  const pkgOf = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
  writeFileSync(
    join(source, 'package.json'),
    JSON.stringify({ ...pkgOf, dependencies: { 'smoke-pad': `file:${tarball}` } }),
    'utf8'
  );
  said.length = 0;
  // The installer writes the disclosure to its output stream, not the console:
  // this one is captured for the check below.
  const withDeps = new PluginInstaller({
    pluginsDir,
    installDependencies: true,
    io: {
      input: process.stdin,
      output: new Writable({
        write(chunk, _enc, done) {
          said.push(String(chunk));
          done();
        },
      }),
    },
  });
  const dependent = await withDeps.install({ type: 'local', dir: source });
  check(
    'installing with installDependencies puts the dependency into the plugin and records it',
    existsSync(join(dependent.path, 'node_modules', 'smoke-pad', 'package.json')) &&
      dependent.installedDependencies?.[0]?.version === '1.0.0',
    JSON.stringify(dependent.installedDependencies)
  );
  check('lifecycle scripts of the dependency did not run', !existsSync(marker), marker);
  check(
    'the disclosure says what came in and that the report did not read it',
    said
      .join('\n')
      .includes('their code runs with the plugin; the access report does not read them'),
    said.join(' | ').slice(0, 160)
  );
  await core.loader.loadPlugin(dependent.path);
  said.length = 0;
  const depCode = await core.run(['dep-hello']);
  check(
    'the command of the plugin runs code from its dependency',
    depCode === 0 && said.join('\n').includes('....Hello from the plugin with a dependency'),
    `exit ${depCode}: ${said.join(' | ').slice(0, 160)}`
  );
} finally {
  console.log = log;
  console.error = error;
}

error(failed ? `${failed} check(s) failed` : 'every check passed');
process.exit(failed ? 1 : 0);
