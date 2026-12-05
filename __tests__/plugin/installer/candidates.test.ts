import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
    const dir = plugin('a', { name: 42, version: '', private: true });
    expect(readPluginPackage(dir)).toEqual({});
    expect(readPluginPackage(plugin('b'))).toBeUndefined();
    mkdirSync(join(tempDir, 'c'));
    writeFileSync(join(tempDir, 'c', 'package.json'), '{not json');
    expect(readPluginPackage(join(tempDir, 'c'))).toBeUndefined();
  });
});

describe('findPluginCandidates', () => {
  it('is the root itself when the root is a plugin, and looks no further', () => {
    plugin('', { name: 'root', version: '0.1.0' });
    plugin('nested/inner');

    expect(findPluginCandidates(tempDir)).toEqual([
      { name: 'root', subdir: '', version: '0.1.0', description: undefined },
    ]);
  });

  it('finds the plugins below the root, whatever their depth, and sorts them by name', () => {
    plugin('zeta');
    plugin('packages/beta');
    plugin('packages/alpha');
    plugin('packages/alpha/inner-should-not-count');

    const found = findPluginCandidates(tempDir);

    expect(names(found)).toEqual(['alpha@packages/alpha', 'beta@packages/beta', 'zeta@zeta']);
  });

  it('does not descend into a plugin it found: its subdirectories belong to it', () => {
    plugin('packages/a');
    plugin('packages/a/lib');

    expect(names(findPluginCandidates(tempDir))).toEqual(['a@packages/a']);
  });

  it('skips directories that never hold a plugin of their own, and hidden ones', () => {
    for (const skip of ['node_modules', 'dist', 'build', 'docs', 'examples', 'test', '__tests__']) {
      plugin(`${skip}/x`);
    }
    plugin('.hidden/x');
    plugin('real');

    expect(names(findPluginCandidates(tempDir))).toEqual(['real@real']);
  });

  it('names a plugin after its package without the scope, else after its directory', () => {
    plugin('packages/tools', { name: '@acme/tools', version: '2.0.0', description: 'Does things' });
    plugin('plain');

    expect(findPluginCandidates(tempDir)).toEqual([
      { name: 'plain', subdir: 'plain', version: undefined, description: undefined },
      {
        name: 'tools',
        subdir: 'packages/tools',
        version: '2.0.0',
        description: 'Does things',
      },
    ]);
  });

  it('does not follow symbolic links', () => {
    const real = plugin('real');
    mkdirSync(join(tempDir, 'link-here'));
    symlinkSync(real, join(tempDir, 'link-here', 'linked'), 'dir');

    expect(names(findPluginCandidates(tempDir))).toEqual(['real@real']);
  });

  it('looks only as deep as maxDepth', () => {
    plugin('a/b/c/deep');

    expect(findPluginCandidates(tempDir, { maxDepth: 3 })).toEqual([]);
    expect(names(findPluginCandidates(tempDir, { maxDepth: 4 }))).toEqual(['deep@a/b/c/deep']);
  });

  it('is empty for a root that does not exist', () => {
    expect(findPluginCandidates(join(tempDir, 'missing'))).toEqual([]);
  });
});
