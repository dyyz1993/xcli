import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  findPluginCandidates,
  isPluginRoot,
  readPluginPackage,
} from '../../../src/plugin/installer/candidates.js';

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'xcli-candidates-test-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function plugin(relative: string, pkg?: Record<string, unknown>, entry = 'index.js'): string {
  const dir = join(tempDir, relative);
  mkdirSync(dirname(join(dir, entry)), { recursive: true });
  writeFileSync(join(dir, entry), '// entry');
  if (pkg) writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  return dir;
}

function files(...relative: string[]): void {
  for (const entry of relative) {
    mkdirSync(join(tempDir, entry, '..'), { recursive: true });
    writeFileSync(join(tempDir, entry), 'x');
  }
}

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    mkdirSync(dirname(join(tempDir, dir, relative)), { recursive: true });
    writeFileSync(join(tempDir, dir, relative), content);
  }
}

const names = (found: { name: string; subdir: string }[]): string[] =>
  found.map((c) => (c.subdir ? `${c.name}@${c.subdir}` : c.name));

describe('isPluginRoot', () => {
  it('is true for a directory with an index.ts or an index.js', () => {
    expect(isPluginRoot(plugin('a', undefined, 'index.ts'))).toBe(true);
    expect(isPluginRoot(plugin('b', undefined, 'index.js'))).toBe(true);
  });

  it('is false without one, as the loader would skip it too', () => {
    expect(isPluginRoot(plugin('c', undefined, 'src/index.ts'))).toBe(false);
    files('d/index.mjs', 'd/index.cjs');
    expect(isPluginRoot(join(tempDir, 'd'))).toBe(false);
    expect(isPluginRoot(join(tempDir, 'missing'))).toBe(false);
  });
});

describe('readPluginPackage', () => {
  it('reads name, version and description', () => {
    const dir = plugin('a', { name: '@acme/tools', version: '1.2.3', description: 'Tools' });
    expect(readPluginPackage(dir)).toEqual({
      name: '@acme/tools',
      version: '1.2.3',
      description: 'Tools',
    });
  });

  it('ignores fields that are not strings, and is undefined without a readable package.json', () => {
    expect(readPluginPackage(plugin('d'))).toBeUndefined();
    writeFileSync(join(tempDir, 'd', 'package.json'), '[]');
    expect(readPluginPackage(join(tempDir, 'd'))).toBeUndefined();
    const dir = plugin('a', { name: 42, version: '', private: true });
    expect(readPluginPackage(dir)).toEqual({});
    expect(readPluginPackage(plugin('b'))).toBeUndefined();
    mkdirSync(join(tempDir, 'c'));
    writeFileSync(join(tempDir, 'c', 'package.json'), '{not json');
    expect(readPluginPackage(join(tempDir, 'c'))).toBeUndefined();
  });
});

