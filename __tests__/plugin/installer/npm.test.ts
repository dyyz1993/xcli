import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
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
let contextCount = 0;
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PluginAcquireError,
  PluginIntegrityError,
  PluginNotFoundError,
  PluginSourceError,
} from '../../../src/plugin/installer/errors.js';
import { ProcessError, execFileText } from '../../../src/plugin/installer/exec.js';
import { acquireNpm, classifyNpmFailure, planNpmPack } from '../../../src/plugin/installer/npm.js';
import type { AcquireContext, ProgramRunner } from '../../../src/plugin/installer/types.js';

const runTar = promisify(execFile);
let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xcli-npm-'));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function makeContext(run: ProgramRunner = execFileText): AcquireContext {
  const n = contextCount++;
  const stagingDir = join(tmp, `staging${n}`);
  const workDir = join(tmp, `work${n}`);
  mkdirSync(stagingDir);
  mkdirSync(workDir);
  return {
    stagingDir,
    workDir,
    fetch,
    run,
    timeoutMs: 60_000,
    io: { input: process.stdin, output: process.stdout },
    bins: { git: 'git', npm: 'npm' },
  };
}

function processError(overrides: Partial<ConstructorParameters<typeof ProcessError>[0]> = {}) {
  return new ProcessError({
    file: 'npm',
    args: ['pack', 'demo-plugin'],
    exitCode: 1,
    stderr: '',
    timedOut: false,
    message: 'npm pack failed',
    ...overrides,
  });
}

/** A real `.tgz` with a `package/` root, as npm writes one. */
async function makeTarball(name: string, version: string): Promise<Buffer> {
  const src = join(tmp, 'pkg-src');
  mkdirSync(join(src, 'package'), { recursive: true });
  writeFileSync(join(src, 'package/index.js'), 'module.exports = 1;\n');
  writeFileSync(join(src, 'package/package.json'), JSON.stringify({ name, version }));
  const out = join(tmp, 'hand-made.tgz');
  await runTar('tar', ['-czf', out, '-C', src, 'package']);
  return readFileSync(out);
}

const listing = (dir: string): string[] => readdirSync(dir).sort();

describe('planNpmPack', () => {
  it('packs with --json, --ignore-scripts and the destination, in an argument array', () => {
    const plan = planNpmPack({ type: 'npm', spec: 'demo-plugin@^1' }, '/tmp/w');
    expect(plan.args).toEqual([
      'pack',
      'demo-plugin@^1',
      '--json',
      '--ignore-scripts',
      '--pack-destination',
      '/tmp/w',
    ]);
  });

  it('adds --registry when one is given', () => {
    const plan = planNpmPack(
      { type: 'npm', spec: '@acme/demo-plugin', registry: 'https://registry.example.com' },
      '/tmp/w'
    );
    const at = plan.args.indexOf('--registry');
    expect(at).toBeGreaterThan(0);
    expect(plan.args[at + 1]).toBe('https://registry.example.com');
    expect(plan.args).toContain('--ignore-scripts');
  });

  it('sets an environment without colour, notifier, fund and audit', () => {
    const env = planNpmPack({ type: 'npm', spec: 'demo-plugin' }, '/tmp/w').env;
    expect(env).toMatchObject({
      NO_COLOR: '1',
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
      npm_config_loglevel: 'error',
    });
    expect(env.PATH).toBe(process.env.PATH);
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['-v', 'starts with'],
    ['--registry=x', 'starts with'],
    ['demo\u0000plugin', 'control'],
    ['demo\nplugin', 'control'],
    ['a'.repeat(513), 'longer than'],
  ])('refuses spec %j (%s)', (spec, words) => {
    expect(() => planNpmPack({ type: 'npm', spec }, '/tmp/w')).toThrow(PluginSourceError);
    try {
      planNpmPack({ type: 'npm', spec }, '/tmp/w');
    } catch (error) {
      expect((error as Error).message).toContain(words);
    }
  });

  it('accepts a 512 character spec and a scoped one', () => {
    expect(() => planNpmPack({ type: 'npm', spec: 'a'.repeat(512) }, '/tmp/w')).not.toThrow();
    expect(() =>
      planNpmPack({ type: 'npm', spec: '@acme/demo-plugin@next' }, '/tmp/w')
    ).not.toThrow();
  });

  it('refuses a registry that looks like an option', () => {
    expect(() =>
      planNpmPack({ type: 'npm', spec: 'demo-plugin', registry: '--foo' }, '/tmp/w')
    ).toThrow(PluginSourceError);
  });
});

