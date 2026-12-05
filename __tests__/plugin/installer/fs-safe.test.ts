import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  mkdtempSync,
  utimesSync,
} from 'node:fs';
import * as crypto from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  assertNoSymlinks,
  copyTree,
  makeStagingDir,
  moveIntoPlace,
  removeStaleLeftovers,
  validatePluginName,
} from '../../../src/plugin/installer/fs-safe.js';

// The random suffix is made controllable so that a name collision can be staged.
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, randomBytes: vi.fn(actual.randomBytes) };
});

const randomBytesMock = vi.mocked(crypto.randomBytes);

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'xcli-fs-safe-test-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function writeFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

describe('validatePluginName', () => {
  it.each(['baidu', 'my-plugin', 'a.b_c-1', 'A1', 'x'.repeat(128)])('accepts %s', (name) => {
    expect(validatePluginName(name)).toBe(name);
  });

  it.each([
    ['empty', ''],
    ['hidden', '.hidden'],
    ['dot', '.'],
    ['dotdot', '..'],
    ['trailing dot', 'foo.'],
    ['slash', 'a/b'],
    ['backslash', 'a\\b'],
    ['space', 'a b'],
    ['leading dash', '-x'],
    ['scoped', '@scope/name'],
    ['200 characters', 'a'.repeat(200)],
    ['control character', 'a\u0001b'],
    ['newline', 'a\nb'],
    // Windows refuses to create a directory with one of these names
    ['Windows reserved: con', 'con'],
    ['Windows reserved: NUL', 'NUL'],
    ['Windows reserved: aux with extension', 'aux.json'],
    ['Windows reserved: com1', 'com1'],
    ['Windows reserved: lpt9 with extension', 'lpt9.log'],
  ])('rejects %s', (_label, name) => {
    expect(() => validatePluginName(name)).toThrow(/^Invalid plugin name /);
  });

  it('names the offending value in the error', () => {
    expect(() => validatePluginName('@scope/name')).toThrow(
      'Invalid plugin name "@scope/name": use letters, digits, ".", "_" or "-"; it must not start or end with "."'
    );
  });
});

describe('makeStagingDir', () => {
  it('creates a hidden sibling of the target in the same parent', () => {
    const target = join(tempDir, 'plugins', 'baidu');

    const staging = makeStagingDir(target);

    expect(dirname(staging)).toBe(dirname(target));
    expect(existsSync(staging)).toBe(true);
    expect(readdirSync(staging)).toEqual([]);
    expect(basename(staging)).toMatch(/^\.baidu\.staging-[0-9a-f]{6}$/);
  });

  it('creates the parent directory when it does not exist', () => {
    const target = join(tempDir, 'a', 'b', 'plugin');

    const staging = makeStagingDir(target);

    expect(existsSync(dirname(target))).toBe(true);
    expect(existsSync(staging)).toBe(true);
  });

  it('returns a different directory on each call', () => {
    const target = join(tempDir, 'plugin');

    expect(makeStagingDir(target)).not.toBe(makeStagingDir(target));
  });

  it('never hands out a directory that already exists', () => {
    const target = join(tempDir, 'plugin');
    // What a killed install left under the name the first draw will pick.
    const stale = join(tempDir, '.plugin.staging-abcdef');
    mkdirSync(stale);
    writeFileSync(join(stale, 'half-written.js'), 'stale');
    randomBytesMock.mockReturnValueOnce(Buffer.from('abcdef', 'hex'));

    const staging = makeStagingDir(target);

    expect(staging).not.toBe(stale);
    expect(readdirSync(staging)).toEqual([]);
    expect(existsSync(join(stale, 'half-written.js'))).toBe(true);
  });
});

