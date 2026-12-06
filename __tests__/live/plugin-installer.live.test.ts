/**
 * The installer against the public network: GitHub over https, the npm
 * registry, a public CDN (jsDelivr), and a tarball behind a redirect.
 *
 * `__tests__/plugin/installer/e2e.test.ts` runs the real git and npm programs
 * against a repository and servers in a temporary folder; nothing there
 * leaves the machine. This file does. Every address below is public and
 * belongs to somebody else, so when one of them moves the failure names it.
 *
 * Nothing here is executed from what was fetched by the installer: it copies
 * files and reads source, and what gets installed is not a plugin for this
 * framework — the point is getting the files. The exception is the
 * `installDependencies` case at the end: there a plugin of this file
 * imports minimist from the registry, and only minimist runs.
 *
 * Run by hand with `pnpm run test:live`. A case that cannot reach the network
 * fails; nothing is skipped, so a green run means every public thing answered.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { PassThrough, Writable } from 'node:stream';
import * as api from '../../src/index.js';
import type { PluginInstaller } from '../../src/index.js';

const REGISTRY = 'https://registry.npmjs.org';

const EXPRESS_COMMIT = 'cf6722bf89a86905281d9160b6482e08166b5ef0';

/** A plugin that registers one command, which returns what minimist made of its arguments. */
const NEEDS_MINIMIST = [
  "import minimist from 'minimist';",
  'export default function (cli) {',
  "  cli.createSite({ name: 'needs' }).command('parse', {",
  "    description: 'Parse',",
  "    handler: async (args) => ({ success: true, data: minimist(args), message: '', tips: [] }),",
  '  });',
  '}',
  '',
].join('\n');

/** Loads that plugin in a plain Node process and runs its command with arguments minimist sorts. */
const RUN_NEEDS_MINIMIST = [
  "const { pathToFileURL } = await import('node:url');",
  'let command;',
  'const cli = { createSite: () => ({ command: (_name, definition) => { command = definition; } }) };',
  "const plugin = await import(pathToFileURL(process.argv[1] + '/index.js').href);",
  'await plugin.default(cli);',
  "const result = await command.handler(['zzz', '-x', '--bool'], {});",
  'console.log(JSON.stringify({',
  '  args: result.data._,',
  '  bool: result.data.bool,',
  "  hasX: 'x' in result.data,",
  '}));',
  '',
].join('\n');

/** What the registry says about minimist 1.2.8's tarball. */
const MINIMIST_INTEGRITY =
  'sha512-2yyAR8qBkN3YuheJanUpWC5U3bb5osDywNB8RzDVlDwDHbocAJveqqj1u8+SVD7jkWT4yvsHCpWqqWqAxb0zCA==';

/** Streams nobody is at: no TTY, so the gate can only refuse or take `yes`. */
function quiet(): api.InstallIo {
  const output = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  }) as Writable & { isTTY?: boolean };
  return { input: new PassThrough(), output };
}

/** What an install threw, without unwinding the test. */
async function failure(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  return (await promise.catch((error: unknown) => error)) as Error & { code?: string };
}

