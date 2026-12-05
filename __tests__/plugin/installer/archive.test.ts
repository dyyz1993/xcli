import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  extractTarGz,
  flattenPackageRoot,
  safeCleanup,
  singleRootDir,
  unpackArchive,
} from '../../../src/plugin/installer/archive.js';
import { PluginNotFoundError } from '../../../src/plugin/installer/errors.js';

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

/** Pack `from` (a directory holding the archive's top level) into `<name>.tgz` or `<name>.tar`. */
function pack(from: string, name: string, gz = true): string {
  const archive = join(tempDir, name);
  execFileSync('tar', gz ? ['-czf', archive, '-C', from, '.'] : ['-cf', archive, '-C', from, '.'], {
    stdio: 'pipe',
  });
  return archive;
}

function npmStyleTarball(): string {
  const src = join(tempDir, 'npm-src');
  mkdirSync(join(src, 'package', 'packages', 'a'), { recursive: true });
  mkdirSync(join(src, 'package', 'packages', 'b'), { recursive: true });
  writeFileSync(join(src, 'package', 'index.js'), '// root plugin');
  writeFileSync(join(src, 'package', 'package.json'), '{"name":"root-plugin","version":"1.0.0"}');
  writeFileSync(join(src, 'package', 'packages', 'a', 'index.js'), '// a');
  writeFileSync(join(src, 'package', 'packages', 'b', 'index.js'), '// b');
  return pack(src, 'npm.tgz');
}

describe('singleRootDir', () => {
  it('is the one directory when there is exactly one and no files', () => {
    mkdirSync(join(tempDir, 'x', 'package'), { recursive: true });
    expect(singleRootDir(join(tempDir, 'x'))).toBe('package');
    writeFileSync(join(tempDir, 'x', 'README.md'), 'x');
    expect(singleRootDir(join(tempDir, 'x'))).toBeUndefined();
  });

  it('is undefined for several directories, or none', () => {
    mkdirSync(join(tempDir, 'y', 'a'), { recursive: true });
    mkdirSync(join(tempDir, 'y', 'b'), { recursive: true });
    expect(singleRootDir(join(tempDir, 'y'))).toBeUndefined();
    mkdirSync(join(tempDir, 'empty'));
    expect(singleRootDir(join(tempDir, 'empty'))).toBeUndefined();
  });
});

describe('unpackArchive', () => {
  it('unwraps an npm-style package/ and gives the root', () => {
    const root = unpackArchive(
      npmStyleTarball(),
      join(tempDir, 'out'),
      '.tgz',
      undefined,
      'pkg@1.0.0'
    );

    expect(root).toBe(join(tempDir, 'out'));
    expect(existsSync(join(root, 'index.js'))).toBe(true);
    expect(existsSync(join(root, 'package'))).toBe(false);
  });

  it('takes a subdirectory below the unwrapped root', () => {
    const root = unpackArchive(
      npmStyleTarball(),
      join(tempDir, 'out'),
      '.tgz',
      'packages/a',
      'pkg@1.0.0'
    );

    expect(readFileSync(join(root, 'index.js'), 'utf-8')).toBe('// a');
  });

  it('takes the whole archive when the subdirectory is the wrapper itself', () => {
    // A tarball whose one directory is the plugin, under a name of its own.
    const src = join(tempDir, 'dist-src');
    mkdirSync(join(src, 'dist'), { recursive: true });
    writeFileSync(join(src, 'dist', 'index.js'), '// built plugin');
    const root = unpackArchive(
      pack(src, 'dist.tgz'),
      join(tempDir, 'out'),
      '.tgz',
      'dist',
      'pkg@2.0.0'
    );

    expect(readFileSync(join(root, 'index.js'), 'utf-8')).toBe('// built plugin');
  });

  it('leaves an archive with several top-level entries as it is', () => {
    const src = join(tempDir, 'flat-src');
    mkdirSync(src);
    writeFileSync(join(src, 'index.js'), '// flat');
    writeFileSync(join(src, 'README.md'), 'x');
    const root = unpackArchive(
      pack(src, 'flat.tgz'),
      join(tempDir, 'out'),
      '.tgz',
      undefined,
      'pkg'
    );

    expect(existsSync(join(root, 'README.md'))).toBe(true);
  });

  it('says which subdirectory is missing, and where', () => {
    const out = join(tempDir, 'out');
    expect(() =>
      unpackArchive(npmStyleTarball(), out, '.tgz', 'packages/zzz', 'pkg@1.0.0')
    ).toThrow(new PluginNotFoundError('Directory "packages/zzz" does not exist in pkg@1.0.0'));
  });

  it('reads a plain .tar without -z', () => {
    const src = join(tempDir, 'tar-src');
    mkdirSync(join(src, 'plugin'), { recursive: true });
    writeFileSync(join(src, 'plugin', 'index.js'), '// plain');
    const root = unpackArchive(
      pack(src, 'plain.tar', false),
      join(tempDir, 'out'),
      '.tar',
      undefined,
      'x'
    );

    expect(readFileSync(join(root, 'index.js'), 'utf-8')).toBe('// plain');
  });

  it('overwrites nothing: the directory it unpacks into may already exist', () => {
    const archive = npmStyleTarball();
    const out = join(tempDir, 'out');
    unpackArchive(archive, out, '.tgz', undefined, 'pkg');
    unpackArchive(archive, out, '.tgz', undefined, 'pkg');

    expect(existsSync(join(out, 'index.js'))).toBe(true);
  });
});
