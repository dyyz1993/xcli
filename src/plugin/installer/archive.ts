import { readdirSync, rmSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PluginNotFoundError } from './errors.js';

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

/** What a plain `.tar` is; every other archive this installer reads is `.tar.gz`. */
export type ArchiveExtension = '.tgz' | '.tar.gz' | '.tar';

/**
 * Extract an archive into `targetDir` by running `tar` without a shell: the
 * paths are passed as an argument array, so spaces and quotes in them are
 * safe. A plain `.tar` is read without `-z`. Creates `targetDir` if needed.
 */
export function extractArchive(
  archive: string,
  targetDir: string,
  extension: ArchiveExtension
): void {
  mkdirSync(targetDir, { recursive: true });
  if (extension === '.tar') {
    execFileSync('tar', ['-xf', archive, '-C', targetDir], { stdio: 'pipe' });
    return;
  }
  execFileSync('tar', ['-xzf', archive, '-C', targetDir], { stdio: 'pipe' });
}

/**
 * The one directory `dir` holds, when it holds exactly one directory and no
 * files — the `package/` an npm tarball is wrapped in.
 */
export function singleRootDir(dir: string): string | undefined {
  const entries = readdirSync(dir, { withFileTypes: true });
  const dirs = entries.filter((e) => e.isDirectory());
  const files = entries.filter((e) => !e.isDirectory());
  return dirs.length === 1 && files.length === 0 ? dirs[0].name : undefined;
}

/**
 * Flatten a single nested directory: when `targetDir` contains exactly one
 * subdirectory and no files, the contents of that subdirectory are moved up
 * one level and the wrapper is removed. In all other cases nothing changes.
 */
export function flattenPackageRoot(targetDir: string): void {
  const wrapper = singleRootDir(targetDir);
  if (wrapper === undefined) return;

  const pkgDir = join(targetDir, wrapper);
  // Rename first: once the wrapper is gone its contents belong to targetDir.
  const items = readdirSync(pkgDir);
  const hold = join(targetDir, `..${wrapper}.moving`);
  renameSync(pkgDir, hold);
  for (const item of items) {
    renameSync(join(hold, item), join(targetDir, item));
  }
  rmSync(hold, { recursive: true, force: true });
}

/**
 * Unpack a plugin archive into a fresh directory and say where the plugin is.
 *
 * An archive that holds one directory only (npm's `package/`) is unwrapped.
 * `subdir` is relative to the plugin's root — what is left after unwrapping;
 * naming the wrapper itself takes the whole archive. No `subdir` takes the
 * root. A `subdir` that is not there is a `PluginNotFoundError` that names
 * `what` (the package, the address).
 *
 * Returns the plugin's root; the caller copies it out.
 */
export function unpackArchive(
  archive: string,
  extractDir: string,
  extension: ArchiveExtension,
  subdir: string | undefined,
  what: string
): string {
  extractArchive(archive, extractDir, extension);
  const wrapper = singleRootDir(extractDir);
  if (subdir && wrapper !== undefined && subdir === wrapper) {
    flattenPackageRoot(extractDir);
    return extractDir;
  }
  flattenPackageRoot(extractDir);
  if (!subdir) return extractDir;
  const root = join(extractDir, subdir);
  if (!existsDir(root)) {
    throw new PluginNotFoundError(`Directory "${subdir}" does not exist in ${what}`);
  }
  return root;
}

function existsDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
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
