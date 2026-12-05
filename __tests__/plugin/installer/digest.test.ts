import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { treeDigest } from '../../../src/plugin/installer/digest.js';

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'xcli-digest-test-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function write(relative: string, content: string): void {
  mkdirSync(join(tempDir, 'a', relative, '..'), { recursive: true });
  writeFileSync(join(tempDir, 'a', relative), content);
}

function writeBoth(relative: string, content: string): void {
  for (const root of ['a', 'b']) {
    mkdirSync(join(tempDir, root, relative, '..'), { recursive: true });
    writeFileSync(join(tempDir, root, relative), content);
  }
}

describe('treeDigest', () => {
  it('is the same for two directories with the same files', () => {
    writeBoth('index.js', 'module.exports = 1;');
    writeBoth('lib/x.js', '// x');

    expect(treeDigest(join(tempDir, 'a'))).toBe(treeDigest(join(tempDir, 'b')));
    expect(treeDigest(join(tempDir, 'a'))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('does not depend on timestamps', () => {
    write('index.js', 'a');
    const before = treeDigest(join(tempDir, 'a'));
    const later = new Date(Date.now() + 100_000);
    utimesSync(join(tempDir, 'a', 'index.js'), later, later);

    expect(treeDigest(join(tempDir, 'a'))).toBe(before);
  });

  it('changes with a file\u2019s content', () => {
    write('index.js', 'a');
    const before = treeDigest(join(tempDir, 'a'));
    write('index.js', 'b');

    expect(treeDigest(join(tempDir, 'a'))).not.toBe(before);
  });

  it('changes with a file\u2019s name or place', () => {
    write('lib/x.js', 'x');
    const before = treeDigest(join(tempDir, 'a'));
    rmSync(join(tempDir, 'a', 'lib', 'x.js'));
    write('lib/y.js', 'x');

    expect(treeDigest(join(tempDir, 'a'))).not.toBe(before);
  });

  it('ignores node_modules and .git', () => {
    write('index.js', 'a');
    const before = treeDigest(join(tempDir, 'a'));
    write('node_modules/dep/index.js', 'dep');
    write('.git/config', '[core]');

    expect(treeDigest(join(tempDir, 'a'))).toBe(before);
  });

  it('follows a symlink\u2019s target, not what is behind it', () => {
    writeFileSync(join(tempDir, 'target.js'), 't');
    write('index.js', 'a');
    symlinkSync(join(tempDir, 'target.js'), join(tempDir, 'a', 'link.js'));
    const before = treeDigest(join(tempDir, 'a'));
    writeFileSync(join(tempDir, 'target.js'), 'changed');

    expect(treeDigest(join(tempDir, 'a'))).toBe(before);
    rmSync(join(tempDir, 'a', 'link.js'));
    symlinkSync(join(tempDir, 'elsewhere.js'), join(tempDir, 'a', 'link.js'));
    expect(treeDigest(join(tempDir, 'a'))).not.toBe(before);
  });

  it('is a digest of an empty directory, and does not throw for a missing one', () => {
    mkdirSync(join(tempDir, 'a'));
    const empty = treeDigest(join(tempDir, 'a'));

    expect(empty).toMatch(/^[0-9a-f]{64}$/);
    expect(treeDigest(join(tempDir, 'missing'))).toBe(empty);
  });
});
