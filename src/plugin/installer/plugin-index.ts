/**
 * A static plugin index: a JSON listing of plugins and where to get them.
 *
 * The framework ships no index of its own and no default address — a product
 * (or its users) points at one. This file reads such a listing from a URL or
 * a file, checks every entry, and hands it on as `PluginIndexEntry` values the
 * installer can install from.
 *
 * There is one format. An index is an object — `version`, `updated` and
 * `plugins` — or, tolerated, a bare array, which is the same format without
 * those two fields. Every index is checked against that format in full and
 * refused as a whole when it breaks one rule: a bad entry may be the one that
 * was tampered with, and an index that could choose how strictly it is read
 * would only have to leave its `version` out. The error says which entry and
 * which field.
 *
 * What the format asks of a listing is half of it. What a listing says about a
 * plugin — the version it is, the commit it is at — is the installer's to
 * check once the files are there.
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CAPABILITY_IDS } from '../access-report.js';
import { validateGitUrl } from './exec.js';
import { PluginAcquireError, PluginNotFoundError, PluginSourceError } from './errors.js';
import type {
  GitSource,
  PluginIndexDocument,
  PluginIndexEntry,
  PluginIndexInput,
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

/** The one index format there is. An index that says another is refused whole. */
export const PLUGIN_INDEX_VERSION = 1;

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
/** A plugin's name as an index writes it: lower case letters, digits and `-`. */
const NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const NAME_MAX_LENGTH = 64;
const REF_MAX_LENGTH = 200;
/** How an index writes a repository: `https://`, `ssh://`, or `git@host:path`. */
const REPOSITORY = /^(?:(?:https|ssh):\/\/\S+|git@[\w.-]+:\S+)$/i;
const HTTP_ADDRESS = /^https?:\/\/\S+$/i;
/** A day, and the time that may follow it. */
const ISO_8601_TIME =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
/** Fields the format gives a rule that is not the product's to know: they are addresses. */
const ADDRESS_FIELDS = ['homepage', 'site'] as const;

