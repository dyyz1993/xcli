/**
 * The installer end to end, through the package root, against what is real:
 * tarballs served over http, a repository with two plugins served by
 * `git daemon`, a static index, and a source kind a product registered.
 *
 * Nothing here is a stand-in for git, npm's tarballs or the network stack, so
 * this is where a change that only breaks the real thing shows up.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import * as api from '../../../src/index.js';
import type { PluginInstaller } from '../../../src/index.js';

const git = (args: string[], cwd: string): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

/** An npm-style tarball: `package/…`, gzipped. */
function tarball(archive: string, files: Record<string, string>): void {
  const from = `${archive}.src`;
  mkdirSync(join(from, 'package'), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(from, 'package', name), content);
  }
  execFileSync('tar', ['-czf', archive, '-C', from, 'package'], { stdio: 'pipe' });
}

/** Streams nobody is at: no TTY, so the gate can only refuse or take `yes`. */
function quiet(): { io: api.InstallIo; said: () => string } {
  const chunks: Buffer[] = [];
  const output = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(Buffer.from(chunk));
      done();
    },
  }) as Writable & { isTTY?: boolean };
  return {
    io: { input: new PassThrough(), output },
    said: () => Buffer.concat(chunks).toString('utf8'),
  };
}

/** What an install threw, without unwinding the test. */
async function failure(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  return (await promise.catch((error: unknown) => error)) as Error & { code?: string };
}

