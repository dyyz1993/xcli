import { readdirSync, cpSync, rmSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Extract a `.tar.gz` archive into the target directory by running `tar`
 * (`tar -xzf <archive> -C <target>`) without a shell: the paths are passed as
 * an argument array, so spaces and quotes in them are safe. Creates the
 * target directory if it does not exist.
 */
export function extractTarGz(tarballPath: string, targetDir: string): void {
  mkdirSync(targetDir, { recursive: true });
  execFileSync('tar', ['-xzf', tarballPath, '-C', targetDir], { stdio: 'pipe' });
}

/**
 * Flatten a single nested `package/` directory produced by npm tarballs.
 *
 * If `targetDir` contains exactly one subdirectory and no files, the contents
 * of that subdirectory are moved up one level and the wrapper is removed.
 * In all other cases the directory is left unchanged.
 */
export function flattenPackageRoot(targetDir: string): void {
  const entries = readdirSync(targetDir, { withFileTypes: true });
  const dirs = entries.filter((e) => e.isDirectory());
  const files = entries.filter((e) => !e.isDirectory());

  if (dirs.length !== 1 || files.length > 0) return;

  const pkgDir = resolve(targetDir, dirs[0].name);
  const items = readdirSync(pkgDir);
  for (const item of items) {
    const src = resolve(pkgDir, item);
    const dst = resolve(targetDir, item);
    cpSync(src, dst, { recursive: true, force: true });
  }
  rmSync(pkgDir, { recursive: true, force: true });
}

/**
 * Remove a directory tree, swallowing any errors (e.g. ENOENT, EPERM).
 * Useful in `finally` blocks where cleanup must not throw.
 */
export function safeCleanup(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
