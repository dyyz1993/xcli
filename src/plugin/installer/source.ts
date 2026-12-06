import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchiveExtension } from './archive.js';
import { PluginSourceError } from './errors.js';
import { describeGitUrlForms, validateGitUrl } from './exec.js';
import { validatePluginName } from './fs-safe.js';
import { type PluginSource } from './types.js';

/** An npm package name, lower case, with an optional scope: `pkg`, `@scope/pkg`. */
export const NPM_PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

/**
 * Characters a version, range or dist-tag may be made of. No spaces, so a
 * range with spaces (`1 || 2`) is not accepted; write `pkg@2` instead.
 *
 * The `-` stands last on purpose: between two other characters it would make
 * a range, not a character.
 */
export const NPM_VERSION_CHARS = /^[0-9A-Za-z_.+^~<>=|*-]+$/;

/** How a product registers a source kind of its own; the prefix of `kind:rest`. */
const KIND_PATTERN = /^[a-z][a-z0-9-]*$/;
const BUILTIN_KINDS = ['git', 'npm', 'local', 'url', 'index'] as const;

/** Hosts whose plain `https://` addresses are git remotes, without a `.git` suffix. */
const GIT_SCHEMES = ['git', 'ssh', 'git+https', 'git+ssh'];
const KNOWN_GIT_HOSTS = ['github.com', 'gitlab.com', 'bitbucket.org', 'gitee.com'];

/** What an `https://` address has to end with to count as an archive the installer reads. */
export const ARCHIVE_EXTENSIONS: readonly ArchiveExtension[] = ['.tgz', '.tar.gz', '.tar'];
/** What an `https://` address has to end with to count as one plugin file. */
export const FILE_EXTENSIONS = ['.js', '.cjs', '.mjs', '.ts'];
const URL_EXTENSIONS = [...ARCHIVE_EXTENSIONS, ...FILE_EXTENSIONS];

/**
 * The format of `https://codeload.github.com/<owner>/<repo>/<format>/<ref>`,
 * the address a repository's archive address redirects to, or `undefined`
 * for any other address. There the format sits in the middle of the path,
 * so the ending says nothing about it.
 */
export function codeloadArchiveFormat(text: string): '.tar.gz' | 'zip' | undefined {
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return undefined;
  }
  if (parsed.host !== 'codeload.github.com') return undefined;
  const match = /^\/[^/]+\/[^/]+\/(tar\.gz|zip)\/[^/]+/.exec(parsed.pathname);
  if (!match) return undefined;
  return match[1] === 'tar.gz' ? '.tar.gz' : 'zip';
}

const SUBDIR_SEGMENT = /^[\w.-]+$/;
const SUBDIR_MAX_LENGTH = 512;
const SUBDIR_MAX_SEGMENTS = 16;
const GIT_REF_MAX_LENGTH = 256;
const NPM_SPEC_MAX_LENGTH = 512;

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];

export interface ParseOptions {
  /** whether a path exists; `existsSync` when omitted */
  exists?: (path: string) => boolean;
  /** source kinds a product registered, accepted as `kind:rest` */
  customKinds?: readonly string[];
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function show(value: string): string {
  return JSON.stringify(value);
}

function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.includes(host);
}

function endsWithExtension(pathname: string): boolean {
  return URL_EXTENSIONS.some((extension) => pathname.endsWith(extension));
}

function endsWithArchiveExtension(address: string): boolean {
  // the query is not part of the path
  let pathname = address;
  try {
    pathname = new URL(address).pathname;
  } catch {
    // not a URL: looked at as it is
  }
  return ARCHIVE_EXTENSIONS.some((extension) => pathname.endsWith(extension));
}

function expandHome(dir: string): string {
  if (dir === '~') return os.homedir();
  if (dir.startsWith('~/')) return path.join(os.homedir(), dir.slice(2));
  return dir;
}

/**
 * Parse a `<ref>[:<subdir>]` fragment: what follows `#` on a git remote.
 * `#:sub/dir` gives the directory only; a git ref has no `:` in it, so the
 * first `:` separates the two.
 */