describe('findPluginCandidates', () => {
  it('is the root itself with an entry file alone: the source names it, so it needs no package.json', () => {
    plugin('');
    plugin('nested/inner', { name: 'inner' });

    expect(findPluginCandidates(tempDir)).toEqual([
      { name: basename(tempDir), subdir: '', version: undefined, description: undefined },
    ]);
  });

  it('does not take the lib directory of a package that is no plugin: it has no package.json of its own', () => {
    files('package.json');
    plugin('lib');
    plugin('lib/utils');

    expect(findPluginCandidates(tempDir)).toEqual([]);
  });

  it('does not list the source directory of a package that has no entry file of its own', () => {
    files('package.json');
    plugin('packages/alpha', { name: 'alpha', version: '1.0.0' });
    plugin('packages/beta', { name: 'beta', version: '2.0.0' });
    writeFiles('packages/gamma', { 'package.json': JSON.stringify({ name: 'gamma' }) });
    plugin('packages/gamma/src');

    expect(names(findPluginCandidates(tempDir))).toEqual([
      'alpha@packages/alpha',
      'beta@packages/beta',
    ]);
  });

  it('a directory below the root with an entry file and a package.json is a candidate', () => {
    files('package.json');
    plugin('lib', { name: '@acme/lib', version: '3.0.0' });

    expect(findPluginCandidates(tempDir)).toEqual([
      { name: 'lib', subdir: 'lib', version: '3.0.0', description: undefined },
    ]);
  });

  it('a package.json that does not parse does not make a directory a candidate', () => {
    plugin('broken');
    writeFileSync(join(tempDir, 'broken', 'package.json'), '{not json');
    plugin('array');
    writeFileSync(join(tempDir, 'array', 'package.json'), '[1]');

    expect(findPluginCandidates(tempDir)).toEqual([]);
  });
  it('is the root itself when the root is a plugin, and looks no further', () => {
    plugin('', { name: 'root', version: '0.1.0' });
    plugin('nested/inner', { name: 'inner' });

    expect(findPluginCandidates(tempDir)).toEqual([
      { name: 'root', subdir: '', version: '0.1.0', description: undefined },
    ]);
  });

  it('finds the plugins below the root, whatever their depth, and sorts them by name', () => {
    plugin('zeta', { name: 'zeta' });
    plugin('packages/beta', { name: 'beta' });
    plugin('packages/alpha', { name: 'alpha' });
    plugin('packages/alpha/inner-should-not-count', { name: 'inner-should-not-count' });

    const found = findPluginCandidates(tempDir);

    expect(names(found)).toEqual(['alpha@packages/alpha', 'beta@packages/beta', 'zeta@zeta']);
  });

  it('does not descend into a plugin it found: its subdirectories belong to it', () => {
    plugin('packages/a', { name: 'a' });
    plugin('packages/a/lib', { name: 'lib' });

    expect(names(findPluginCandidates(tempDir))).toEqual(['a@packages/a']);
  });

  it('skips directories that never hold a plugin of their own, and hidden ones', () => {
    for (const skip of ['node_modules', 'dist', 'build', 'docs', 'examples', 'test', '__tests__']) {
      plugin(`${skip}/x`);
    }
    plugin('.hidden/x');
    plugin('real', { name: 'real' });

    expect(names(findPluginCandidates(tempDir))).toEqual(['real@real']);
  });

  it('names a plugin after its package without the scope, else after its directory', () => {
    plugin('packages/tools', { name: '@acme/tools', version: '2.0.0', description: 'Does things' });
    plugin('plain', { version: '0.0.1' });

    expect(findPluginCandidates(tempDir)).toEqual([
      { name: 'plain', subdir: 'plain', version: '0.0.1', description: undefined },
      {
        name: 'tools',
        subdir: 'packages/tools',
        version: '2.0.0',
        description: 'Does things',
      },
    ]);
  });

  it('does not follow symbolic links', () => {
    const real = plugin('real', { name: 'real' });
    mkdirSync(join(tempDir, 'link-here'));
    symlinkSync(real, join(tempDir, 'link-here', 'linked'), 'dir');

    expect(names(findPluginCandidates(tempDir))).toEqual(['real@real']);
  });

  it('looks only as deep as maxDepth', () => {
    plugin('a/b/c/deep', { name: 'deep' });

    expect(findPluginCandidates(tempDir, { maxDepth: 3 })).toEqual([]);
    expect(names(findPluginCandidates(tempDir, { maxDepth: 4 }))).toEqual(['deep@a/b/c/deep']);
  });

  it('goes on below a directory that has an entry file but no package.json', () => {
    plugin('holder');
    plugin('holder/inner', { name: 'inner' });

    expect(names(findPluginCandidates(tempDir))).toEqual(['inner@holder/inner']);
  });

  it('is empty for a root that does not exist', () => {
    expect(findPluginCandidates(join(tempDir, 'missing'))).toEqual([]);
  });
});