describe('moveIntoPlace', () => {
  it('renames the staging directory to a new target', () => {
    const target = join(tempDir, 'plugins', 'baidu');
    const staging = makeStagingDir(target);
    writeFile(join(staging, 'index.js'), 'new');

    moveIntoPlace(staging, target);

    expect(existsSync(staging)).toBe(false);
    expect(readFileSync(join(target, 'index.js'), 'utf8')).toBe('new');
  });

  it('replaces an existing target and leaves no staging path behind', () => {
    const target = join(tempDir, 'plugins', 'baidu');
    writeFile(join(target, 'old.txt'), 'old');
    const staging = makeStagingDir(target);
    writeFile(join(staging, 'new.txt'), 'new');

    moveIntoPlace(staging, target);

    expect(existsSync(staging)).toBe(false);
    expect(existsSync(join(target, 'old.txt'))).toBe(false);
    expect(readdirSync(target)).toEqual(['new.txt']);
    expect(readdirSync(dirname(target))).toEqual(['baidu']);
  });

  it('puts the previous copy back when the new one cannot be moved in', () => {
    const target = join(tempDir, 'plugins', 'baidu');
    writeFile(join(target, 'old.txt'), 'old');
    const staging = join(tempDir, 'plugins', '.baidu.staging-000000'); // does not exist

    expect(() => moveIntoPlace(staging, target)).toThrow();

    expect(readFileSync(join(target, 'old.txt'), 'utf8')).toBe('old');
    expect(readdirSync(dirname(target))).toEqual(['baidu']);
  });
});

describe('removeStaleLeftovers', () => {
  function leftovers(parent: string): string[] {
    return readdirSync(parent).sort();
  }

  it('removes staging and previous directories that have not been touched for an hour', () => {
    const target = join(tempDir, 'plugins', 'baidu');
    for (const name of ['.baidu.staging-0a0b0c', '.other.previous-0d0e0f']) {
      mkdirSync(join(tempDir, 'plugins', name), { recursive: true });
    }
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    for (const name of leftovers(join(tempDir, 'plugins'))) {
      const full = join(tempDir, 'plugins', name);
      writeFileSync(join(full, 'x.js'), 'x');
      utimesSync(full, twoHoursAgo, twoHoursAgo);
    }

    expect(removeStaleLeftovers(target, 60 * 60 * 1000)).toBe(2);
    expect(existsSync(join(tempDir, 'plugins'))).toBe(true);
    expect(leftovers(join(tempDir, 'plugins'))).toEqual([]);
  });

  it('leaves recent ones alone — another install may be using them', () => {
    const target = join(tempDir, 'plugins', 'baidu');
    mkdirSync(join(tempDir, 'plugins', '.baidu.staging-0a0b0c'), { recursive: true });

    expect(removeStaleLeftovers(target, 60 * 60 * 1000)).toBe(0);
    expect(leftovers(join(tempDir, 'plugins'))).toEqual(['.baidu.staging-0a0b0c']);
  });

  it('touches nothing that is not a staging or previous directory', () => {
    const target = join(tempDir, 'plugins', 'baidu');
    writeFile(join(tempDir, 'plugins', 'baidu', 'index.js'), 'x');
    writeFile(join(tempDir, 'plugins', '.installed-plugins.json'), '{}');
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(join(tempDir, 'plugins', 'baidu'), old, old);

    expect(removeStaleLeftovers(target, 0)).toBe(0);
    expect(leftovers(join(tempDir, 'plugins'))).toEqual(['.installed-plugins.json', 'baidu']);
  });

  it('is a no-op when the plugins directory does not exist yet', () => {
    expect(removeStaleLeftovers(join(tempDir, 'nowhere', 'baidu'))).toBe(0);
    expect(existsSync(join(tempDir, 'nowhere'))).toBe(false);
  });
});

