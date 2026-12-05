import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginNotFoundError, PluginSourceError } from '../../../src/plugin/installer/errors.js';
import { acquireLocal } from '../../../src/plugin/installer/local.js';
import type { AcquireContext } from '../../../src/plugin/installer/types.js';

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xcli-local-'));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function write(root: string, files: Record<string, string>): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

function makeContext(): AcquireContext {
  const stagingDir = join(tmp, 'staging');
  const workDir = join(tmp, 'work');
  mkdirSync(stagingDir);
  mkdirSync(workDir);
  return {
    stagingDir,
    workDir,
    fetch,
    run: async () => ({ stdout: '', stderr: '' }),
    timeoutMs: 1_000,
    io: { input: process.stdin, output: process.stdout },
    bins: { git: 'git', npm: 'npm' },
  };
}

const listing = (dir: string): string[] => readdirSync(dir).sort();

describe('acquireLocal', () => {
  it('copies the directory and reports name and version', async () => {
    const source = write(join(tmp, 'plugin'), {
      'index.js': 'module.exports = 1;\n',
      'package.json': '{"name":"demo-plugin","version":"1.4.0"}',
      'lib/helper.js': 'module.exports = 2;\n',
    });
    const context = makeContext();
    const result = await acquireLocal({ type: 'local', dir: source }, context);
    expect(listing(context.stagingDir)).toEqual(['index.js', 'lib', 'package.json']);
    expect(readFileSync(join(context.stagingDir, 'lib/helper.js'), 'utf8')).toBe(
      'module.exports = 2;\n'
    );
    expect(result).toEqual({ name: 'demo-plugin', version: '1.4.0' });
    expect(existsSync(join(source, 'index.js'))).toBe(true);
  });

  it('reports no name or version without a package.json', async () => {
    const source = write(join(tmp, 'plugin'), { 'index.js': 'module.exports = 1;\n' });
    const result = await acquireLocal({ type: 'local', dir: source }, makeContext());
    expect(result).toEqual({ name: undefined, version: undefined });
  });

  it('drops .git at the top and nested', async () => {
    const source = write(join(tmp, 'plugin'), {
      'index.js': 'module.exports = 1;\n',
      '.git/config': '[core]\n',
      '.git/objects/ab/cdef': 'x',
      'vendor/lib/.git/HEAD': 'ref: refs/heads/main\n',
      'vendor/lib/index.js': 'module.exports = 3;\n',
      '.github/workflows/ci.yml': 'name: ci\n',
    });
    const context = makeContext();
    await acquireLocal({ type: 'local', dir: source }, context);
    expect(existsSync(join(context.stagingDir, '.git'))).toBe(false);
    expect(existsSync(join(context.stagingDir, 'vendor/lib/.git'))).toBe(false);
    expect(listing(context.stagingDir)).toEqual(['.github', 'index.js', 'vendor']);
    expect(existsSync(join(context.stagingDir, '.github/workflows/ci.yml'))).toBe(true);
  });

  it('copies node_modules', async () => {
    const source = write(join(tmp, 'plugin'), {
      'index.js': 'module.exports = 1;\n',
      'node_modules/left-pad/index.js': 'module.exports = (s) => s;\n',
    });
    const context = makeContext();
    await acquireLocal({ type: 'local', dir: source }, context);
    expect(existsSync(join(context.stagingDir, 'node_modules/left-pad/index.js'))).toBe(true);
  });

  it('takes subdir', async () => {
    const source = write(join(tmp, 'repo'), {
      'README.md': '# repo\n',
      'plugins/demo/index.js': 'module.exports = 1;\n',
      'plugins/demo/package.json': '{"name":"demo-plugin","version":"0.2.0"}',
    });
    const context = makeContext();
    const result = await acquireLocal(
      { type: 'local', dir: source, subdir: 'plugins/demo' },
      context
    );
    expect(listing(context.stagingDir)).toEqual(['index.js', 'package.json']);
    expect(result.name).toBe('demo-plugin');
  });

  it('a directory that does not exist is PluginNotFoundError', async () => {
    const missing = join(tmp, 'nowhere');
    const context = makeContext();
    const error = await acquireLocal({ type: 'local', dir: missing }, context).catch(
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(PluginNotFoundError);
    expect((error as Error).message).toBe(`Local directory does not exist: ${missing}`);
  });

  it('a missing subdir is PluginNotFoundError naming the root', async () => {
    const source = write(join(tmp, 'plugin'), { 'index.js': 'module.exports = 1;\n' });
    const context = makeContext();
    const error = await acquireLocal({ type: 'local', dir: source, subdir: 'nope' }, context).catch(
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(PluginNotFoundError);
    expect((error as Error).message).toContain(join(source, 'nope'));
  });

  it('a file is PluginSourceError', async () => {
    const source = write(join(tmp, 'plugin'), { 'index.js': 'module.exports = 1;\n' });
    const context = makeContext();
    const error = await acquireLocal(
      { type: 'local', dir: join(source, 'index.js') },
      context
    ).catch((e: Error) => e);
    expect(error).toBeInstanceOf(PluginSourceError);
    expect(listing(context.stagingDir)).toEqual([]);
  });

  it('keeps symbolic links as symbolic links', async () => {
    const target = write(join(tmp, 'shared'), { 'data.txt': 'shared\n' });
    const source = write(join(tmp, 'plugin'), { 'index.js': 'module.exports = 1;\n' });
    symlinkSync(target, join(source, 'linked-dir'));
    symlinkSync('index.js', join(source, 'linked-file'));
    const context = makeContext();
    await acquireLocal({ type: 'local', dir: source }, context);
    const link = join(context.stagingDir, 'linked-dir');
    expect(existsSync(link)).toBe(true);
    expect((await import('node:fs')).lstatSync(link).isSymbolicLink()).toBe(true);
    expect(
      (await import('node:fs')).lstatSync(join(context.stagingDir, 'linked-file')).isSymbolicLink()
    ).toBe(true);
    expect(readFileSync(join(context.stagingDir, 'linked-file'), 'utf8')).toBe(
      'module.exports = 1;\n'
    );
  });
});
