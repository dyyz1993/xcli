/**
 * A static plugin index: a JSON listing of plugins and where to get them.
 *
 * The framework ships no index of its own and no default address — a product
 * (or its users) points at one. This file reads such a listing from a URL or
 * a file, checks every entry, and turns it into `PluginIndexEntry` values the
 * installer can install from.
 *
 * An index says which format it is with a top-level `version`. One that does
 * is checked against that format's rules in full, and refused as a whole when
 * it breaks one — a bad entry may be the one that was tampered with. One that
 * does not (a bare array, an object without a `version`) is read field by
 * field, as leniently as before. What a listing says about a plugin — the
 * version it is, the commit it is at — is the installer's to check once the
 * files are there.
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CAPABILITY_IDS } from '../access-report.js';
import { validateGitUrl } from './exec.js';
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
const GIT_REF_ALIASES = ['ref', 'branch', 'tag'] as const;
const URL_ALIASES = ['url', 'tarball'] as const;

/** The one index format there is. An index that declares another is refused whole. */
export const PLUGIN_INDEX_VERSION = 1;

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
/** A plugin's own name in a declared format: lower case, digits and `-`. */
const FORMAT_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const FORMAT_NAME_MAX_LENGTH = 64;
const REF_MAX_LENGTH = 200;

/** The fields of an entry this framework reads; the rest is the product's. */
const READ_FIELDS = new Set<string>([
  'name',
  'version',
  'description',
  'permissions',
  'reviewed',
  'commit',
  'deprecated',
  'registry',
  'integrity',
  ...NPM_ALIASES,
  ...GIT_URL_ALIASES,
  ...GIT_SUBDIR_ALIASES,
  ...GIT_REF_ALIASES,
  ...URL_ALIASES,
]);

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
    if (subdir) {
      const path = requireString(where, subdir[0], subdir[1]);
      // "." is how a listing says "the repository's root".
      if (path !== '.') source.subdir = path;
    }
    const ref = firstAlias(entry, GIT_REF_ALIASES);
    if (ref) source.ref = validRef(where, ref[0], requireString(where, ref[0], ref[1]));
    return source;
  }
  const source: UrlSource = { type: 'url', url: requireString(where, url![0], url![1]) };
  const integrity = firstAlias(entry, ['integrity']);
  if (integrity) source.integrity = requireString(where, 'integrity', integrity[1]);
  return source;
}