describe('assertNoSymlinks', () => {
  it('passes on a clean tree', () => {
    const dir = join(tempDir, 'plugin');
    writeFile(join(dir, 'index.js'), 'x');
    writeFile(join(dir, 'lib', 'deep', 'y.js'), 'y');

    expect(() => assertNoSymlinks(dir)).not.toThrow();
  });

  it('throws naming the entry for a symlinked file', () => {
    const dir = join(tempDir, 'plugin');
    const real = join(tempDir, 'real.txt');
    writeFile(real, 'real');
    writeFile(join(dir, 'lib', 'a.js'), 'a');
    symlinkSync(real, join(dir, 'lib', 'link.txt'));

    expect(() => assertNoSymlinks(dir)).toThrow(
      'Refusing to install: lib/link.txt is a symbolic link'
    );
  });

  it('throws naming the entry for a symlinked directory', () => {
    const dir = join(tempDir, 'plugin');
    const elsewhere = join(tempDir, 'elsewhere');
    writeFile(join(elsewhere, 'secret.js'), 'secret');
    mkdirSync(dir, { recursive: true });
    symlinkSync(elsewhere, join(dir, 'linked-dir'), 'dir');

    expect(() => assertNoSymlinks(dir)).toThrow(
      'Refusing to install: linked-dir is a symbolic link'
    );
  });

  it('throws when the directory itself is a symlink', () => {
    const real = join(tempDir, 'real-plugin');
    writeFile(join(real, 'index.js'), 'x');
    const link = join(tempDir, 'link-plugin');
    symlinkSync(real, link, 'dir');

    expect(() => assertNoSymlinks(link)).toThrow('Refusing to install: . is a symbolic link');
  });
});

describe('copyTree', () => {
  function makeSource(root: string): void {
    writeFile(join(root, 'index.js'), 'entry');
    writeFile(join(root, 'lib', 'x.js'), 'x');
    writeFile(join(root, '.git', 'config'), '[core]');
    writeFile(join(root, 'nested', '.git', 'HEAD'), 'ref');
    writeFile(join(root, 'docs', 'readme.md'), 'docs');
    writeFile(join(root, 'node_modules', 'dep', 'index.js'), 'dep');
  }

  it('copies nested content', () => {
    const src = join(tempDir, 'src');
    const dest = join(tempDir, 'dest');
    makeSource(src);

    copyTree(src, dest);

    expect(readFileSync(join(dest, 'index.js'), 'utf8')).toBe('entry');
    expect(readFileSync(join(dest, 'lib', 'x.js'), 'utf8')).toBe('x');
    expect(readFileSync(join(dest, 'docs', 'readme.md'), 'utf8')).toBe('docs');
  });

  it('skips .git at any depth', () => {
    const src = join(tempDir, 'src');
    const dest = join(tempDir, 'dest');
    makeSource(src);

    copyTree(src, dest);

    expect(existsSync(join(dest, '.git'))).toBe(false);
    expect(existsSync(join(dest, 'nested', '.git'))).toBe(false);
    expect(existsSync(join(dest, 'docs', 'readme.md'))).toBe(true);
  });

  it('does not let a source path that contains .git reject everything', () => {
    const src = join(tempDir, '.git', 'worktree', 'pkg');
    const dest = join(tempDir, 'dest');
    writeFile(join(src, 'index.js'), 'entry');

    copyTree(src, dest);

    expect(existsSync(join(dest, 'index.js'))).toBe(true);
  });

  it('honours exclude with / -separated relative paths', () => {
    const src = join(tempDir, 'src');
    const dest = join(tempDir, 'dest');
    makeSource(src);
    const seen: string[] = [];

    copyTree(src, dest, {
      exclude: (rel) => {
        seen.push(rel);
        return rel === 'node_modules' || rel === 'docs';
      },
    });

    expect(seen).toContain('lib');
    expect(seen).toContain('lib/x.js');
    expect(existsSync(join(dest, 'node_modules'))).toBe(false);
    expect(existsSync(join(dest, 'docs'))).toBe(false);
    expect(existsSync(join(dest, 'index.js'))).toBe(true);
  });

  it('copies symlinks as symlinks instead of following them', () => {
    const src = join(tempDir, 'src');
    const dest = join(tempDir, 'dest');
    const outside = join(tempDir, 'outside');
    writeFile(outside, 'outside');
    writeFile(join(src, 'index.js'), 'entry');
    symlinkSync(outside, join(src, 'link.js'));

    copyTree(src, dest);

    expect(() => assertNoSymlinks(dest)).toThrow('Refusing to install: link.js is a symbolic link');
  });
});
