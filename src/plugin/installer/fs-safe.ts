import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join, relative, sep } from 'node:path';

const PLUGIN_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** Names Windows refuses for a directory, with or without an extension. */
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Return `name` when it is a safe single directory name, otherwise throw.
 *
 * Scoped names such as `@scope/pkg` are rejected on purpose; callers strip
 * the scope first.
 */
export function validatePluginName(name: string): string {
  const valid =
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 128 &&
    name !== '.' &&
    name !== '..' &&
    !name.startsWith('.') &&
    !name.endsWith('.') &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !hasControlChars(name) &&
    !WINDOWS_RESERVED.test(name) &&
    PLUGIN_NAME_PATTERN.test(name);
  if (!valid) {
    throw new Error(
      `Invalid plugin name ${JSON.stringify(name)}: use letters, digits, ".", "_" or "-"; it must not start or end with "."`
    );
  }
  return name;
}

function randomSuffix(): string {
  return randomBytes(3).toString('hex');
}

/** `.<plugin>.staging-xxxxxx` or `.<plugin>.previous-xxxxxx`, as created above. */
const LEFTOVER = /^\..+\.(?:staging|previous)-[0-9a-f]{6}$/;

/**
 * Create and return a hidden staging directory next to the target, so that a
 * later `rename` into place stays on the same filesystem. The parent
 * directory is created if needed. The staging directory itself is not created
 * recursively: a directory that already exists is never handed out a second
 * time, a fresh name is tried instead.
 */
export function makeStagingDir(targetDir: string): string {
  const parent = dirname(targetDir);
  mkdirSync(parent, { recursive: true });
  for (let attempt = 0; attempt < 5; attempt++) {
    const stagingDir = join(parent, `.${basename(targetDir)}.staging-${randomSuffix()}`);
    try {
      mkdirSync(stagingDir);
      return stagingDir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`Could not create a staging directory next to ${targetDir}`);
}

/**
 * Replace `targetDir` with the contents of `stagingDir`, or leave it as it was.
 *
 * Both live in the same parent directory, so each step is one rename. An
 * existing target is renamed aside first: if moving the staging directory in
 * then fails, the old one is put back and the error is rethrown. The old copy
 * is removed only once the new one is in place.
 */
export function moveIntoPlace(stagingDir: string, targetDir: string): void {
  const previous = existsSync(targetDir)
    ? join(dirname(targetDir), `.${basename(targetDir)}.previous-${randomSuffix()}`)
    : undefined;
  if (previous) renameSync(targetDir, previous);
  try {
    renameSync(stagingDir, targetDir);
  } catch (error) {
    if (previous) renameSync(previous, targetDir);
    throw error;
  }
  if (previous) rmSync(previous, { recursive: true, force: true });
}

/** How long a staging or previous directory may sit untouched before it counts as abandoned. */
export const LEFTOVER_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * Remove the staging and previous directories in `directory` that have not
 * been touched for `olderThanMs` — what a killed install leaves behind. Recent
 * ones are left alone: another install may be using them.
 *
 * Returns the number of directories removed. A directory that does not exist
 * holds none.
 */
export function removeStaleLeftovers(
  directory: string,
  olderThanMs: number = LEFTOVER_MAX_AGE_MS
): number {
  if (!existsSync(directory)) return 0;
  let removed = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !LEFTOVER.test(entry.name)) continue;
    const full = join(directory, entry.name);
    const age = Date.now() - statSync(full).mtimeMs;
    if (age < olderThanMs) continue;
    rmSync(full, { recursive: true, force: true });
    removed++;
  }
  return removed;
}

/**
 * Walk `dir` without following symlinks and throw when `dir` itself or any
 * entry inside is a symbolic link.
 */
export function assertNoSymlinks(dir: string): void {
  if (lstatSync(dir).isSymbolicLink()) {
    throw new Error(`Refusing to install: . is a symbolic link`);
  }
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        const rel = relative(dir, full).split(sep).join('/');
        throw new Error(`Refusing to install: ${rel} is a symbolic link`);
      }
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(dir);
}

/** Split a path into components on either separator style. */
function components(path: string): string[] {
  return path.split(/[\\/]/).filter((part) => part.length > 0);
}

/**
 * Copy `src` to `dest` recursively without dereferencing symlinks. Any path
 * with a `.git` component is skipped, as is anything for which
 * `options.exclude` returns true (called with the path relative to `src`,
 * `/`-separated; the root itself is passed as an empty string).
 */
export function copyTree(
  src: string,
  dest: string,
  options: { exclude?: (relativePath: string) => boolean } = {}
): void {
  // The `.git` test looks at the path relative to `src`, so a source that is
  // itself located under a `.git` directory is not rejected wholesale.
  const srcParts = components(src);
  cpSync(src, dest, {
    recursive: true,
    dereference: false,
    filter: (path) => {
      const parts = components(path);
      const relativeParts = parts.slice(srcParts.length);
      if (relativeParts.includes('.git')) return false;
      const rel = relativeParts.join('/');
      if (options.exclude && options.exclude(rel)) return false;
      return true;
    },
  });
}