function validRef(where: string, field: string, value: string): string {
  // It is handed to git as a positional argument; a `-` would make it an option.
  if (value.startsWith('-')) {
    throw new PluginSourceError(`${where}: "${field}" must not start with "-", got ${show(value)}`);
  }
  if (value.length > REF_MAX_LENGTH) {
    throw new PluginSourceError(
      `${where}: "${field}" is longer than ${REF_MAX_LENGTH} characters, got ${value.length}`
    );
  }
  return value;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function show(value: unknown): string {
  return JSON.stringify(value);
}

function normalizeEntry(raw: unknown, index: number, format: number | undefined): PluginIndexEntry {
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
  const name = pluginNameFromPackageName(packageName);
  if (
    format !== undefined &&
    (name !== packageName || !FORMAT_NAME.test(name) || name.length > FORMAT_NAME_MAX_LENGTH)
  ) {
    throw new PluginSourceError(
      `${where}: "name" is the plugin's own name in format ${format}: lower case letters, digits ` +
        `and "-", starting and ending with a letter or a digit, at most ${FORMAT_NAME_MAX_LENGTH} ` +
        `characters, got ${JSON.stringify(packageName)}`
    );
  }

  const entry: PluginIndexEntry = { name, source: entrySource(where, raw) };
  if (format !== undefined) entry.format = format;

  if (raw.version !== undefined && raw.version !== null) {
    entry.version = requireOptionalString(where, 'version', raw.version);
  }
  const commit = raw.commit;
  if (commit !== undefined && commit !== null) {
    entry.commit = requireString(where, 'commit', commit);
    if (!COMMIT_PATTERN.test(entry.commit)) {
      throw new PluginSourceError(
        `${where}: "commit" must be a full commit id, 40 lower case hex digits, got ${show(entry.commit)}`
      );
    }
    // What is fetched when the listing names no ref.
    if (entry.source.type === 'git' && !entry.source.ref) entry.source.ref = entry.commit;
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
  if (raw.deprecated !== undefined && raw.deprecated !== null) {
    if (!isRecord(raw.deprecated)) {
      throw new PluginSourceError(
        `${where}: "deprecated" must be an object with a "message", got ${JSON.stringify(raw.deprecated)}`
      );
    }
    entry.deprecated = {
      message: requireString(where, 'deprecated.message', raw.deprecated.message),
    };
    const replacedBy = raw.deprecated.replacedBy;
    if (replacedBy !== undefined && replacedBy !== null) {
      entry.deprecated.replacedBy = requireString(where, 'deprecated.replacedBy', replacedBy);
    }
  }

  const extra = Object.fromEntries(
    Object.entries(raw).filter(([field]) => !READ_FIELDS.has(field))
  );
  if (Object.keys(extra).length > 0) entry.extra = extra;

  if (format !== undefined) checkFormat(where, raw, entry);
  return entry;
}

function checkFormat(where: string, raw: Record<string, unknown>, entry: PluginIndexEntry): void {
  const missing = (field: string, what: string): PluginSourceError =>
    new PluginSourceError(`${where} ("${entry.name}"): "${field}" is missing: ${what}`);

  if (entry.version === undefined) {
    throw missing('version', 'the version at "ref", which is checked once the files are there');
  }
  if (entry.source.type !== 'git') {
    throw new PluginSourceError(
      `${where}: format ${entry.format} lists git sources: give "repo", "path" and "ref"`
    );
  }
  const repo = GIT_URL_ALIASES.find((alias) => raw[alias] !== undefined && raw[alias] !== null);
  if (repo && !validateGitUrl(entry.source.url)) {
    throw new PluginSourceError(
      `${where}: "${repo}" must be a full git address such as https://host/owner/repo or ` +
        `git@host:owner/repo, got ${show(entry.source.url)}`
    );
  }
  const path = firstAlias(raw, GIT_SUBDIR_ALIASES);
  if (!path) throw missing('path', 'the directory with the package.json ("." for the root)');
  if (path[1] !== '.') {
    const value = String(path[1]);
    const bad =
      value.startsWith('/') ||
      value.includes('\\') ||
      hasControlChars(value) ||
      value.includes('..') ||
      value.split('/').some((segment) => segment === '' || segment === '.');
    if (bad) {
      throw new PluginSourceError(
        `${where}: "${path[0]}" must be a path from the repository's root: "/" between folders, ` +
          `no leading "/", no "." or ".." in it, got ${show(path[1])}`
      );
    }
  }
  if (entry.source.ref === undefined) {
    throw missing('ref', 'the tag, branch or commit to fetch');
  }
  if (entry.permissions) {
    const unknown = entry.permissions.filter(
      (permission) => !(CAPABILITY_IDS as readonly string[]).includes(permission)
    );
    if (unknown.length > 0) {
      throw new PluginSourceError(
        `${where} ("${entry.name}"): "permissions" has ${unknown.map(show).join(', ')}; ` +
          `the access report knows: ${CAPABILITY_IDS.join(', ')}.`
      );
    }
    const twice = entry.permissions.find(
      (permission, i) => entry.permissions!.indexOf(permission) !== i
    );
    if (twice !== undefined) {
      throw new PluginSourceError(
        `${where} ("${entry.name}"): "permissions" names ${show(twice)} twice`
      );
    }
  }
}

/** What one declared format holds every entry to; the whole index is refused when it breaks. */
function checkFormatAcross(entries: readonly PluginIndexEntry[]): void {
  const byName = new Map<string, number>();
  const byLocation = new Map<string, [number, PluginIndexEntry]>();
  for (const [index, entry] of entries.entries()) {
    const named = byName.get(entry.name);
    if (named !== undefined) {
      throw new PluginSourceError(
        `Index entries #${named} and #${index} are both named "${entry.name}".`
      );
    }
    byName.set(entry.name, index);

    if (entry.source.type === 'git') {
      const location = `${entry.source.url} at ${entry.source.subdir ?? '.'}`;
      const first = byLocation.get(location);
      if (first) {
        throw new PluginSourceError(
          `Index entries #${first[0]} and #${index} both point at ${location}, as "${first[1].name}" and "${entry.name}".`
        );
      }
      byLocation.set(location, [index, entry]);
    }
  }
  for (const entry of entries) {
    const replacedBy = entry.deprecated?.replacedBy;
    if (replacedBy === undefined) continue;
    if (replacedBy === entry.name) {
      throw new PluginSourceError(
        `Index entry "${entry.name}" is deprecated in favour of itself; name another plugin or leave "replacedBy" out.`
      );
    }
    if (!byName.has(replacedBy)) {
      throw new PluginSourceError(
        `Index entry "${entry.name}" is deprecated in favour of "${replacedBy}", which the index does not list.`
      );
    }
  }
}

/**
 * Checks a static index and brings every entry into the shape the installer
 * takes. Accepts the listing as an array, or as an object with a `plugins`
 * array; the input is not modified.
 *
 * An object may declare its format with `version`. It is then checked against
 * that format in full: `PLUGIN_INDEX_VERSION` is the only one there is, and
 * the whole index is refused — not one entry skipped — for any breach. The
 * error says which entry and which field.
 *
 * @throws PluginSourceError when the listing is not one of those shapes,
 *   declares a format this does not know, or (in a declared format) breaks
 *   one of its rules. Without a declaration, an entry only has to be an
 *   object with a valid `name` and exactly one source.
 */
export function normalizePluginIndex(input: unknown): PluginIndexEntry[] {
  let rawEntries: readonly unknown[];
  let format: number | undefined;
  if (Array.isArray(input)) {
    rawEntries = input;
  } else if (isRecord(input) && Array.isArray(input.plugins)) {
    rawEntries = input.plugins;
    if (input.version !== undefined && input.version !== null) {
      if (input.version !== PLUGIN_INDEX_VERSION) {
        throw new PluginSourceError(
          `Plugin index says version ${JSON.stringify(input.version)}; this installer reads version ` +
            `${PLUGIN_INDEX_VERSION}. The index is refused rather than guessed at.`
        );
      }
      format = PLUGIN_INDEX_VERSION;
    }
  } else {
    throw new PluginSourceError(
      `Plugin index must be an array of entries or an object with a "plugins" array, got ${describeShape(
        input
      )}`
    );
  }
  const entries = rawEntries.map((raw, index) => normalizeEntry(raw, index, format));
  if (format !== undefined) checkFormatAcross(entries);
  return entries;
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
    const line = entry.description ? `${head}  ${entry.description}` : head;
    if (!entry.deprecated) return line;
    const replacement = entry.deprecated.replacedBy
      ? ` (use "${entry.deprecated.replacedBy}")`
      : '';
    return `${line}  deprecated: ${entry.deprecated.message}${replacement}`;
  });
  lines.push(
    `(${entries.length} plugins — a static listing; installing one still goes through the access report)`
  );
  return lines.join('\n');
}