function parseGitFragment(fragment: string): { ref?: string; subdir?: string } {
  const colon = fragment.indexOf(':');
  if (colon === 0) return { subdir: validateSubdir(fragment.slice(1)) };
  if (colon < 0) return { ref: fragment };
  const subdir = fragment.slice(colon + 1);
  return { ref: fragment.slice(0, colon), subdir: validateSubdir(subdir) };
}

function gitWithFragment(base: string, input: string): PluginSource {
  const hash = base.indexOf('#');
  let url = hash < 0 ? base : base.slice(0, hash);
  const fragment = hash < 0 ? '' : base.slice(hash + 1);

  // `https://host/owner/repo/tree/<ref>/<subdir>`, as copied from the host's
  // web interface. The ref is the first segment: a ref with a `/` of its own
  // cannot be told from a subdirectory there.
  const tree = url.indexOf('/tree/');
  let treeRef: string | undefined;
  let treeSubdir: string | undefined;
  if (tree >= 0) {
    const segments = url.slice(tree + 6).split('/');
    url = url.slice(0, tree);
    treeRef = segments[0];
    treeSubdir = segments.slice(1).join('/');
    if (!treeRef) {
      throw new PluginSourceError(
        `No ref after "/tree/" in ${show(input)}: write host/owner/repo/tree/<ref> or leave "/tree/" off.`
      );
    }
  }

  const parsed = fragment ? parseGitFragment(fragment) : {};
  if (parsed.ref !== undefined && treeRef !== undefined) {
    throw new PluginSourceError(
      `${show(input)} names the ref twice ("/tree/<ref>" and "#<ref>"): keep one.`
    );
  }
  const subdir = parsed.subdir ?? (treeSubdir ? validateSubdir(treeSubdir) : undefined);
  const ref = parsed.ref ?? treeRef;

  if (!validateGitUrl(url)) {
    throw new PluginSourceError(
      `${show(input)} is not a usable git remote. Accepted: ${describeGitUrlForms()}. A directory on this machine is a local source (./dir, ~/dir), not a git remote.`
    );
  }
  return { type: 'git', url, ref, subdir };
}

/** The git forms, or `undefined` when `text` is not shaped like a git remote. */
function gitFromText(text: string): PluginSource | undefined {
  const base = text.split('#')[0];
  const scheme = /^([a-z+]+):\/\//.exec(base)?.[1] ?? '';
  let isGit = false;
  if (GIT_SCHEMES.includes(scheme)) {
    isGit = true;
  } else if (base.startsWith('git@')) {
    isGit = true;
  } else if (scheme === 'https') {
    const host = /^https:\/\/([^/]+)/.exec(base)?.[1]?.toLowerCase() ?? '';
    isGit =
      base.endsWith('.git') || (KNOWN_GIT_HOSTS.includes(host) && !endsWithArchiveExtension(base));
  }
  return isGit ? gitWithFragment(text, text) : undefined;
}

function localFromDir(dir: string, input: string): PluginSource {
  if (!dir) {
    throw new PluginSourceError(`${show(input)} names no directory: write local:./dir or ./dir.`);
  }
  return { type: 'local', dir };
}

function localFromFileUrl(rest: string): PluginSource {
  // `rest` is what follows "file:": "//" alone is no address.
  const notUsable = (): PluginSourceError =>
    new PluginSourceError(
      `"file:${rest}" is not a usable file:// address: write file:///abs/dir or /abs/dir.`
    );
  if (rest.length <= 2) throw notUsable();
  try {
    return localFromDir(fileURLToPath(`file:${rest}`), `file:${rest}`);
  } catch {
    throw notUsable();
  }
}

function npmWithSubdir(spec: string): PluginSource {
  const hash = spec.indexOf('#');
  if (hash < 0) return { type: 'npm', spec };
  const subdir = validateSubdir(spec.slice(hash + 1));
  return { type: 'npm', spec: spec.slice(0, hash), subdir };
}