describe.sequential('the installer against the public network', () => {
  let work: string;
  let pluginsDir: string;
  let installer: PluginInstaller;
  let serial = 0;

  /** The tests use; `beforeEach` has run by the time any of them does. */
  const target = (): PluginInstaller => installer;
  /** Plugins and the manifest; nothing, before the first install. */
  const plugins = (): string[] => (existsSync(pluginsDir) ? readdirSync(pluginsDir).sort() : []);

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'xcli-installer-live-'));
  }, 60_000);

  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  beforeEach(() => {
    // A fresh plugins directory per case, so nothing carries over.
    pluginsDir = join(work, `plugins-${serial++}`);
    installer = new api.PluginInstaller({ pluginsDir, productName: 'acme', io: quiet() });
  });

  // ---- git: public GitHub ----

  it('git: github:owner/repo@tag on GitHub, as a shorthand string', async () => {
    const source = 'github:expressjs/express@v5.3.0';
    const plugin = await target().install(source, { yes: true });

    expect(plugin.name, `${source}: name`).toBe('express');
    expect(plugin.resolved.version, `${source}: version`).toBe('5.3.0');
    expect(plugin.resolved.commit, `${source}: resolved.commit`).toBe(EXPRESS_COMMIT);
    expect(plugin.resolved.ref, `${source}: resolved.ref`).toBe('v5.3.0');
    expect(existsSync(join(plugin.path, 'index.js')), `${source}: index.js`).toBe(true);
  }, 180_000);

  it('git: the same repository, pinned to a commit written as data', async () => {
    const source = {
      type: 'git',
      url: 'https://github.com/expressjs/express',
      ref: EXPRESS_COMMIT,
    };
    const plugin = await target().install(source, { yes: true });

    expect(plugin.resolved.commit, `${source.url} at ${EXPRESS_COMMIT}: resolved.commit`).toBe(
      EXPRESS_COMMIT
    );
  }, 180_000);

  it('git: an address copied from GitHub\u2019s web interface takes only that directory', async () => {
    const source =
      'https://github.com/istanbuljs/istanbuljs/tree/main/packages/istanbul-lib-coverage';
    const plugin = await target().install(source, { yes: true });

    expect(plugin.name, `${source}: name`).toBe('istanbul-lib-coverage');
    expect(existsSync(join(plugin.path, 'index.js')), `${source}: index.js`).toBe(true);
    expect(existsSync(join(plugin.path, 'packages')), `${source}: packages is not copied`).toBe(
      false
    );
  }, 180_000);

  it('git: inspect lists the plugins a repository on GitHub holds', async () => {
    const source = 'github:istanbuljs/istanbuljs';
    const seen = await target().inspect(source);
    const subdirs = seen.candidates.map((candidate) => candidate.subdir);

    expect(subdirs, `${source}: candidates hold packages/istanbul-lib-coverage`).toContain(
      'packages/istanbul-lib-coverage'
    );
    const others = subdirs.filter((subdir) => subdir.startsWith('packages/'));
    expect(others.length, `${source}: more than one candidate under packages/`).toBeGreaterThan(1);
  }, 180_000);

  it('git: a repository that holds plugins but is none itself is refused, naming them', async () => {
    const source = 'github:istanbuljs/istanbuljs';
    const refused = await failure(target().install(source, { yes: true }));

    expect(refused, `${source}: error`).toBeInstanceOf(api.PluginInvalidError);
    expect(refused.code, `${source}: code`).toBe('PLUGIN_INVALID');
    expect(refused.message, `${source}: message`).toContain('packages/istanbul-lib-coverage');
    expect(plugins(), `${source}: nothing lands`).toEqual([]);
  }, 180_000);

  it('git: installAll takes every plugin of a repository on GitHub, from one fetch', async () => {
    const source = 'github:istanbuljs/istanbuljs';
    const all = await target().installAll(source, { yes: true });

    // Not the exact list: the repository holds what it holds on the day.
    expect(all.length, `${source}: plugins installed`).toBeGreaterThanOrEqual(2);
    expect((await target().list()).length, `${source}: the manifest holds them all`).toBe(
      all.length
    );
    const commits = new Set(all.map((plugin) => plugin.resolved.commit));
    expect(commits.size, `${source}: one commit for all`).toBe(1);
    expect([...commits][0], `${source}: the commit`).toMatch(/^[0-9a-f]{40}$/);
  }, 180_000);

  it('git: an installed plugin from GitHub is updated and removed by name', async () => {
    const source = 'github:expressjs/express@v5.3.0';
    await target().install(source, { yes: true });

    const update = await target().update('express', { yes: true });
    expect(update.changed, `${source}: update finds nothing new`).toBe(false);

    await target().uninstall('express');
    expect(await target().list(), `${source}: after uninstall`).toEqual([]);
  }, 180_000);

  // ---- npm: the public registry ----

  it('npm: a package at a version from registry.npmjs.org, with its integrity', async () => {
    const source = { type: 'npm', spec: 'minimist@1.2.8', registry: REGISTRY };
    const plugin = await target().install(source, { yes: true });

    expect(plugin.name, `${REGISTRY} minimist@1.2.8: name`).toBe('minimist');
    expect(plugin.resolved.version, `${REGISTRY} minimist@1.2.8: version`).toBe('1.2.8');

    // The same string the registry itself gives for the tarball.
    const metadata = (await (await fetch(`${REGISTRY}/minimist/1.2.8`)).json()) as {
      dist: { integrity: string };
    };
    expect(metadata.dist.integrity, `${REGISTRY}/minimist/1.2.8 dist.integrity`).toBe(
      MINIMIST_INTEGRITY
    );
    expect(plugin.resolved.integrity, `${REGISTRY} minimist@1.2.8: resolved.integrity`).toBe(
      MINIMIST_INTEGRITY
    );
  }, 180_000);

  it('npm: a real package that is not a plugin is refused as invalid', async () => {
    const source = { type: 'npm', spec: '@dyyz1993/xcli-core@0.21.0', registry: REGISTRY };
    const refused = await failure(target().install(source, { yes: true }));

    expect(refused.code, `${REGISTRY} @dyyz1993/xcli-core@0.21.0: code`).toBe('PLUGIN_INVALID');
    expect(plugins(), `${REGISTRY} @dyyz1993/xcli-core@0.21.0: nothing lands`).toEqual([]);
  }, 180_000);

  // ---- url: https ----

  it('url: a tarball over https, from the npm registry', async () => {
    const source = `${REGISTRY}/minimist/-/minimist-1.2.8.tgz`;
    const plugin = await target().install(source, { yes: true });

    expect(plugin.name, `${source}: name`).toBe('minimist');
    expect(plugin.resolved.version, `${source}: version`).toBe('1.2.8');
    expect(existsSync(join(plugin.path, 'index.js')), `${source}: index.js`).toBe(true);
    expect(plugin.resolved.integrity, `${source}: resolved.integrity`).toBe(MINIMIST_INTEGRITY);
  }, 180_000);

  it('url: a digest that is not the tarball\u2019s refuses it; the real one admits it', async () => {
    const url = `${REGISTRY}/minimist/-/minimist-1.2.8.tgz`;
    const wrong = `sha512-${'A'.repeat(86)}`;
    const refused = await failure(
      target().install({ type: 'url', url, integrity: wrong }, { yes: true })
    );
    expect(refused, `${url} with a made-up digest: error`).toBeInstanceOf(api.PluginIntegrityError);
    expect(refused.code, `${url} with a made-up digest: code`).toBe('PLUGIN_INTEGRITY_MISMATCH');
    expect(plugins(), `${url} with a made-up digest: nothing lands`).toEqual([]);

    const installed = await target().install(
      { type: 'url', url, integrity: MINIMIST_INTEGRITY },
      { yes: true }
    );
    expect(installed.name, `${url} with its digest: name`).toBe('minimist');
  }, 180_000);

  it('url: one file over https, from jsDelivr', async () => {
    const source = 'https://cdn.jsdelivr.net/npm/minimist@1.2.8/index.js';
    const plugin = await target().install(source, { yes: true });

    expect(existsSync(join(plugin.path, 'index.js')), `${source}: index.js`).toBe(true);
    expect(existsSync(join(plugin.path, 'package.json')), `${source}: package.json`).toBe(false);
  }, 180_000);

  it('url: a tarball behind a redirect whose files sit in an outer directory', async () => {
    const source = 'url:https://github.com/expressjs/express/archive/refs/tags/v5.3.0.tar.gz';
    const plugin = await target().install(source, { yes: true });

    expect(plugin.name, `${source}: name`).toBe('express');
    expect(plugin.resolved.version, `${source}: version`).toBe('5.3.0');
    expect(existsSync(join(plugin.path, 'index.js')), `${source}: index.js`).toBe(true);
    expect(existsSync(join(plugin.path, 'express-5.3.0')), `${source}: the outer directory`).toBe(
      false
    );
  }, 180_000);

  // ---- the access gate, against a real package ----

  it('the gate: a high risk package over https is not installed without consent', async () => {
    const url = `${REGISTRY}/sudo-prompt/-/sudo-prompt-9.2.1.tgz`;
    const refused = await failure(target().install({ type: 'url', url }));

    expect(refused, `${url}: error`).toBeInstanceOf(api.PluginAccessConfirmationRequiredError);
    expect(refused.code, `${url}: code`).toBe('PLUGIN_ACCESS_CONFIRMATION_REQUIRED');
    const report = (refused as api.PluginAccessConfirmationRequiredError).report;
    expect(report.risk, `${url}: report.risk`).toBe('high');
    expect(
      report.capabilities.map((capability) => capability.id),
      `${url}: report.capabilities`
    ).toContain('shell');
    expect(plugins(), `${url}: nothing lands without consent`).toEqual([]);

    const accepted = await target().install({ type: 'url', url }, { yes: true });
    expect(accepted.name, `${url} with --yes: name`).toBe('sudo-prompt');
    expect(accepted.resolved.version, `${url} with --yes: version`).toBe('9.2.1');
  }, 180_000);

  // ---- a static index ----

  it('index: an entry points at a tag and a commit on GitHub; a wrong version lands nothing', async () => {
    const listing = (version: string): api.PluginIndexInput => ({
      version: 1,
      updated: new Date().toISOString(),
      plugins: [
        {
          name: 'express',
          version,
          repo: 'https://github.com/expressjs/express',
          path: '.',
          ref: 'v5.3.0',
          commit: EXPRESS_COMMIT,
        },
      ],
    });

    const installed = await target().install(
      { type: 'index', index: listing('5.3.0'), name: 'express' },
      { yes: true }
    );
    expect(installed.resolved.commit, `express@5.3.0 from the listing: resolved.commit`).toBe(
      EXPRESS_COMMIT
    );

    // The listing says another version than the repository is at.
    rmSync(pluginsDir, { recursive: true, force: true });
    const refused = await failure(
      target().install({ type: 'index', index: listing('9.9.9'), name: 'express' }, { yes: true })
    );
    expect(refused, `express@9.9.9 from the listing: error`).toBeInstanceOf(
      api.PluginIntegrityError
    );
    expect(plugins(), `express@9.9.9 from the listing: nothing lands`).toEqual([]);
  }, 180_000);

  // ---- local, and a source kind of the product's own ----

  it('local: a directory on this machine, under its package name without the scope', async () => {
    const source = join(work, 'local-source');
    mkdirSync(source);
    writeFileSync(join(source, 'index.js'), 'module.exports = () => {};\n');
    writeFileSync(join(source, 'package.json'), '{"name":"@acme/local-source","version":"1.0.0"}');

    const plugin = await target().install(source, { yes: true });
    expect(plugin.name, `${source}: name`).toBe('local-source');
    expect(plugin.path, `${source}: path`).toBe(join(pluginsDir, 'local-source'));
    expect(existsSync(join(plugin.path, 'index.js')), `${source}: index.js`).toBe(true);
  }, 180_000);

  // ---- a plugin's dependencies, from the public registry ----

  /** A plugin of this file that needs minimist; `spec` is what it declares. */
  function needing(spec: string | undefined): string {
    const source = join(work, `needs-minimist-${serial++}`);
    mkdirSync(source);
    writeFileSync(join(source, 'index.js'), NEEDS_MINIMIST);
    writeFileSync(
      join(source, 'package.json'),
      JSON.stringify({
        name: 'needs-minimist',
        version: '1.0.0',
        type: 'module',
        ...(spec ? { dependencies: { minimist: spec } } : {}),
      })
    );
    return source;
  }

  it('installDependencies: the dependency a plugin declares comes from the registry, and its code runs', async () => {
    const dependent = new api.PluginInstaller({
      pluginsDir,
      installDependencies: true,
      registry: REGISTRY,
      io: quiet(),
    });
    const plugin = await dependent.install({ type: 'local', dir: needing('1.2.8') });

    expect(
      JSON.parse(
        readFileSync(join(plugin.path, 'node_modules', 'minimist', 'package.json'), 'utf8')
      ).version,
      `${REGISTRY} minimist@1.2.8: the version on disk`
    ).toBe('1.2.8');
    expect(
      plugin.installedDependencies,
      `${REGISTRY} minimist@1.2.8: installedDependencies`
    ).toEqual([{ name: 'minimist', spec: '1.2.8', version: '1.2.8' }]);
    // The plugin carries no metadata, so the installer's one other warning stands;
    // what must not be there is a dependency nothing installed.
    expect(
      plugin.warnings.filter((warning) => /nothing installed/.test(warning)),
      `${REGISTRY} minimist@1.2.8: no dependency is left uninstalled`
    ).toEqual([]);

    // A fresh process, plain Node: the plugin imports minimist and parses with it.
    const run = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', RUN_NEEDS_MINIMIST, plugin.path],
      { encoding: 'utf8', cwd: work }
    );
    expect(run.status, `the plugin in a fresh process: exit ${run.status}; ${run.stderr}`).toBe(0);
    // what minimist made of `zzz -x --bool`: the argument, and both options
    expect(JSON.parse(run.stdout), 'what the command returned').toEqual({
      args: ['zzz'],
      bool: true,
      hasX: true,
    });
  }, 180_000);

  it('without the switch the same plugin installs with nothing, and says so', async () => {
    const plugin = await target().install({ type: 'local', dir: needing('1.2.8') }, { yes: true });

    expect(
      existsSync(join(plugin.path, 'node_modules')),
      `${REGISTRY} minimist@1.2.8: node_modules`
    ).toBe(false);
    expect(
      plugin.installedDependencies,
      `${REGISTRY} minimist@1.2.8: installedDependencies`
    ).toBeUndefined();
    expect(plugin.warnings.join('\n'), `${REGISTRY} minimist@1.2.8: the warning`).toMatch(
      /declares 1 dependency that nothing installed: minimist 1\.2\.8/
    );
  }, 180_000);

  it('a kind a product registered: a tarball from the npm registry, as data', async () => {
    target().sources.register(
      'mirror',
      async (source: { type: 'mirror'; value: string }, { stagingDir, workDir, fetch }) => {
        const archive = join(workDir, 'plugin.tgz');
        await api.downloadToFile(`${REGISTRY}/${source.value}`, archive, { fetch });
        api.extractTarGz(archive, stagingDir);
        api.flattenPackageRoot(stagingDir);
        return { resolved: { mirror: source.value } };
      }
    );

    const source = 'mirror:minimist/-/minimist-1.2.8.tgz';
    const plugin = await target().install(source, { yes: true });
    expect(plugin.name, `${source}: name`).toBe('minimist');
    expect(plugin.resolved.version, `${source}: version`).toBe('1.2.8');
    expect(plugin.resolved.mirror, `${source}: resolved.mirror`).toBe(
      'minimist/-/minimist-1.2.8.tgz'
    );
  }, 180_000);
});
