/**
 * A static plugin index: a JSON listing of plugins and where to get them.
 *
 * The framework ships no index of its own and no default address — a product
 * (or its users) points at one. This file reads such a listing from a URL or
 * a file, checks every entry, and turns it into `PluginIndexEntry` values the
 * installer can install from. URLs, subdirectories and the like are not
 * checked for format here; that happens when the entry is installed.
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PluginAcquireError, PluginNotFoundError, PluginSourceError } from './errors.js';
import { NPM_PACKAGE_NAME_PATTERN, pluginNameFromPackageName } from './source.js';
import type {
  GitSource,
  NpmSource,
  PluginIndexEntry,
  PluginIndexInput,
  UrlSource,
} from './types.js';

function describeShape(input: unknown): string {
  if (input === null) return 'null';
  if (Array.isArray(input)) return 'an array';
  if (isRecord(input)) {
    if (!('plugins' in input)) return 'an object without "plugins"';
    return `"plugins" is ${input.plugins === null ? 'null' : `a ${typeof input.plugins}`}`;
  }
  return `a ${typeof input}`;
}

const NPM_ALIASES = ['npm', 'package', 'packageName'] as const;
const GIT_URL_ALIASES = ['repo', 'git', 'repository', 'gitUrl'] as const;
const GIT_SUBDIR_ALIASES = ['path', 'subdir', 'directory'] as const;
const GIT_REF_ALIASES = ['ref', 'branch', 'tag', 'commit'] as const;
const URL_ALIASES = ['url', 'tarball'] as const;

/** The first alias present on the entry (not `undefined`), as `[alias, value]`; its value is not checked. */
function firstAlias(
  entry: Record<string, unknown>,
  aliases: readonly string[]
): [string, unknown] | undefined {
  for (const alias of aliases) {
    if (entry[alias] !== undefined && entry[alias] !== null) return [alias, entry[alias]];
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A required non-empty string; the caller has made sure the field is present. */
function requireString(where: string, field: string, value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new PluginSourceError(
      `${where}: "${field}" must be a non-empty string, got ${JSON.stringify(value)}`
    );
  }
  return value;
}

function requireOptionalString(where: string, field: string, value: unknown): string {
  if (typeof value !== 'string') {
    throw new PluginSourceError(
      `${where}: "${field}" must be a string, got ${JSON.stringify(value)}`
    );
  }
  return value;
}

/** Turns one raw entry into its `source`; throws when there is not exactly one kind. */
function entrySource(where: string, entry: Record<string, unknown>): PluginIndexEntry['source'] {
  const npm = firstAlias(entry, NPM_ALIASES);
  const git = firstAlias(entry, GIT_URL_ALIASES);
  const url = firstAlias(entry, URL_ALIASES);
  const given = [npm, git, url].filter((found): found is [string, unknown] => found !== undefined);

  if (given.length === 0) {
    const name = typeof entry.name === 'string' ? entry.name : '?';
    throw new PluginSourceError(
      `${where} ("${name}"): no source — give one of npm / package, repo / git / repository or url / tarball`
    );
  }
  if (given.length > 1) {
    const fields = given.map(([alias]) => `"${alias}"`).join(', ');
    throw new PluginSourceError(
      `${where}: ${fields} are ${given.length} different sources; give exactly one`
    );
  }

  if (npm) {
    const source: NpmSource = { type: 'npm', spec: requireString(where, npm[0], npm[1]) };
    const registry = firstAlias(entry, ['registry']);
    if (registry) source.registry = requireString(where, 'registry', registry[1]);
    return source;
  }
  if (git) {
    const source: GitSource = { type: 'git', url: requireString(where, git[0], git[1]) };
    const subdir = firstAlias(entry, GIT_SUBDIR_ALIASES);
    if (subdir) source.subdir = requireString(where, subdir[0], subdir[1]);
    const ref = firstAlias(entry, GIT_REF_ALIASES);
    if (ref) source.ref = requireString(where, ref[0], ref[1]);
    return source;
  }
  const source: UrlSource = { type: 'url', url: requireString(where, url![0], url![1]) };
  const integrity = firstAlias(entry, ['integrity']);
  if (integrity) source.integrity = requireString(where, 'integrity', integrity[1]);
  return source;
}

function normalizeEntry(raw: unknown, index: number): PluginIndexEntry {
  const where = `Index entry #${index}`;
  if (!isRecord(raw)) {
    throw new PluginSourceError(
      `${where}: expected an object with a name and a source, got ${JSON.stringify(raw)}`
    );
  }

  const packageName = raw.name;
  if (typeof packageName !== 'string' || !NPM_PACKAGE_NAME_PATTERN.test(packageName)) {
    throw new PluginSourceError(
      `${where}: "name" must be a package name like "pkg" or "@scope/pkg", got ${JSON.stringify(
        packageName
      )}`
    );
  }

  const entry: PluginIndexEntry = {
    name: pluginNameFromPackageName(packageName),
    source: entrySource(where, raw),
  };

  if (raw.version !== undefined && raw.version !== null) {
    entry.version = requireOptionalString(where, 'version', raw.version);
  }
  if (raw.description !== undefined && raw.description !== null) {
    entry.description = requireOptionalString(where, 'description', raw.description);
  }
  if (Array.isArray(raw.permissions)) {
    const permissions = raw.permissions.filter(
      (permission): permission is string => typeof permission === 'string'
    );
    if (permissions.length > 0) entry.permissions = permissions;
  }
  if (raw.reviewed === true) entry.reviewed = true;

  return entry;
}

/**
 * Checks a static index and brings every entry into the shape the installer
 * takes. Accepts the listing as an array, or as an object with a `plugins`
 * array; the input is not modified.
 *
 * @throws PluginSourceError when the listing is not one of those shapes, or
 *   any entry is not an object, has no valid `name`, or does not have exactly
 *   one source. The message says which entry and which field.
 */
export function normalizePluginIndex(input: unknown): PluginIndexEntry[] {
  let rawEntries: readonly unknown[];
  if (Array.isArray(input)) {
    rawEntries = input;
  } else if (isRecord(input) && Array.isArray(input.plugins)) {
    rawEntries = input.plugins;
  } else {
    throw new PluginSourceError(
      `Plugin index must be an array of entries or an object with a "plugins" array, got ${describeShape(
        input
      )}`
    );
  }
  return rawEntries.map(normalizeEntry);
}

function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new PluginSourceError(`Plugin index at ${label} is not valid JSON: ${messageOf(error)}`);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function expandHome(path: string): string {
  return path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;
}

function isMissingFile(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

async function loadFromFile(path: string): Promise<unknown> {
  const file = expandHome(path);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (isMissingFile(error)) throw new PluginNotFoundError(`Index not found at ${path}`);
    throw new PluginAcquireError(`Index at ${path} could not be read`, error);
  }
  return parseJson(text, path);
}

async function loadFromHttp(url: string, options: LoadPluginIndexOptions): Promise<unknown> {
  const fetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response: Response;
    let text: string;
    try {
      response = await fetch(url, { signal: controller.signal });
      if (!response.ok) {
        throw new PluginNotFoundError(`Index not found at ${url} (HTTP ${response.status})`);
      }
      // The body is read while the timer still runs: a stalled body is a timeout too.
      text = await response.text();
    } catch (error) {
      if (error instanceof PluginNotFoundError) throw error;
      if (controller.signal.aborted) {
        throw new PluginAcquireError(
          `Index request to ${url} timed out after ${timeoutMs}ms`,
          error
        );
      }
      throw new PluginAcquireError(`Index at ${url} could not be fetched`, error);
    }
    return parseJson(text, url);
  } finally {
    clearTimeout(timer);
  }
}