describe('classifyNpmFailure', () => {
  it('E404 is PluginNotFoundError with the spec and the stderr', () => {
    const error = classifyNpmFailure(
      processError({
        stderr:
          'npm error code E404\nnpm error 404 Not Found - GET https://registry.example.com/demo\n',
      }),
      'demo-plugin'
    );
    expect(error).toBeInstanceOf(PluginNotFoundError);
    expect((error as Error).message).toBe(
      'Package "demo-plugin" was not found: npm error code E404\nnpm error 404 Not Found - GET https://registry.example.com/demo'
    );
  });

  it('E404 stderr is trimmed and cut to 400 characters', () => {
    const stderr = `\n${'npm error code E404\n'}${'x'.repeat(500)}\n`;
    const error = classifyNpmFailure(processError({ stderr }), 'demo-plugin') as Error;
    const quoted = error.message.slice('Package "demo-plugin" was not found: '.length);
    expect(quoted.length).toBe(401);
    expect(quoted.endsWith('…')).toBe(true);
    expect(quoted.startsWith('npm')).toBe(true);
  });

  it.each(['E401', 'E403'])('%s is PluginAcquireError about login', (code) => {
    const error = classifyNpmFailure(
      processError({ stderr: `npm error code ${code}\nnpm error Incorrect or missing password.` }),
      '@acme/demo-plugin'
    );
    expect(error).toBeInstanceOf(PluginAcquireError);
    expect((error as Error).message).toMatch(/login/);
    expect((error as Error).message).toMatch(/registry/);
  });

  it.each(['ENOTFOUND', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN'])(
    '%s is PluginAcquireError about the network',
    (code) => {
      const error = classifyNpmFailure(
        processError({ stderr: `npm error code ${code}\nnpm error request to host failed` }),
        'demo-plugin'
      );
      expect(error).toBeInstanceOf(PluginAcquireError);
      expect((error as Error).message).toMatch(/network|proxy/);
    }
  );

  it('a timeout is PluginAcquireError that says so', () => {
    const error = classifyNpmFailure(
      processError({
        timedOut: true,
        exitCode: null,
        message: 'npm pack failed: x (timed out after 1234ms)',
      }),
      'demo-plugin'
    );
    expect(error).toBeInstanceOf(PluginAcquireError);
    expect((error as Error).message).toContain('timed out after 1234ms');
  });

  it('a missing npm binary is handed back as it is', () => {
    const original = processError({
      exitCode: null,
      message: 'npm pack failed: npm is not installed or not on PATH',
    });
    expect(classifyNpmFailure(original, 'demo-plugin')).toBe(original);
  });

  it('anything else is null', () => {
    expect(
      classifyNpmFailure(processError({ stderr: 'npm error code E500\n' }), 'demo-plugin')
    ).toBeNull();
    expect(classifyNpmFailure(processError({ stderr: '' }), 'demo-plugin')).toBeNull();
    expect(
      classifyNpmFailure(
        processError({ exitCode: 1, message: 'npm is not installed or not on PATH' }),
        'demo-plugin'
      )
    ).toBeNull();
  });
});

describe('acquireNpm with the real npm (a directory on this machine)', () => {
  it('packs, checks, unpacks and flattens', async () => {
    const pkg = join(tmp, 'demo-plugin');
    mkdirSync(pkg);
    writeFileSync(join(pkg, 'package.json'), '{"name":"@acme/demo-plugin","version":"1.2.3"}');
    writeFileSync(join(pkg, 'index.js'), 'module.exports = 1;\n');
    const context = makeContext();
    const result = await acquireNpm({ type: 'npm', spec: pkg }, context);
    expect(listing(context.stagingDir)).toEqual(['index.js', 'package.json']);
    expect(existsSync(join(context.stagingDir, 'package'))).toBe(false);
    expect(result.name).toBe('@acme/demo-plugin');
    expect(result.version).toBe('1.2.3');
    expect(result.resolved?.version).toBe('1.2.3');
    expect(result.resolved?.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    expect(result.resolved?.shasum).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(result.resolved ?? {}).sort()).toEqual(['integrity', 'shasum', 'version']);
  });

  it('resolves integrity to the tarball that was downloaded', async () => {
    const pkg = join(tmp, 'demo-plugin');
    mkdirSync(pkg);
    writeFileSync(join(pkg, 'package.json'), '{"name":"demo-plugin","version":"0.0.1"}');
    writeFileSync(join(pkg, 'index.js'), 'module.exports = 1;\n');
    const context = makeContext();
    const result = await acquireNpm({ type: 'npm', spec: pkg }, context);
    const tarball = readdirSync(context.workDir).find((f) => f.endsWith('.tgz'));
    const digest = createHash('sha512')
      .update(readFileSync(join(context.workDir, tarball!)))
      .digest('base64');
    expect(result.resolved?.integrity).toBe(`sha512-${digest}`);
  });

  it('a directory that is not there is PluginAcquireError with the npm stderr', async () => {
    const context = makeContext();
    const error = await acquireNpm({ type: 'npm', spec: join(tmp, 'not-here') }, context).catch(
      (e: Error) => e
    );
    // A path on this machine does not go through a registry, so npm says ENOENT, not E404.
    expect(error).toBeInstanceOf(PluginAcquireError);
    expect((error as Error).message).toContain('npm pack');
    expect(listing(context.stagingDir)).toEqual([]);
  });
});

/** A `run` that answers from a table, so no npm is needed. */
function fakeRun(
  answer: (
    args: string[]
  ) => { stdout: string; stderr: string } | Promise<{ stdout: string; stderr: string }>
) {
  return vi.fn(async (_file: string, args: string[]) => answer(args));
}

describe('acquireNpm with a fake run', () => {
  const good = (filename: string, extra: Record<string, unknown> = {}) => ({
    stdout: JSON.stringify([
      {
        id: '@acme/demo-plugin@1.2.3',
        name: '@acme/demo-plugin',
        version: '1.2.3',
        integrity: 'sha512-AAAA',
        shasum: 'abc',
        filename,
        files: [],
        entryCount: 1,
        bundled: [],
      },
      ...Object.values(extra),
    ]),
    stderr: '',
  });

  function packingRun(tarball: Buffer, fields: Record<string, unknown> = {}): ProgramRunner {
    return vi.fn(async (_file: string, args: string[]) => {
      const dest = args[args.indexOf('--pack-destination') + 1];
      mkdirSync(dest, { recursive: true });
      writeFileSync(join(dest, 'demo-plugin-1.2.3.tgz'), tarball);
      return {
        stdout: JSON.stringify([
          {
            id: '@acme/demo-plugin@1.2.3',
            name: '@acme/demo-plugin',
            version: '1.2.3',
            integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`,
            shasum: 'f'.repeat(40),
            filename: 'demo-plugin-1.2.3.tgz',
            ...fields,
          },
        ]),
        stderr: '',
      };
    });
  }

  it('E404 is PluginNotFoundError', async () => {
    const run = fakeRun(() => ({ stdout: '', stderr: '' }));
    run.mockImplementationOnce(async () => {
      throw processError({
        args: ['pack', 'demo-plugin'],
        exitCode: 1,
        stderr: 'npm error code E404\nnpm error 404 Not Found\n',
        message: 'npm pack failed: npm error code E404',
      });
    });
    const context = makeContext(run);
    const error = await acquireNpm({ type: 'npm', spec: 'demo-plugin' }, context).catch(
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(PluginNotFoundError);
    expect((error as Error).message).toContain('"demo-plugin" was not found');
  });

  it('an unknown failure is PluginAcquireError naming npm pack', async () => {
    const run = fakeRun(() => ({ stdout: '', stderr: '' }));
    run.mockImplementationOnce(async () => {
      throw processError({
        args: ['pack', 'demo-plugin'],
        exitCode: 1,
        stderr: 'npm error code E500\nnpm error boom\n',
        message: 'npm pack failed: npm error code E500',
      });
    });
    const context = makeContext(run);
    const error = await acquireNpm({ type: 'npm', spec: 'demo-plugin' }, context).catch(
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(PluginAcquireError);
    expect((error as Error).message).toContain('npm pack demo-plugin failed');
    expect((error as Error).message).toContain('E500');
  });

  it('passes the program name and the plan to run', async () => {
    const tarball = await makeTarball('@acme/demo-plugin', '1.2.3');
    const run = packingRun(tarball);
    const context = {
      ...makeContext(run),
      bins: { git: 'g', npm: '/opt/bin/npm' },
      timeoutMs: 4321,
    };
    await acquireNpm(
      { type: 'npm', spec: '@acme/demo-plugin', registry: 'https://r.example.com' },
      context
    );
    const [file, args, options] = run.mock.calls[0] as unknown as [
      string,
      string[],
      { cwd: string; timeoutMs: number; env: NodeJS.ProcessEnv },
    ];
    expect(file).toBe('/opt/bin/npm');
    expect(args.slice(0, 5)).toEqual([
      'pack',
      '@acme/demo-plugin',
      '--json',
      '--ignore-scripts',
      '--pack-destination',
    ]);
    expect(args[args.indexOf('--registry') + 1]).toBe('https://r.example.com');
    expect(options.timeoutMs).toBe(4321);
    expect(options.cwd).toBe(process.cwd());
    expect(options.env?.npm_config_loglevel).toBe('error');
  });

  it('garbage on stdout is PluginAcquireError with the stderr', async () => {
    const run = fakeRun(() => ({ stdout: 'this is not json', stderr: 'npm error something' }));
    const context = makeContext(run);
    const error = await acquireNpm({ type: 'npm', spec: 'demo-plugin' }, context).catch(
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(PluginAcquireError);
    expect((error as Error).message).toContain('npm error something');
  });

  it('an empty array or an error object on stdout is PluginAcquireError', async () => {
    for (const stdout of ['[]', '{"error":{"code":"E404"}}', '', 'null']) {
      const context = makeContext(fakeRun(() => ({ stdout, stderr: '' })));
      await expect(
        acquireNpm({ type: 'npm', spec: 'demo-plugin' }, context)
      ).rejects.toBeInstanceOf(PluginAcquireError);
    }
  });

  it('a filename with a path in it is PluginAcquireError', async () => {
    for (const filename of ['../evil.tgz', '/tmp/evil.tgz', 'sub/evil.tgz']) {
      const run = packingRun(await makeTarball('demo-plugin', '1.2.3'), { filename });
      const context = makeContext(run);
      const error = await acquireNpm({ type: 'npm', spec: 'demo-plugin' }, context).catch(
        (e: Error) => e
      );
      expect(error).toBeInstanceOf(PluginAcquireError);
      expect((error as Error).message).toContain(JSON.stringify(filename));
      expect(listing(context.stagingDir)).toEqual([]);
    }
  });

  it('a spec that starts with - is PluginSourceError and run is not called', async () => {
    const run = fakeRun(() => ({ stdout: '[]', stderr: '' }));
    const context = makeContext(run);
    const error = await acquireNpm({ type: 'npm', spec: '--ignore-scripts=false' }, context).catch(
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(PluginSourceError);
    expect(run).not.toHaveBeenCalled();
  });

  it('a tarball that npm did not write is PluginAcquireError', async () => {
    const run = fakeRun(() => good('ghost-1.2.3.tgz'));
    const context = makeContext(run);
    await expect(acquireNpm({ type: 'npm', spec: 'demo-plugin' }, context)).rejects.toBeInstanceOf(
      PluginAcquireError
    );
  });

  it('a wrong integrity is PluginIntegrityError and leaves staging empty', async () => {
    const tarball = await makeTarball('@acme/demo-plugin', '1.2.3');
    const wrong = `sha512-${Buffer.alloc(64, 7).toString('base64')}`;
    const context = makeContext(packingRun(tarball, { integrity: wrong }));
    const error = await acquireNpm({ type: 'npm', spec: '@acme/demo-plugin' }, context).catch(
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(PluginIntegrityError);
    expect((error as Error).message).toContain('@acme/demo-plugin@1.2.3');
    expect(listing(context.stagingDir)).toEqual([]);
  });

  it('takes subdir', async () => {
    const src = join(tmp, 'sub-src');
    mkdirSync(join(src, 'package/plugins/demo'), { recursive: true });
    writeFileSync(join(src, 'package/plugins/demo/index.js'), 'module.exports = 1;\n');
    writeFileSync(join(src, 'package/README.md'), '# several\n');
    const out = join(tmp, 'sub.tgz');
    await runTar('tar', ['-czf', out, '-C', src, 'package']);
    const context = makeContext(packingRun(readFileSync(out)));
    const result = await acquireNpm(
      { type: 'npm', spec: '@acme/demo-plugin', subdir: 'plugins/demo' },
      context
    );
    expect(listing(context.stagingDir)).toEqual(['index.js']);
    expect(result.name).toBe('@acme/demo-plugin');
  });

  it('a non-ProcessError from run is wrapped as PluginAcquireError', async () => {
    const run = fakeRun(() => ({ stdout: '[]', stderr: '' }));
    run.mockImplementationOnce(async () => {
      throw new Error('spawn blew up');
    });
    const context = makeContext(run);
    const error = await acquireNpm({ type: 'npm', spec: 'demo-plugin' }, context).catch(
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(PluginAcquireError);
    expect((error as Error).message).toContain('spawn blew up');
  });
});
