import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pluginNameFromPackageName } from './source.js';
import { validatePluginName } from './fs-safe.js';
import type { PluginCandidate } from './types.js';

/** Directories that never hold a plugin of their own. */
const SKIP = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'docs',
  'doc',
  'examples',
  'example',
  'test',
  'tests',
  '__tests__',
  '__mocks__',
  'fixtures',
]);

const DEFAULT_MAX_DEPTH = 4;
const MAX_CANDIDATES = 200;

/**
 * Whether `dir` is a plugin the loader can load as it is: an `index.ts` or
 * `index.js` at its root. This is the loader's own rule; a directory that
 * needs a build first is not a candidate.
 */
export function isPluginRoot(dir: string): boolean {
  return existsSync(join(dir, 'index.ts')) || existsSync(join(dir, 'index.js'));
}

export interface PluginPackage {
  name?: string;
  version?: string;
  description?: string;
  /** what the metadata field holds, when one was asked for and the package.json has it */
  metadata?: unknown;
}

/**
 * The `name`, `version` and `description` of the package.json in `dir`;
 * undefined without a readable one that is an object (`{…}`, not `[…]`).
 * With `metadataField`, also what that field holds — a product's own key for
 * what it wants to know about a plugin.
 */
export function readPluginPackage(
  dir: string,
  options: { metadataField?: string } = {}
): PluginPackage | undefined {
  const file = join(dir, 'package.json');
  if (!existsSync(file)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const pkg = parsed as Record<string, unknown>;
    const pick = (key: string): string | undefined =>
      typeof pkg[key] === 'string' && pkg[key] ? (pkg[key] as string) : undefined;
    const metadataField = options.metadataField;
    return {
      name: pick('name'),
      version: pick('version'),
      description: pick('description'),
      ...(metadataField && pkg[metadataField] ? { metadata: pkg[metadataField] } : {}),
    };
  } catch {
    return undefined;
  }
}

function nameOf(dir: string, subdir: string): string {
  const pkg = readPluginPackage(dir);
  const fromPackage = pkg?.name ? scopelessOrNull(pkg.name) : undefined;
  const fromDir = basename(dir) || subdir;
  return fromPackage ?? (isSafeName(fromDir) ? fromDir : subdir.replace(/\//g, '-'));
}

function scopelessOrNull(name: string): string | undefined {
  try {
    return pluginNameFromPackageName(name);
  } catch {
    return undefined;
  }
}

function isSafeName(name: string): boolean {
  try {
    validatePluginName(name);
    return true;
  } catch {
    return false;
  }
}

export interface FindCandidatesOptions {
  /** how far below the root to look; default 4 */
  maxDepth?: number;
}

/**
 * The plugins a directory holds.
 *
 * When the root is a plugin itself, that one is the answer and nothing below
 * it is looked at: the source names that directory, so an entry file is
 * enough for it. Otherwise the directories below are searched, breadth
 * first, without following symlinks and without descending into a plugin
 * that was found (its subdirectories belong to it) or into the skipped ones.
 * A directory found there was not named by anyone, so it has to be a package
 * to count: an entry file, and a `package.json` of its own that parses.
 * A package's `lib` or `src` directory is not a plugin.
 *
 * `subdir` is `/`-separated and relative to the root; `''` for the root.
 * The answer is sorted by name, whatever depth each was found at.
 */
export function findPluginCandidates(
  root: string,
  options: FindCandidatesOptions = {}
): PluginCandidate[] {
  if (!existsSync(root)) return [];
  if (isPluginRoot(root)) {
    return [{ name: nameOf(root, ''), subdir: '', ...describe(root) }];
  }

  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const found: PluginCandidate[] = [];
  let level: Array<{ dir: string; subdir: string }> = [{ dir: root, subdir: '' }];

  for (
    let depth = 0;
    depth < maxDepth && level.length > 0 && found.length < MAX_CANDIDATES;
    depth++
  ) {
    const next: Array<{ dir: string; subdir: string }> = [];
    for (const { dir, subdir } of level) {
      for (const entry of listDirectories(dir)) {
        if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
        const childSubdir = subdir ? `${subdir}/${entry.name}` : entry.name;
        const child = { dir: join(dir, entry.name), subdir: childSubdir };
        if (isPluginRoot(child.dir) && readPluginPackage(child.dir)) {
          found.push({
            name: nameOf(child.dir, childSubdir),
            subdir: childSubdir,
            ...describe(child.dir),
          });
          if (found.length >= MAX_CANDIDATES) return found;
        } else {
          next.push(child);
        }
      }
    }
    level = next;
  }
  return found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function describe(dir: string): Pick<PluginCandidate, 'version' | 'description'> {
  const pkg = readPluginPackage(dir);
  return { version: pkg?.version, description: pkg?.description };
}

/** Subdirectories of `dir` that are really directories (no symlinked ones), sorted by name. */
function listDirectories(dir: string): Array<{ name: string }> {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ name: entry.name }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