export interface LoadPluginIndexOptions {
  /** what makes the request for an `http(s)://` address; the global `fetch` by default */
  fetch?: typeof fetch;
  /** how long the request may take, in milliseconds; 30 000 by default */
  timeoutMs?: number;
}

/**
 * Reads a static plugin index and checks it.
 *
 * `from` is an `http://` or `https://` URL, a `file://` URL, a file path
 * (`~` is expanded), or the listing itself.
 *
 * @throws PluginNotFoundError when nothing answers at the URL (non-2xx) or
 *   there is no such file.
 * @throws PluginAcquireError when the request does not finish in
 *   `timeoutMs`, or fails for another network reason.
 * @throws PluginSourceError when the response or file is not JSON, or the
 *   listing is not an index (see `normalizePluginIndex`).
 */
export async function loadPluginIndex(
  from: string | PluginIndexInput,
  options: LoadPluginIndexOptions = {}
): Promise<PluginIndexEntry[]> {
  if (typeof from !== 'string') return normalizePluginIndex(from);

  if (from.startsWith('http://') || from.startsWith('https://')) {
    return normalizePluginIndex(await loadFromHttp(from, options));
  }
  if (from.startsWith('file://')) {
    return normalizePluginIndex(await loadFromFile(fileURLToPath(from)));
  }
  if (from === '') {
    throw new PluginSourceError('Plugin index location is an empty string');
  }
  return normalizePluginIndex(await loadFromFile(from));
}

/** The entry named `name`, exactly; a scope on `name` is ignored. */
export function findIndexEntry(
  entries: readonly PluginIndexEntry[],
  name: string
): PluginIndexEntry | undefined {
  const slash = name.indexOf('/');
  const wanted = slash === -1 ? name : name.slice(slash + 1);
  return entries.find((entry) => entry.name === wanted);
}

/** Alphabetical, ignoring case; names that differ only in case keep their order. */
function byName(a: PluginIndexEntry, b: PluginIndexEntry): number {
  const lower = a.name.toLowerCase().localeCompare(b.name.toLowerCase(), 'en');
  return lower !== 0 ? lower : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/**
 * The entries whose name or description contains `keyword` (case-insensitive;
 * surrounding whitespace is ignored). An empty keyword returns every entry.
 * The result is a new array sorted by name; `entries` is left as it is.
 */
export function searchPluginIndex(
  entries: readonly PluginIndexEntry[],
  keyword: string
): PluginIndexEntry[] {
  const needle = keyword.trim().toLowerCase();
  return entries
    .filter(
      (entry) =>
        needle === '' ||
        entry.name.toLowerCase().includes(needle) ||
        (entry.description?.toLowerCase().includes(needle) ?? false)
    )
    .sort(byName);
}

/**
 * The listing as text for a person: one `<name>@<version>  <description>`
 * line per entry, sorted by name, and a closing line that says the listing is
 * only a listing.
 */
export function formatPluginIndex(entries: readonly PluginIndexEntry[]): string {
  const lines = [...entries].sort(byName).map((entry) => {
    const head = entry.version ? `${entry.name}@${entry.version}` : entry.name;
    return entry.description ? `${head}  ${entry.description}` : head;
  });
  lines.push(
    `(${entries.length} plugins — a static listing; installing one still goes through the access report)`
  );
  return lines.join('\n');
}