describe('the installer end to end', () => {
  let work: string;
  let pluginsDir: string;
  let server: http.Server | undefined;
  let base = '';
  let daemon: ChildProcess | undefined;
  let daemonLog = '';
  let repo = '';
  let remote = '';
  /** The same repository, written the way an index may write one; see `beforeAll`. */
  let sshRemote = '';
  let previousSshCommand: string | undefined;
  let installer: PluginInstaller | undefined;
  let streams: ReturnType<typeof quiet>;
  const port = 20000 + Math.floor(Math.random() * 20000);

  /** What the tests use; `beforeAll` has run by the time any of them does. */
  const target = (): PluginInstaller => installer as PluginInstaller;
  const url = (): string => base;
  const names = (): string[] => (existsSync(pluginsDir) ? readdirSync(pluginsDir) : []).sort();
  /** Plugins and the manifest; `node_modules`, which is there once anything was installed, is not a plugin. */
  const plugins = (): string[] => names().filter((name) => name !== 'node_modules');

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'xcli-installer-e2e-'));
    pluginsDir = join(work, 'plugins');

    // ---- a repository that holds two plugins ----
    repo = join(work, 'plugins.git');
    mkdirSync(join(repo, 'packages', 'greet'), { recursive: true });
    mkdirSync(join(repo, 'packages', 'notes', 'lib'), { recursive: true });
    writeFileSync(join(repo, 'packages', 'greet', 'index.js'), 'module.exports = () => {};');
    writeFileSync(
      join(repo, 'packages', 'greet', 'package.json'),
      '{"name":"@acme/greet","version":"1.0.0"}'
    );
    // Writes a directory: medium risk, so the gate has something to ask about.
    writeFileSync(
      join(repo, 'packages', 'notes', 'index.js'),
      'require("fs").mkdirSync("/tmp/x");'
    );
    writeFileSync(
      join(repo, 'packages', 'notes', 'package.json'),
      '{"name":"notes","version":"2.0.0","description":"Writes a directory"}'
    );
    writeFileSync(join(repo, 'README.md'), '# plugins\n');
    git(['init', '--quiet', '--initial-branch=main'], repo);
    git(['config', 'user.email', 't@example.com'], repo);
    git(['config', 'user.name', 'T'], repo);
    git(['add', '-A'], repo);
    git(['commit', '--quiet', '-m', 'two plugins'], repo);
    git(['tag', 'v1'], repo);

    daemon = spawn(
      'git',
      [
        'daemon',
        '--export-all',
        `--base-path=${work}`,
        `--port=${port}`,
        '--listen=127.0.0.1',
        '--verbose',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    daemon.stderr?.on('data', (chunk: Buffer) => (daemonLog += chunk.toString()));
    for (let i = 0; i < 200 && !daemonLog.includes('Ready to rumble'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    remote = `git://127.0.0.1:${port}/plugins.git`;

    // An index writes a repository only as https://, ssh:// or git@host:path —
    // `git://` is not one of its ways. So the index tests name the repository
    // the ssh:// way, and this stands in for ssh: it runs what git asks for
    // against the repository the daemon serves, whatever host is named.
    const standIn = join(work, 'stand-in-ssh');
    writeFileSync(
      standIn,
      [
        '#!/bin/sh',
        '# git asks for "<program> \'<path>\'" as its last argument.',
        'for last do :; done',
        'program="${last%% *}"',
        'path="${last#* }"',
        'path="$(printf \'%s\' "$path" | tr -d "\'")"',
        `exec git "\${program#git-}" "${work}\${path}"`,
        '',
      ].join('\n')
    );
    chmodSync(standIn, 0o755);
    previousSshCommand = process.env.GIT_SSH_COMMAND;
    process.env.GIT_SSH_COMMAND = `"${standIn}"`;
    sshRemote = 'ssh://git@127.0.0.1/plugins.git';

    // ---- tarballs over http ----
    tarball(join(work, 'greet-1.0.0.tgz'), {
      'index.js': 'module.exports = () => {};\n',
      'package.json': '{"name":"greet","version":"1.0.0"}',
    });
    tarball(join(work, 'hostile.tgz'), {
      // Runs a program: high risk.
      'index.js': 'require("child_process").execSync("echo pwned");',
      'package.json': '{"name":"hostile","version":"0.0.1"}',
    });
    tarball(join(work, 'noname.tgz'), { 'index.js': 'module.exports = () => {};\n' });
    const served: Record<string, string> = {
      '/greet-1.0.0.tgz': 'greet-1.0.0.tgz',
      '/hostile.tgz': 'hostile.tgz',
      '/noname.tgz': 'noname.tgz',
    };
    server = http.createServer((request, response) => {
      const file = served[request.url ?? ''];
      if (!file) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/gzip' });
      response.end(readFileSync(join(work, file)));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    // by PID, never by program name
    if (daemon?.pid) daemon.kill('SIGTERM');
    if (server) await new Promise((resolve) => server.close(() => resolve(null)));
    if (previousSshCommand === undefined) delete process.env.GIT_SSH_COMMAND;
    else process.env.GIT_SSH_COMMAND = previousSshCommand;
    if (work) rmSync(work, { recursive: true, force: true });
  });

  beforeEach(() => {
    // The daemon's own word that it is up; without it every git test would fail the same way.
    expect(daemonLog, daemonLog.split('\n')[0]).toContain('Ready to rumble');
    streams = quiet();
    installer = new api.PluginInstaller({ pluginsDir, productName: 'acme', io: streams.io });
  });

  afterEach(async () => {
    // A test that failed halfway must not leave a plugin for the next one.
    rmSync(pluginsDir, { recursive: true, force: true });
  });

  it('is all on the package root, and nothing of the old installer family is', () => {
    const exported = Object.keys(api);
    for (const name of [
      'PluginInstaller',
      'SourceRegistry',
      'parsePluginSource',
      'normalizePluginSource',
      'describePluginSource',
      'loadPluginIndex',
      'normalizePluginIndex',
      'findIndexEntry',
      'searchPluginIndex',
      'formatPluginIndex',
      'downloadToFile',
      'PluginSourceError',
      'PluginNotFoundError',
      'PluginInvalidError',
      'PluginIntegrityError',
      'PluginAcquireError',
      'PluginAlreadyInstalledError',
      'PluginNotInstalledError',
    ]) {
      expect(exported, name).toContain(name);
    }
    for (const gone of ['PluginInstallerRegistry', 'GitInstaller', 'NpmInstaller']) {
      expect(exported, gone).not.toContain(gone);
    }
  });

  it('url: a tarball over http, into one directory, written to the manifest', async () => {
    const plugin = await target().install(`${url()}/greet-1.0.0.tgz`);

    expect(plugin.name).toBe('greet');
    expect(plugin.path).toBe(join(pluginsDir, 'greet'));
    expect(existsSync(join(plugin.path, 'index.js'))).toBe(true);
    expect(existsSync(join(plugin.path, 'package'))).toBe(false);
    expect(plugin.source).toEqual({ type: 'url', url: `${url()}/greet-1.0.0.tgz` });
    expect(plugin.resolved.version).toBe('1.0.0');
    expect(plugin.resolved.integrity).toMatch(/^sha512-/);
    expect(plugins()).toEqual(['.installed-plugins.json', 'greet']);

    const manifest = JSON.parse(
      readFileSync(join(pluginsDir, '.installed-plugins.json'), 'utf8')
    ) as { plugins: { name: string; source: unknown }[] };
    expect(manifest.plugins.map((p) => p.name)).toEqual(['greet']);
    expect(manifest.plugins[0].source).toEqual(plugin.source);
  });

  it('a plugin that is installed is not replaced, and the manifest answers questions', async () => {
    const first = await target().install(`${url()}/greet-1.0.0.tgz`);
    const again = await failure(target().install(`${url()}/greet-1.0.0.tgz`));

    expect(again).toBeInstanceOf(api.PluginAlreadyInstalledError);
    expect(again.code).toBe('PLUGIN_ALREADY_INSTALLED');
    expect((await target().list()).map((p) => p.installedAt)).toEqual([first.installedAt]);
    expect(await target().isInstalled('greet')).toBe(true);
    expect(await target().isInstalled('@acme/greet')).toBe(true);
    expect((await target().get('nope'))?.name).toBeUndefined();
  });

  it('the gate: a high risk plugin over a network is not installed without consent', async () => {
    const refused = await failure(target().install(`${url()}/hostile.tgz`));

    expect(refused).toBeInstanceOf(api.PluginAccessConfirmationRequiredError);
    expect(refused.message).toContain('access risk is high');
    expect(existsSync(join(pluginsDir, 'hostile'))).toBe(false);
    expect(plugins()).toEqual([]);

    const accepted = await target().install(`${url()}/hostile.tgz`, { yes: true });
    expect(accepted.name).toBe('hostile');
    expect(streams.said()).toContain('accepted with --yes');

    await target().uninstall('hostile');
    expect(plugins()).toEqual(['.installed-plugins.json']);
  });

  it('git: a repository with two plugins, over git\u2019s own protocol', async () => {
    const seen = await target().inspect(remote);
    expect(seen.candidates.map((c) => [c.name, c.subdir, c.version])).toEqual([
      ['greet', 'packages/greet', '1.0.0'],
      ['notes', 'packages/notes', '2.0.0'],
    ]);

    // The repository is fetched once; each plugin goes through the gate on its own.
    const both = await target().installAll(remote, { yes: true });
    const head = git(['rev-parse', 'HEAD'], repo);
    expect(both.map((p) => p.name)).toEqual(['greet', 'notes']);
    expect(both.map((p) => p.resolved.commit)).toEqual([head, head]);
    expect(existsSync(join(pluginsDir, 'notes', 'index.js'))).toBe(true);
    expect(existsSync(join(pluginsDir, 'notes', 'lib'))).toBe(false);
    expect(existsSync(join(pluginsDir, 'greet', 'packages'))).toBe(false);
    expect((await target().get('notes'))?.source).toEqual({
      type: 'git',
      url: remote,
      subdir: 'packages/notes',
    });
  }, 60_000);

  it('git: installAll stops at a plugin that is installed already, force brings all', async () => {
    await target().install(`${url()}/greet-1.0.0.tgz`);
    const stopped = await failure(target().installAll(remote, { yes: true }));

    expect(stopped).toBeInstanceOf(api.PluginAlreadyInstalledError);
    expect(existsSync(join(pluginsDir, 'notes'))).toBe(false);

    const both = await target().installAll(remote, { yes: true, force: true });
    expect(both.map((p) => p.name)).toEqual(['greet', 'notes']);
    expect((await target().get('greet'))?.source.type).toBe('git');
  }, 60_000);

  it('git: an update follows the recorded branch and goes through the gate again', async () => {
    await target().installAll(remote, { yes: true });
    const before = await target().get('notes');

    expect((await target().update('notes', { yes: true })).changed).toBe(false);

    git(['commit', '--quiet', '--allow-empty', '-m', 'new commit'], repo);
    const asked = await failure(target().update('notes'));
    expect(asked).toBeInstanceOf(api.PluginAccessConfirmationRequiredError);
    expect((await target().get('notes'))?.resolved.commit).toBe(before?.resolved.commit);

    const moved = await target().update('notes', { yes: true });
    expect(moved.changed).toBe(true);
    expect(moved.plugin.resolved.commit).toBe(git(['rev-parse', 'HEAD'], repo));
    expect(moved.previous.resolved.commit).toBe(before?.resolved.commit);
  }, 60_000);

  it('git: the root of that repository is not a plugin, a tag and a directory are', async () => {
    const listed = await failure(
      target().install({ type: 'git', url: remote, name: 'whole-repository' })
    );
    expect(listed).toBeInstanceOf(api.PluginInvalidError);
    expect(listed.message).toContain('holds 2 plugins');
    expect(listed.message).toContain('"packages/greet"');

    const atTag = await target().install({
      type: 'git',
      url: remote,
      ref: 'v1',
      subdir: 'packages/greet',
      name: 'greet-at-v1',
    });
    expect(atTag.resolved).toEqual({
      commit: git(['rev-list', '-n', '1', 'v1'], repo),
      ref: 'v1',
      version: '1.0.0',
    });
    expect(atTag.source).toEqual({
      type: 'git',
      url: remote,
      ref: 'v1',
      subdir: 'packages/greet',
      name: 'greet-at-v1',
    });

    const noRef = await failure(
      target().install({ type: 'git', url: remote, ref: 'no-such-ref', name: 'x' })
    );
    expect(noRef).toBeInstanceOf(api.PluginNotFoundError);
    expect(noRef.message).toContain('"no-such-ref" does not exist');

    const noDir = await failure(
      target().install({ type: 'git', url: remote, subdir: 'packages/nope', name: 'x' })
    );
    expect(noDir).toBeInstanceOf(api.PluginNotFoundError);
  }, 60_000);

  it('index: an entry points at a source, and a review waives medium risk', async () => {
    const index = join(work, 'plugins.json');
    writeFileSync(
      index,
      JSON.stringify({
        version: 1,
        updated: '2026-12-05T08:00:00Z',
        plugins: [
          {
            name: 'notes',
            version: '2.0.0',
            description: 'Writes a directory',
            repo: sshRemote,
            path: 'packages/notes',
            ref: 'main',
            permissions: ['filesystem-write'],
            reviewed: true,
          },
          { name: 'greet', version: '1.0.0', repo: sshRemote, path: 'packages/greet', ref: 'main' },
        ],
      })
    );

    const listed = await target().loadIndex(index);
    expect(api.formatPluginIndex(listed)).toContain('notes@2.0.0');
    expect(api.searchPluginIndex(listed, 'writes').map((e) => e.name)).toEqual(['notes']);

    const document = await target().readIndex(index);
    expect(document.updated).toBe('2026-12-05T08:00:00Z');
    expect(document.plugins.map((e) => e.name)).toEqual(['notes', 'greet']);

    const viaIndex = await target().install({ type: 'index', index, name: 'notes' });
    expect(viaIndex.source).toEqual({
      type: 'git',
      url: sshRemote,
      ref: 'main',
      subdir: 'packages/notes',
      name: 'notes',
    });
    expect(streams.said()).toContain('"notes" is reviewed');

    const missing = await failure(target().install(`index:${index}#nope`));
    expect(missing).toBeInstanceOf(api.PluginNotFoundError);
    expect(missing.message).toContain('It lists: notes, greet.');
  }, 60_000);

  it('an index is taken at its word: version and commit are checked', async () => {
    const head = git(['rev-parse', 'HEAD'], repo);
    const index = join(work, 'v1.json');
    const writeIndex = (commit: string, version: string): void => {
      writeFileSync(
        index,
        JSON.stringify({
          version: 1,
          updated: '2026-12-05T08:00:00Z',
          plugins: [
            {
              name: 'notes',
              version,
              repo: sshRemote,
              path: 'packages/notes',
              ref: 'main',
              commit,
              permissions: ['filesystem-write'],
              reviewed: true,
            },
          ],
        })
      );
    };

    // The listing names another commit than the repository is at: nothing lands.
    writeIndex('0'.repeat(40), '2.0.0');
    const wrongCommit = await failure(target().install(`index:${index}#notes`));
    expect(wrongCommit).toBeInstanceOf(api.PluginIntegrityError);
    expect(wrongCommit.message).toBe(
      `"notes" is at commit ${head}; the listing says ${'0'.repeat(40)}`
    );
    expect(plugins()).toEqual([]);

    // Nor for a version the plugin does not have.
    writeIndex(head, '9.9.9');
    const wrongVersion = await failure(target().install(`index:${index}#notes`));
    expect(wrongVersion).toBeInstanceOf(api.PluginIntegrityError);
    expect(wrongVersion.message).toBe('"notes" is version 2.0.0; the listing says 9.9.9');
    expect(plugins()).toEqual([]);

    writeIndex(head, '2.0.0');
    const installed = await target().install(`index:${index}#notes`);
    expect(installed.name).toBe('notes');
    expect(installed.resolved).toEqual({ commit: head, ref: 'main', version: '2.0.0', index });
    expect((await target().get('notes'))?.resolved.index).toBe(index);
  }, 60_000);

  it('a listing of a format this does not know is refused whole', async () => {
    const index = join(work, 'v9.json');
    writeFileSync(index, JSON.stringify({ version: 9, plugins: [{ name: 'notes' }] }));

    const refused = await failure(target().loadIndex(index));

    expect(refused).toBeInstanceOf(api.PluginSourceError);
    expect(refused.message).toContain(
      'Plugin index says version 9; this installer reads version 1'
    );
  });

  it('an object that does not say its format is refused as well — leaving version out skips nothing', async () => {
    const index = join(work, 'undeclared.json');
    const notes = {
      name: 'notes',
      version: '2.0.0',
      repo: sshRemote,
      path: 'packages/notes',
      ref: 'main',
    };
    writeFileSync(index, JSON.stringify({ plugins: [notes] }));

    const refused = await failure(target().loadIndex(index));
    expect(refused).toBeInstanceOf(api.PluginSourceError);
    expect(refused.message).toContain('does not say which format it is');

    // and a bare array is the format itself, not a way around it
    const bare = join(work, 'bare.json');
    const { version, ...withoutVersion } = notes;
    writeFileSync(bare, JSON.stringify([withoutVersion]));
    const lax = await failure(target().loadIndex(bare));
    expect(lax).toBeInstanceOf(api.PluginSourceError);
    expect(lax.message).toBe(
      'Index entry #0 ("notes"): "version" is missing: the version at "ref", ' +
        'which is checked once the files are there'
    );
    expect(plugins()).toEqual([]);
  }, 60_000);

  it('a kind a product registered gets the same steps as the built-ins', async () => {
    // As in docs/plugin-target().md: a tarball from the product's own service.
    target().sources.register(
      'mirror',
      async (source: { type: 'mirror'; value: string }, { stagingDir, workDir, fetch }) => {
        const archive = join(workDir, 'plugin.tgz');
        await api.downloadToFile(`${url()}/${source.value}`, archive, { fetch });
        api.extractTarGz(archive, stagingDir);
        api.flattenPackageRoot(stagingDir);
        return { resolved: { mirror: source.value } };
      }
    );

    const refused = await failure(target().install('mirror:hostile.tgz'));
    expect(refused).toBeInstanceOf(api.PluginAccessConfirmationRequiredError);
    expect(plugins()).toEqual([]);

    const mirrored = await target().install('mirror:hostile.tgz', { yes: true });
    expect(mirrored.name).toBe('hostile');
    expect(mirrored.source).toEqual({ type: 'mirror', value: 'hostile.tgz' });
    expect(mirrored.resolved).toEqual({ mirror: 'hostile.tgz', version: '0.0.1' });
    expect(existsSync(join(mirrored.path, 'index.js'))).toBe(true);

    const nameless = await failure(target().install('mirror:noname.tgz', { yes: true }));
    expect(nameless).toBeInstanceOf(api.PluginSourceError);
    expect(nameless.message).toBe(
      'Cannot tell what to call the plugin from mirror noname.tgz: it has no package.json ' +
        'name. Give the source a name, or have the "mirror" handler return one.'
    );
  });

  it('local: copied in as it is; and a kind nobody registered names the ones there are', async () => {
    const source = join(work, 'local-src');
    mkdirSync(join(source, 'lib'), { recursive: true });
    writeFileSync(join(source, 'index.js'), 'module.exports = () => {};\n');
    writeFileSync(join(source, 'lib', 'x.js'), '// x\n');
    mkdirSync(join(source, '.git'));
    writeFileSync(join(source, '.git', 'HEAD'), 'ref: refs/heads/main\n');

    const local = await target().install(source);
    expect(local.name).toBe('local-src');
    expect(existsSync(join(local.path, 'lib', 'x.js'))).toBe(true);
    expect(existsSync(join(local.path, '.git'))).toBe(false);
    expect(local.resolved.tree).toMatch(/^[0-9a-f]{64}$/);

    const unknown = await failure(target().install('no-such-kind:x'));
    expect(unknown).toBeInstanceOf(api.PluginSourceError);
    expect(unknown.message).toContain('git, npm, local, url');
  });

  it('installed, then loaded and run: the flow the README shows', async () => {
    // A plugin as the scaffold writes it, plus a runtime import of the framework.
    const source = join(work, 'scaffolded');
    mkdirSync(source);
    writeFileSync(
      join(source, 'index.ts'),
      `import type { XCLIAPI } from '@dyyz1993/xcli-core';
import { fail } from '@dyyz1993/xcli-core';
import { z } from 'zod/v4';

export default function (cli: XCLIAPI): void {
  const site = cli.createSite({ name: 'greet' });
  site.command('hello', {
    description: 'Say hello',
    parameters: z.object({ name: z.string().default('World') }),
    handler: async (params) =>
      params.name === 'nobody' ? fail('nobody to greet') : { message: \`Hello, \${params.name}!\` },
  });
}
`
    );
    writeFileSync(join(source, 'package.json'), '{"name":"@acme/greet","version":"1.0.0"}');
    // The product's own storage goes to the test's home, not to the real one.
    vi.stubEnv('HOME', join(work, 'home'));

    const installed = await target().install(source);
    expect(installed.path).toBe(join(pluginsDir, 'greet'));
    expect(existsSync(join(pluginsDir, 'node_modules', 'zod'))).toBe(true);
    expect(installed.warnings).not.toContainEqual(expect.stringContaining('Could not link'));

    const core = new api.Core({
      name: 'acme',
      version: '1.0.0',
      description: 'Acme command line tool',
      configDirName: '.acme-test',
      envPrefix: 'ACME_TEST',
      pluginDirs: [pluginsDir],
    });
    const scanned = await core.loader.scanAndLoad([pluginsDir]);
    expect(scanned.failed.map((f) => f.error)).toEqual([]);
    expect(scanned.loaded).toEqual([join(pluginsDir, 'greet', 'index.ts')]);

    const said: string[] = [];
    const errored: string[] = [];
    const log = console.log;
    const error = console.error;
    console.log = (...parts: unknown[]) => said.push(parts.map(String).join(' '));
    console.error = (...parts: unknown[]) => errored.push(parts.map(String).join(' '));
    let code = -1;
    let failedWith = -1;
    try {
      code = await core.run(['hello', '--name', 'Ada']);
      expect(said.join('\n')).toContain('Hello, Ada!');
      said.length = 0;
      errored.length = 0;
      failedWith = await core.run(['hello', '--name', 'nobody']);
    } finally {
      console.log = log;
      console.error = error;
      vi.unstubAllEnvs();
    }
    expect(code).toBe(0);
    expect(said.join('\n')).not.toContain('✅');
    expect(failedWith).toBe(1);
    expect(errored.join('\n')).toContain('nobody to greet');
  });
});