/** The fields of an entry this framework reads; the rest is the product's. */
const READ_FIELDS = new Set<string>([
  'name',
  'version',
  'repo',
  'path',
  'ref',
  'commit',
  'description',
  'permissions',
  'reviewed',
  'deprecated',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** There, and not null: what an optional field has to be to count as given. */
function given(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function show(value: unknown): string {
  return JSON.stringify(value);
}

/** A non-empty string, or an error that names the field. */
function requireString(where: string, field: string, value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new PluginSourceError(
      `${where}: "${field}" must be a non-empty string, got ${show(value)}`
    );
  }
  return value;
}

function isCapability(word: unknown): word is string {
  return typeof word === 'string' && (CAPABILITY_IDS as readonly string[]).includes(word);
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** `"."` is not asked about here: it is the repository's root, and always allowed. */
function isPathInside(value: string): boolean {
  return (
    !value.startsWith('/') &&
    !value.includes('\\') &&
    !hasControlChars(value) &&
    !value.includes('..') &&
    !value.split('/').some((segment) => segment === '' || segment === '.')
  );
}

function isIsoTime(value: string): boolean {
  return ISO_8601_TIME.test(value) && !Number.isNaN(Date.parse(value));
}

function isRepository(value: string): boolean {
  // The general check of a git remote comes first; this narrows it to the ways
  // an index may write one.
  return validateGitUrl(value) && REPOSITORY.test(value);
}

function validRef(where: string, value: string): string {
  // It is handed to git as a positional argument; a `-` would make it an option.
  if (value.startsWith('-')) {
    throw new PluginSourceError(`${where}: "ref" must not start with "-", got ${show(value)}`);
  }
  if (value.length > REF_MAX_LENGTH) {
    throw new PluginSourceError(
      `${where}: "ref" is longer than ${REF_MAX_LENGTH} characters, got ${value.length}`
    );
  }
  return value;
}

/**
 * One repository, however it is written: `https://Host/owner/repo`, its `.git`
 * form, `git@Host:owner/repo` and `ssh://git@Host/owner/repo` are one. The host
 * is not case-sensitive; the path below it is.
 */
function repositoryKey(url: string): string {
  const withScheme = /^(?:https|ssh):\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/i.exec(url);
  const scp = withScheme ? null : /^git@([^:]+):(.+)$/.exec(url);
  const host = withScheme?.[1] ?? scp?.[1] ?? url;
  const path = withScheme?.[2] ?? scp?.[2];
  return path === undefined
    ? host.toLowerCase()
    : `${host.toLowerCase()}/${path.replace(/\.git$/, '')}`;
}

/** One entry, checked against the format; the error says which entry and which field. */
function entryOf(raw: unknown, index: number): PluginIndexEntry {
  const where = `Index entry #${index}`;
  if (!isRecord(raw)) {
    throw new PluginSourceError(
      `${where}: expected an object with the plugin's name and where it is, got ${show(raw)}`
    );
  }
  const name = raw.name;
  if (typeof name !== 'string' || !NAME.test(name) || name.length > NAME_MAX_LENGTH) {
    throw new PluginSourceError(
      `${where}: "name" must be the plugin's own name: lower case letters, digits and "-", starting ` +
        `and ending with a letter or a digit, at most ${NAME_MAX_LENGTH} characters, got ${show(name)}`
    );
  }
  const at = `${where} ("${name}")`;

  /** A field the format requires: given, and a non-empty string. */
  const needed = (field: string, what: string): string => {
    const value = raw[field];
    if (!given(value)) throw new PluginSourceError(`${at}: "${field}" is missing: ${what}`);
    return requireString(at, field, value);
  };

  const version = needed(
    'version',
    'the version at "ref", which is checked once the files are there'
  );
  const repo = needed('repo', 'the git repository the plugin is in, as a full git address');
  if (!isRepository(repo)) {
    throw new PluginSourceError(
      `${at}: "repo" must be a full git address — https://host/owner/repo, git@host:owner/repo or ` +
        `ssh://host/owner/repo — got ${show(repo)}`
    );
  }
  const path = needed('path', 'the directory with the package.json ("." for the root)');
  if (path !== '.' && !isPathInside(path)) {
    throw new PluginSourceError(
      `${at}: "path" must be a path from the repository's root: "/" between folders, no leading "/", ` +
        `no "." or ".." in it, got ${show(path)}`
    );
  }
  const ref = validRef(at, needed('ref', 'the tag, branch or commit to fetch'));

  const source: GitSource = {
    type: 'git',
    url: repo,
    ...(path === '.' ? {} : { subdir: path }),
    ref,
  };
  const entry: PluginIndexEntry = { name, version, source };

  if (given(raw.commit)) {
    const commit = requireString(at, 'commit', raw.commit);
    if (!COMMIT_PATTERN.test(commit)) {
      throw new PluginSourceError(
        `${at}: "commit" must be a full commit id, 40 lower case hex digits, got ${show(commit)}`
      );
    }
    entry.commit = commit;
  }
  if (given(raw.description)) {
    if (typeof raw.description !== 'string') {
      throw new PluginSourceError(
        `${at}: "description" must be a string, got ${show(raw.description)}`
      );
    }
    entry.description = raw.description;
  }
  if (given(raw.permissions)) {
    if (!Array.isArray(raw.permissions)) {
      throw new PluginSourceError(
        `${at}: "permissions" must be a list of capability words, got ${show(raw.permissions)}`
      );
    }
    const permissions: unknown[] = raw.permissions;
    const unknown = permissions.filter((permission) => !isCapability(permission));
    if (unknown.length > 0) {
      throw new PluginSourceError(
        `${at}: "permissions" has ${unknown.map(show).join(', ')}; the access report knows: ` +
          `${CAPABILITY_IDS.join(', ')}.`
      );
    }
    const twice = permissions.find((permission, i) => permissions.indexOf(permission) !== i);
    if (twice !== undefined) {
      throw new PluginSourceError(`${at}: "permissions" names ${show(twice)} twice`);
    }
    // a copy: what the entry hands on is not the listing's own array
    if (permissions.length > 0) entry.permissions = permissions.filter(isCapability);
  }
  if (given(raw.reviewed)) {
    if (typeof raw.reviewed !== 'boolean') {
      throw new PluginSourceError(
        `${at}: "reviewed" must be true or false, got ${show(raw.reviewed)}`
      );
    }
    if (raw.reviewed) entry.reviewed = true;
  }
  if (given(raw.deprecated)) {
    if (!isRecord(raw.deprecated)) {
      throw new PluginSourceError(
        `${at}: "deprecated" must be an object with a "message", got ${show(raw.deprecated)}`
      );
    }
    entry.deprecated = { message: requireString(at, 'deprecated.message', raw.deprecated.message) };
    if (given(raw.deprecated.replacedBy)) {
      entry.deprecated.replacedBy = requireString(
        at,
        'deprecated.replacedBy',
        raw.deprecated.replacedBy
      );
    }
  }
  for (const field of ADDRESS_FIELDS) {
    const value = raw[field];
    if (given(value) && (typeof value !== 'string' || !HTTP_ADDRESS.test(value))) {
      throw new PluginSourceError(
        `${at}: "${field}" must be an http:// or https:// address, got ${show(value)}`
      );
    }
  }

  const extra = Object.fromEntries(
    Object.entries(raw).filter(([field]) => !READ_FIELDS.has(field))
  );
  if (Object.keys(extra).length > 0) entry.extra = extra;
  return entry;
}

/** What holds across an index: the whole index is refused when one of these breaks. */
function checkAcross(entries: readonly PluginIndexEntry[]): void {
  const byName = new Map<string, number>();
  const byDirectory = new Map<string, [number, PluginIndexEntry]>();
  for (const [index, entry] of entries.entries()) {
    const named = byName.get(entry.name);
    if (named !== undefined) {
      throw new PluginSourceError(
        `Index entries #${named} and #${index} are both named "${entry.name}".`
      );
    }
    byName.set(entry.name, index);

    const directory = `${repositoryKey(entry.source.url)} at ${entry.source.subdir ?? '.'}`;
    const first = byDirectory.get(directory);
    if (first) {
      throw new PluginSourceError(
        `Index entries #${first[0]} and #${index} both point at ${directory}, as "${first[1].name}" and "${entry.name}".`
      );
    }
    byDirectory.set(directory, [index, entry]);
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
 * Reads a static index and checks it, whole.
 *
 * An index is an object with `version`, `updated` and `plugins`, or a bare
 * array — the same format without the first two. Either way every entry is
 * held to the format and the whole index is refused, not one entry skipped,
 * for any breach. The input is not modified.
 *
 * @throws PluginSourceError when the input is not an index, says a format
 *   this does not know, or — in any position — breaks one of the format's
 *   rules. The message says which entry and which field.
 */
export function readPluginIndex(input: unknown): PluginIndexDocument {
  // A bare array is format 1 without the two fields the object has.
  if (Array.isArray(input)) {
    const plugins = input.map(entryOf);
    checkAcross(plugins);
    return { version: PLUGIN_INDEX_VERSION, plugins };
  }
  if (!isRecord(input) || !Array.isArray(input.plugins)) {
    throw new PluginSourceError(
      `Plugin index must be an array of entries or an object with a "plugins" array, got ${describeShape(
        input
      )}`
    );
  }
  if (!given(input.version)) {
    throw new PluginSourceError(
      'Plugin index does not say which format it is: an object has "version": 1, "updated" and ' +
        '"plugins"; a bare array is read as format 1. The index is refused rather than guessed at.'
    );
  }
  if (input.version !== PLUGIN_INDEX_VERSION) {
    throw new PluginSourceError(
      `Plugin index says version ${show(input.version)}; this installer reads version ` +
        `${PLUGIN_INDEX_VERSION}. The index is refused rather than guessed at.`
    );
  }
  const updated = input.updated;
  if (!given(updated)) {
    throw new PluginSourceError(
      'Plugin index: "updated" is missing: the time the index last changed, as an ISO 8601 string'
    );
  }
  if (typeof updated !== 'string' || !isIsoTime(updated)) {
    throw new PluginSourceError(
      `Plugin index: "updated" must be an ISO 8601 time string such as 2026-12-05T08:00:00Z, got ${show(updated)}`
    );
  }
  const plugins = input.plugins.map(entryOf);
  checkAcross(plugins);
  return { version: PLUGIN_INDEX_VERSION, updated, plugins };
}

/** The plugins of an index, checked whole; see `readPluginIndex`. */
export function normalizePluginIndex(input: unknown): PluginIndexEntry[] {
  return readPluginIndex(input).plugins;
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

/** The index as JSON, from wherever it is: an address, a file, or the listing itself. */
function fetchIndex(
  from: string | PluginIndexInput,
  options: LoadPluginIndexOptions
): Promise<unknown> {
  if (typeof from !== 'string') return Promise.resolve(from);

  if (from.startsWith('http://') || from.startsWith('https://')) return loadFromHttp(from, options);
  if (from.startsWith('file://')) return loadFromFile(fileURLToPath(from));
  if (from === '') throw new PluginSourceError('Plugin index location is an empty string');
  return loadFromFile(from);
}

/**
 * Reads a static index whole: the format, when it last changed, and its
 * plugins — every one of them checked, the whole index refused for any breach.
 *
 * `from` is an `http://` or `https://` URL, a `file://` URL, a file path
 * (`~` is expanded), or the listing itself.
 *
 * @throws PluginNotFoundError when nothing answers at the URL (non-2xx) or
 *   there is no such file.
 * @throws PluginAcquireError when the request does not finish in
 *   `timeoutMs`, or fails for another network reason.
 * @throws PluginSourceError when the response or file is not JSON, or is not
 *   an index that holds to the format (see `readPluginIndex`).
 */
export async function loadPluginIndexDocument(
  from: string | PluginIndexInput,
  options: LoadPluginIndexOptions = {}
): Promise<PluginIndexDocument> {
  return readPluginIndex(await fetchIndex(from, options));
}

/** The plugins of a static index; `loadPluginIndexDocument` without the format and the time. */
export async function loadPluginIndex(
  from: string | PluginIndexInput,
  options: LoadPluginIndexOptions = {}
): Promise<PluginIndexEntry[]> {
  return (await loadPluginIndexDocument(from, options)).plugins;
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