function urlFromText(text: string, input: string): PluginSource {
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new PluginSourceError(
      `${show(input)} is not a usable URL: write the address in full, https://host/path.`
    );
  }
  if (parsed.protocol === 'https:') {
    if (codeloadArchiveFormat(text) === 'zip') {
      throw new PluginSourceError(
        `${show(input)} is a .zip archive, and the installer reads no .zip: only ${ARCHIVE_EXTENSIONS.join(', ')}. Give the .tar.gz address of the same ref instead.`
      );
    }
    return { type: 'url', url: text };
  }
  if (parsed.protocol === 'http:') {
    if (isLoopbackHost(parsed.hostname)) return { type: 'url', url: text };
    throw new PluginSourceError(
      `${show(input)} is plain http://, which anyone on the way can read or change. Use https://, or pass the source in its structured form with insecure: true.`
    );
  }
  throw new PluginSourceError(
    `${show(input)} is not an http(s) address: a url source is https://, or http:// on localhost.`
  );
}

function forcedUrl(rest: string, input: string): PluginSource {
  if (!/^https?:\/\//.test(rest)) {
    throw new PluginSourceError(
      `${show(input)}: after "url:" comes the address in full, https://host/path.`
    );
  }
  return urlFromText(rest, input);
}

function indexFromRest(rest: string, input: string): PluginSource {
  const hash = rest.indexOf('#');
  const index = hash < 0 ? '' : rest.slice(0, hash);
  const name = hash < 0 ? '' : rest.slice(hash + 1);
  if (!index || !name) {
    throw new PluginSourceError(
      `${show(input)} is not an index source: write index:<url or file>#<entry name>, for example index:https://example.com/plugins.json#demo.`
    );
  }
  const where = /^https?:\/\//.test(index) ? index : path.resolve(expandHome(index));
  return { type: 'index', index: where, name };
}

function availableKinds(customKinds: readonly string[]): string {
  return [...BUILTIN_KINDS, ...customKinds].join(', ');
}

function unrecognised(customKinds: readonly string[]): string {
  const custom =
    customKinds.length > 0 ? ` ${customKinds.map((k) => `${k}:<value>`).join(', ')}` : '';
  return (
    'Accepted ways to write one: a local directory ./dir, ~/dir or /abs/dir; an npm package ' +
    'name, @scope/name or name@version; a git remote github:owner/repo, ' +
    'https://host/owner/repo.git, git@host:owner/repo.git; an https:// address ending in ' +
    `${URL_EXTENSIONS.join(', ')} (any other https:// address with "url:" in front of it); ` +
    `an index entry index:<url or file>#<name>.${custom}`
  );
}

/**
 * Turn the shorthand typed on a command line into a `PluginSource`.
 *
 * The kind is decided in this order, and the first match wins:
 *   1. an explicit prefix: `local:`, `npm:`, `url:`, `index:`, or a kind the
 *      product registered (`github:` counts here too, as a git shorthand);
 *   2. a path: `./dir`, `../dir`, `/abs/dir`, `~/dir`, `file:///abs/dir`, or a
 *      relative path with a `/` in it that exists on this machine;
 *   3. a git remote: `git://`, `git+https://`, `git+ssh://`, `ssh://`,
 *      `git@host:path`, an `https://` address ending in `.git` or on a known
 *      host, `github.com/owner/repo` — unless it ends in an archive, which no
 *      git remote does (step 4 gets it);
 *   4. an `https://` address by its extension (`.tgz`, `.tar.gz`, `.tar`,
 *      `.js`, `.cjs`, `.mjs`, `.ts`), or a repository's archive on the
 *      host that serves them as `codeload.github.com/<owner>/<repo>/tar.gz/<ref>`
 *      (a `.zip` there is refused: the installer reads no `.zip`);
 *   5. the shape of an npm package name.
 * Anything else is a `PluginSourceError`.
 *
 * A bare name is always an npm package, even when a directory of that name
 * is in the current directory — as npm and pnpm read it. A directory is
 * written `./name`.
 *
 * The result is normalized, so it is absolute, expanded and fully checked.
 */
