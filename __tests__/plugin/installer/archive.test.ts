import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  extractTarGz,
  flattenPackageRoot,
  safeCleanup,
} from '../../../src/plugin/installer/archive.js';

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'xcli-core-archive-test-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('extractTarGz', () => {
  it('extracts tar.gz into target directory (runs tar -xzf without a shell)', async () => {
    const execFileAsync = promisify(execFile);
    const srcDir = join(tempDir, 'build');
    mkdirSync(join(srcDir, 'pkg', 'lib'), { recursive: true });
    writeFileSync(join(srcDir, 'pkg', 'index.js'), '// entry', 'utf-8');
    writeFileSync(join(srcDir, 'pkg', 'lib', 'x.js'), '// lib', 'utf-8');

    // Both the archive path and the target contain a space and a double quote:
    // a shell-string implementation would split or truncate them.
    const archiveDir = join(tempDir, 'arc ve "dir');
    mkdirSync(archiveDir, { recursive: true });
    const gzPath = join(archiveDir, 'pk g".tgz');
    await execFileAsync('tar', ['-czf', gzPath, '-C', srcDir, 'pkg']);

    const targetDir = join(tempDir, 'ext ract "ed');
    extractTarGz(gzPath, targetDir);

    expect(existsSync(join(targetDir, 'pkg', 'index.js'))).toBe(true);
    expect(readFileSync(join(targetDir, 'pkg', 'index.js'), 'utf-8')).toBe('// entry');
    expect(existsSync(join(targetDir, 'pkg', 'lib', 'x.js'))).toBe(true);
    expect(readFileSync(join(targetDir, 'pkg', 'lib', 'x.js'), 'utf-8')).toBe('// lib');
  });
});

describe('flattenPackageRoot', () => {
  it('flattens single package/ wrapper directory', () => {
    const pkgRoot = join(tempDir, 'package');
    mkdirSync(join(pkgRoot, 'src'), { recursive: true });
    writeFileSync(join(pkgRoot, 'index.js'), '// entry', 'utf-8');
    writeFileSync(join(pkgRoot, 'package.json'), '{}', 'utf-8');
    writeFileSync(join(pkgRoot, 'src', 'a.js'), '// a', 'utf-8');

    flattenPackageRoot(tempDir);

    expect(existsSync(join(tempDir, 'index.js'))).toBe(true);
    expect(existsSync(join(tempDir, 'package.json'))).toBe(true);
    expect(existsSync(join(tempDir, 'src', 'a.js'))).toBe(true);
    expect(existsSync(pkgRoot)).toBe(false);
  });

  it('is a no-op when there are multiple top-level entries', () => {
    writeFileSync(join(tempDir, 'a.txt'), 'a', 'utf-8');
    writeFileSync(join(tempDir, 'b.txt'), 'b', 'utf-8');

    flattenPackageRoot(tempDir);

    expect(existsSync(join(tempDir, 'a.txt'))).toBe(true);
    expect(existsSync(join(tempDir, 'b.txt'))).toBe(true);
  });
});
describe('safeCleanup', () => {
  it('removes existing directory', () => {
    const dir = join(tempDir, 'to-remove');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'a.txt'), 'a', 'utf-8');

    safeCleanup(dir);

    expect(existsSync(dir)).toBe(false);
  });

  it('does not throw when directory does not exist', () => {
    expect(() => safeCleanup(join(tempDir, 'never-existed'))).not.toThrow();
  });
});