export function parsePluginSource(input: string, options: ParseOptions = {}): PluginSource {
  if (typeof input !== 'string') {
    throw new PluginSourceError(`A plugin source is a string, got ${typeof input}.`);
  }
  const text = input.trim();
  if (!text) {
    throw new PluginSourceError(
      'The plugin source is empty. Give a directory, a package or a repository.'
    );
  }
  if (hasControlChars(text)) {
    throw new PluginSourceError(
      `The plugin source ${show(text)} has control characters in it; write it on one line.`
    );
  }
  if (text.startsWith('-')) {
    throw new PluginSourceError(
      `The plugin source ${show(text)} starts with "-", so it looks like an option. ` +
        'A directory that starts with "-" is written ./-name or local:./-name.'
    );
  }

  const exists = options.exists ?? existsSync;
  const customKinds = options.customKinds ?? [];
  const kindMatch = new RegExp(`^(${KIND_PATTERN.source.slice(1, -1)}):(.*)$`).exec(text);
  const kind = kindMatch?.[1];
  const rest = kindMatch?.[2] ?? '';

  // 1. explicit prefixes
  if (kind === 'local') return normalizePluginSource(localFromDir(rest, text));
  if (kind === 'file' && rest.startsWith('//')) {
    return normalizePluginSource(localFromFileUrl(rest));
  }
  if (kind === 'npm') {
    if (!rest) {
      throw new PluginSourceError(
        `${show(text)} names no package: write npm:name or npm:@scope/name@version.`
      );
    }
    return normalizePluginSource(npmWithSubdir(rest));
  }
  if (kind === 'url') return normalizePluginSource(forcedUrl(rest, text));
  if (kind === 'index') return normalizePluginSource(indexFromRest(rest, text));
  // A built-in's name is not a product's kind, whatever the list says: `git://…`
  // is a remote, and gets there at step 3.
  if (
    kind !== undefined &&
    customKinds.includes(kind) &&
    !(BUILTIN_KINDS as readonly string[]).includes(kind)
  ) {
    return { type: kind, value: rest };
  }
  if (kind === 'github') {
    const colon = rest.indexOf(':');
    if (colon >= 0) {
      throw new PluginSourceError(
        `${show(text)}: a subdirectory goes after the repository, github:owner/repo/sub/dir.`
      );
    }
    const at = rest.indexOf('@');
    const location = at < 0 ? rest : rest.slice(0, at);
    const ref = at < 0 ? undefined : rest.slice(at + 1);
    const segments = location.split('/');
    const [owner, repo, ...subdirSegments] = segments;
    if (!owner || !repo) {
      throw new PluginSourceError(
        `${show(text)} is not a GitHub repository: write github:owner/repo, github:owner/repo@ref or github:owner/repo/sub/dir.`
      );
    }
    if (!segments.every((segment) => SUBDIR_SEGMENT.test(segment))) {
      throw new PluginSourceError(
        `${show(text)} has characters in owner, repository or subdirectory that do not belong there (letters, digits, ".", "_" and "-" only).`
      );
    }
    return normalizePluginSource({
      type: 'git',
      url: `https://github.com/${owner}/${repo}`,
      ref,
      subdir: subdirSegments.length > 0 ? subdirSegments.join('/') : undefined,
    });
  }

  // 2. a path
  const isPath = /^(?:\.{1,2}\/|\/|~(?:\/|$))/.test(text);
  if (isPath) return normalizePluginSource(localFromDir(text, text));
  if (kind === undefined && text.includes('/') && exists(text.split('#')[0])) {
    return normalizePluginSource(localFromDir(text, text));
  }
  if (text.startsWith('github.com/')) {
    if (text.includes('@')) {
      throw new PluginSourceError(
        `${show(text)}: name the ref after "#", as github.com/owner/repo#<ref>.`
      );
    }
    return normalizePluginSource(gitWithFragment(`https://${text}`, text));
  }

  // 3. a git remote
  const git = gitFromText(text);
  if (git) return normalizePluginSource(git);

  // 4. an address, by extension
  if ((kind === undefined || kind === 'https') && codeloadArchiveFormat(text)) {
    return normalizePluginSource(urlFromText(text, text));
  }
  let pathname = '';
  if (kind === 'https' || (kind === 'http' && rest.startsWith('//'))) {
    try {
      pathname = new URL(text).pathname;
    } catch {
      // not a URL at all: reported below
    }
    if (endsWithExtension(pathname)) return normalizePluginSource(urlFromText(text, text));
  }
  // plain http away from this machine is refused whatever the extension is
  if (kind === 'http' && rest.startsWith('//')) {
    return normalizePluginSource(urlFromText(text, text));
  }

  // 5. the shape of a package name
  if (kind === undefined) {
    try {
      return normalizePluginSource({ type: 'npm', spec: text });
    } catch {
      // not a package name: reported below
    }
  }

  if (kind !== undefined && !rest.startsWith('//')) {
    throw new PluginSourceError(
      `${show(text)} starts with the unknown source kind "${kind}". Available kinds: ${availableKinds(customKinds)}.`
    );
  }
  throw new PluginSourceError(
    `${show(text)} is not a plugin source this recognizes. ${unrecognised(customKinds)}`
  );
}

/**
 * Check every field of `source`, fill in what is implied, and return the
 * result as a new object. The argument is left as it is. What does not make
 * sense is a `PluginSourceError`.
 *
 * A kind that is not built in is passed on as it is, with only `type` checked:
 * what its fields mean is for the product that registered it.
 */
export function normalizePluginSource(source: PluginSource): PluginSource {
  if (typeof source !== 'object' || source === null) {
    throw new PluginSourceError(
      `A plugin source is an object, got ${source === null ? 'null' : typeof source}.`
    );
  }
  const raw = source as unknown as Record<string, unknown>;
  if (typeof raw.type !== 'string' || raw.type.length === 0) {
    throw new PluginSourceError(
      `The plugin source has no type; it is one of: git, npm, local, url, index, or a registered kind.`
    );
  }

  const string = (key: string, what: string): string | undefined => {
    const value = raw[key];
    if (value === undefined) return undefined;
    if (typeof value !== 'string') {
      throw new PluginSourceError(
        `${what} of the ${raw.type} source must be a string, got ${typeof value}.`
      );
    }
    return value.trim();
  };
  const required = (key: string, what: string): string => {
    const value = string(key, what);
    if (value === undefined || value.length === 0) {
      throw new PluginSourceError(`The ${raw.type} source has no ${what}.`);
    }
    return value;
  };
  /** text that goes on a command line as one argument */
  const argument = (key: string, what: string, max: number): string | undefined => {
    const value = string(key, what);
    if (value === undefined) return undefined;
    if (value.length === 0) {
      throw new PluginSourceError(`The ${raw.type} source has an empty ${what}.`);
    }
    if (hasControlChars(value)) {
      throw new PluginSourceError(
        `${what} ${show(value)} of the ${raw.type} source has control characters in it.`
      );
    }
    if (value.startsWith('-')) {
      throw new PluginSourceError(
        `${what} ${show(value)} of the ${raw.type} source starts with "-", so it looks like an option.`
      );
    }
    if (value.length > max) {
      throw new PluginSourceError(
        `${what} of the ${raw.type} source is longer than ${max} characters.`
      );
    }
    return value;
  };
  const subdir = (): string | undefined => {
    const value = raw.subdir;
    if (value === undefined) return undefined;
    if (typeof value !== 'string') {
      throw new PluginSourceError(
        `subdir of the ${raw.type} source must be a string, got ${typeof value}.`
      );
    }
    return validateSubdir(value);
  };
  const name = (): string | undefined => {
    const value = raw.name;
    if (value === undefined) return undefined;
    if (typeof value !== 'string') {
      throw new PluginSourceError(
        `name of the ${raw.type} source must be a string, got ${typeof value}.`
      );
    }
    try {
      return validatePluginName(value.trim());
    } catch (error) {
      throw new PluginSourceError((error as Error).message);
    }
  };
  /** https, or http on this machine */
  const webAddress = (key: string, what: string, allowInsecure: boolean): string => {
    const value = required(key, what);
    if (hasControlChars(value)) {
      throw new PluginSourceError(`${what} ${show(value)} has control characters in it.`);
    }
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new PluginSourceError(`${what} ${show(value)} of the ${raw.type} source is not a URL.`);
    }
    if (parsed.protocol === 'https:') return value;
    if (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)) return value;
    if (allowInsecure && parsed.protocol === 'http:' && raw.insecure === true) return value;
    if (allowInsecure && parsed.protocol === 'http:') {
      throw new PluginSourceError(
        `${what} ${show(value)} is plain http://, which anyone on the way can read or change. Use https://, or set insecure: true.`
      );
    }
    throw new PluginSourceError(
      `${what} ${show(value)} of the ${raw.type} source must be ${allowInsecure ? 'an https:// address (or http:// on localhost, or with insecure: true)' : 'an https:// address, or http:// on localhost'}.`
    );
  };

  switch (raw.type) {
    case 'git': {
      const url = required('url', 'url');
      if (!validateGitUrl(url)) {
        throw new PluginSourceError(
          `url ${show(url)} is not a git remote. Accepted: ${describeGitUrlForms()}. A directory on this machine is a local source, not a git remote.`
        );
      }
      const ref = argument('ref', 'ref', GIT_REF_MAX_LENGTH);
      const out: Record<string, unknown> = {
        type: 'git',
        url,
        ref,
        subdir: subdir(),
        name: name(),
      };
      return out as PluginSource;
    }
    case 'npm': {
      const spec = required('spec', 'spec');
      if (hasControlChars(spec)) {
        throw new PluginSourceError(`spec ${show(spec)} has control characters in it.`);
      }
      if (spec.startsWith('-')) {
        throw new PluginSourceError(
          `spec ${show(spec)} starts with "-", so it looks like an option.`
        );
      }
      if (spec.length > NPM_SPEC_MAX_LENGTH) {
        throw new PluginSourceError(
          `spec of the npm source is longer than ${NPM_SPEC_MAX_LENGTH} characters.`
        );
      }
      const packageName = stripNpmVersion(spec);
      const version = spec.length > packageName.length ? spec.slice(packageName.length + 1) : '';
      if (spec.length > packageName.length && version === '') {
        throw new PluginSourceError(`spec ${show(spec)} has a "@" with no version after it.`);
      }
      if (!NPM_PACKAGE_NAME_PATTERN.test(packageName)) {
        throw new PluginSourceError(
          `${show(spec)} is not an npm package: write the name in lower case, with letters, digits, "-", "_" or ".", as name or @scope/name.`
        );
      }
      if (version !== '' && !NPM_VERSION_CHARS.test(version)) {
        throw new PluginSourceError(
          `The version in ${show(spec)} has characters that do not belong in one (no spaces); write name@1.2.3, name@^2.0.0 or name@next.`
        );
      }
      const registry =
        raw.registry === undefined ? undefined : webAddress('registry', 'registry', false);
      const out: Record<string, unknown> = {
        type: 'npm',
        spec,
        registry,
        subdir: subdir(),
        name: name(),
      };
      return out as PluginSource;
    }
    case 'local': {
      const dir = required('dir', 'dir');
      if (hasControlChars(dir)) {
        throw new PluginSourceError(`dir ${show(dir)} has control characters in it.`);
      }
      const out: Record<string, unknown> = {
        type: 'local',
        dir: path.resolve(expandHome(dir)),
        subdir: subdir(),
        name: name(),
      };
      return out as PluginSource;
    }
    case 'url': {
      const integrity = string('integrity', 'integrity');
      if (integrity !== undefined && integrity.length === 0) {
        throw new PluginSourceError('The url source has an empty integrity.');
      }
      const out: Record<string, unknown> = {
        type: 'url',
        url: webAddress('url', 'url', true),
        integrity,
        subdir: subdir(),
        name: name(),
      };
      if (raw.insecure !== undefined && typeof raw.insecure !== 'boolean') {
        throw new PluginSourceError(
          `insecure of the url source must be true or false, got ${typeof raw.insecure}.`
        );
      }
      out.insecure = raw.insecure;
      return out as PluginSource;
    }
    case 'index': {
      const entryName = required('name', 'entry name');
      const out: Record<string, unknown> = { type: 'index', index: raw.index, name: entryName };
      return out as PluginSource;
    }
    default:
      return { ...raw } as PluginSource;
  }
}

/**
 * The subdirectory of a plugin inside a repository, a package or an archive,
 * `/`-separated and without a leading or trailing `/`. Throws a
 * `PluginSourceError` that says why when it cannot be one.
 */
export function validateSubdir(subdir: string): string {
  if (typeof subdir !== 'string') {
    throw new PluginSourceError(`The subdirectory must be a string, got ${typeof subdir}.`);
  }
  if (hasControlChars(subdir)) {
    throw new PluginSourceError(`The subdirectory ${show(subdir)} has control characters in it.`);
  }
  if (subdir.includes('\\')) {
    throw new PluginSourceError(
      `The subdirectory ${show(subdir)} has a "\\" in it; separate the folders with "/".`
    );
  }
  if (subdir.startsWith('/')) {
    throw new PluginSourceError(
      `The subdirectory ${show(subdir)} is absolute; give it relative to the repository, package or archive root.`
    );
  }
  const value = subdir.replace(/^\/+|\/+$/g, '');
  if (value.length === 0) {
    throw new PluginSourceError('The subdirectory is empty; leave it out for the root.');
  }
  if (value.length > SUBDIR_MAX_LENGTH) {
    throw new PluginSourceError(
      `The subdirectory ${show(value)} is longer than ${SUBDIR_MAX_LENGTH} characters.`
    );
  }
  const segments = value.split('/');
  if (segments.length > SUBDIR_MAX_SEGMENTS) {
    throw new PluginSourceError(
      `The subdirectory ${show(value)} has more than ${SUBDIR_MAX_SEGMENTS} folders in it.`
    );
  }
  for (const segment of segments) {
    if (segment === '.' || segment === '..') {
      throw new PluginSourceError(
        `The subdirectory ${show(value)} has "${segment}" in it; give the path from the root.`
      );
    }
    if (!SUBDIR_SEGMENT.test(segment)) {
      throw new PluginSourceError(
        `The subdirectory ${show(value)} has ${show(segment)} in it; a folder is letters, digits, ".", "_" or "-".`
      );
    }
  }
  return value;
}

/**
 * The directory name of a package: its name without the scope. Throws a
 * `PluginSourceError` when `pkgName` is not a package name (no version here).
 */
export function pluginNameFromPackageName(pkgName: string): string {
  if (typeof pkgName !== 'string' || !NPM_PACKAGE_NAME_PATTERN.test(pkgName)) {
    throw new PluginSourceError(
      `${show(pkgName)} is not an npm package name (name or @scope/name, lower case, no version).`
    );
  }
  const slash = pkgName.indexOf('/');
  return slash < 0 ? pkgName : pkgName.slice(slash + 1);
}

/** `@scope/name@^1` → `@scope/name`; a name without a version is returned as it is. */
export function stripNpmVersion(spec: string): string {
  if (typeof spec !== 'string') return '';
  const scoped = spec.startsWith('@');
  const start = scoped ? spec.indexOf('/') + 1 : 0;
  if (scoped && start === 0) return spec;
  const at = spec.indexOf('@', start);
  return at < 0 ? spec : spec.slice(0, at);
}

/**
 * One line about a source, for logs and listings:
 * `git https://github.com/acme/plugins@v1.0.0 (packages/foo)`, `npm @acme/foo@^1`.
 */
export function describePluginSource(source: PluginSource): string {
  const withSubdir = (head: string, subdir: unknown): string =>
    typeof subdir === 'string' && subdir ? `${head} (${subdir})` : head;
  const { type } = source as { type: string };
  if (type === 'git') {
    const git = source as { url: string; ref?: string; subdir?: string };
    return withSubdir(`git ${git.url}${git.ref ? `@${git.ref}` : ''}`, git.subdir);
  }
  if (type === 'npm') {
    const npm = source as { spec: string; subdir?: string };
    return withSubdir(`npm ${npm.spec}`, npm.subdir);
  }
  if (type === 'local') {
    const local = source as { dir: string; subdir?: string };
    return withSubdir(`local ${local.dir}`, local.subdir);
  }
  if (type === 'url') {
    return `url ${(source as { url: string }).url}`;
  }
  if (type === 'index') {
    return `index ${(source as { name: string }).name}`;
  }
  const value = (source as { value?: unknown }).value;
  return typeof value === 'string' && value ? `${type} ${value}` : type;
}
