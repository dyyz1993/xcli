/**
 * A plugin source, as data.
 *
 * Every way of getting a plugin is one of these shapes. Built in are `git`,
 * `npm`, `local`, `url` and `index` (a static listing that points at the
 * others); a product can register more on `PluginInstaller.sources`. The
 * shorthand strings typed on a command line are parsed into the same shapes
 * by `parsePluginSource`.
 *
 * An installed plugin is one directory. Where its files came from and what
 * "this exact plugin" means for that source (a commit, a version, a digest)
 * is recorded in the manifest next to the plugin directories, so updates and
 * removals need nothing else.
 */

export interface GitSource {
  type: 'git';
  /** remote URL: `https://`, `git://`, `git+https://`, `git+ssh://`, `ssh://` or `git@host:path` */
  url: string;
  /** branch, tag or commit; the remote's default branch when omitted */
  ref?: string;
  /** directory of the plugin inside the repository; the repository root when omitted */
  subdir?: string;
  /** overrides the directory name; by default the package name without its scope */
  name?: string;
}

export interface NpmSource {
  type: 'npm';
  /** package name with an optional version, range or dist-tag: `pkg`, `@scope/pkg@^1`, `pkg@next` */
  spec: string;
  /** registry to ask; by default whatever the user's npm configuration says */
  registry?: string;
  /** directory of the plugin inside the package, when the package holds more than its plugin */
  subdir?: string;
  name?: string;
}

export interface LocalSource {
  type: 'local';
  /** directory that holds the plugin; `~` is expanded */
  dir: string;
  /** directory of the plugin below `dir`, when `dir` holds more than its plugin */
  subdir?: string;
  name?: string;
}

export interface UrlSource {
  type: 'url';
  /** `https://` URL of a tarball (`.tgz`, `.tar.gz`, `.tar`) or of one plugin file (`.js`, `.cjs`, `.mjs`, `.ts`) */
  url: string;
  /** expected digest — SRI, `<algo>-<hex>` or bare hex; a download that does not match is refused */
  integrity?: string;
  /** allow plain `http:`; off by default, except for localhost */
  insecure?: boolean;
  /** directory of the plugin inside the tarball, when it holds more than its plugin */
  subdir?: string;
  name?: string;
}

/** One plugin in a static index, as the installer hands it on. */
export interface PluginIndexEntry {
  name: string;
  /** the version the listing says the plugin is at; checked against package.json after the fetch */
  version: string;
  /** the repository, the directory in it and the ref, as the listing writes them */
  source: GitSource;
  /** the commit the listing says the git source is at; checked against HEAD after the fetch */
  commit?: string;
  description?: string;
  /** permissions the listing declares for the plugin; the access report holds the code against them */
  permissions?: string[];
  /** the listing was reviewed by a maintainer: medium risk is disclosed, not asked */
  reviewed?: boolean;
  /** the listing no longer maintains the plugin */
  deprecated?: { message: string; replacedBy?: string };
  /** the entry's other fields, as they were: what a product reads for itself (a site, a version floor, …) */
  extra?: Record<string, unknown>;
}

/** A static index as read: its plugins, and — in the object form — when it last changed. */
export interface PluginIndexDocument {
  /** the format the index is in; there is one, `PLUGIN_INDEX_VERSION` */
  version: number;
  /** when the index last changed, as the index says it; for display only. A bare array says nothing. */
  updated?: string;
  plugins: PluginIndexEntry[];
}

/**
 * A static index as given, before it is read: the object form or a bare array.
 * Whether it is one is checked when it is read; the type only keeps out what
 * is not an index at all.
 */
export type PluginIndexInput =
  readonly unknown[] | { plugins: readonly unknown[]; [field: string]: unknown };

export interface IndexSource {
  type: 'index';
  /** where the index comes from: an `http(s)://` URL, a file path, or the parsed index itself */
  index: string | PluginIndexInput;
  /** name of the entry to install */
  name: string;
}

/**
 * A source kind a product registered itself; `type` is the kind.
 *
 * Its other fields are whatever that product's kind declares, so they are
 * typed loosely here — loosely enough that `source.type === 'git'` still
 * narrows a `PluginSource` to `GitSource` with usable fields rather than to
 * `unknown`. The handler for a custom kind declares the kind's real shape
 * itself and gets it typed (see `SourceRegistry.register`).
 */
export interface CustomSource {
  type: string;
  /** for a shorthand `kind:rest` string, `rest` */
  value?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a product's own fields, of any type
  [key: string]: any;
}

export type PluginSource =
  GitSource | NpmSource | LocalSource | UrlSource | IndexSource | CustomSource;

export type BuiltinSourceType = 'git' | 'npm' | 'local' | 'url' | 'index';

/** A source kind: one of the built-in ones, or one a product registered. */
export type PluginSourceType = BuiltinSourceType | (string & Record<never, never>);

/** The source shape of kind `K`: the built-in shape, or `CustomSource` for a product's kind. */
export type PluginSourceOf<K extends PluginSourceType> = K extends BuiltinSourceType
  ? Extract<PluginSource, { type: K }>
  : CustomSource;

/** Streams an install talks on; defaults to the process streams. */
export interface InstallIo {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream & { isTTY?: boolean };
}

/** Run a program with an argument array, never through a shell. Rejects with `ProcessError`. */
export type ProgramRunner = (
  file: string,
  args: string[],
  options?: {
    cwd?: string;
    timeoutMs?: number;
    maxBuffer?: number;
    env?: NodeJS.ProcessEnv;
  }
) => Promise<{ stdout: string; stderr: string }>;

/**
 * What a source kind is given to bring a plugin's files over.
 *
 * `stagingDir` is an empty directory on the same filesystem as the plugins
 * directory; the source kind fills it with the plugin's files, and nothing
 * else. Verification, the access gate, moving the directory into place and
 * the manifest are not its business — the installer does them for every kind
 * alike. When a kind throws, whatever it put into `stagingDir` is the
 * installer's to discard: a kind may simply throw.
 */
export interface AcquireContext {
  stagingDir: string;
  /** scratch directory for downloads and clones; removed afterwards */
  workDir: string;
  fetch: typeof fetch;
  run: ProgramRunner;
  /** per program call */
  timeoutMs: number;
  io: InstallIo;
  /** programs to call */
  bins: { git: string; npm: string };
  signal?: AbortSignal;
}

/** What a source kind reports back once the files are in `stagingDir`. */
export interface AcquireResult {
  /** package name; the installer uses it without its scope as the directory name */
  name?: string;
  version?: string;
  /** what "this exact plugin" means for this source, recorded in the manifest */
  resolved?: Record<string, string>;
  warnings?: string[];
}

/** A source kind. `void` is accepted when there is nothing to report. */
export type SourceAcquirer<S extends PluginSource = PluginSource> = (
  source: S,
  context: AcquireContext
) => Promise<AcquireResult | void>;

/**
 * A source kind whatever plugin shape it takes — the type a registry stores.
 * A kind declares the shape it is given (`SourceAcquirer<GistSource>`); the
 * registry hands each kind only sources of its own `type`.
 */
export type AnySourceAcquirer = (
  source: never,
  context: AcquireContext
) => Promise<AcquireResult | void>;

/** A plugin found inside a repository or package that holds several. */
export interface PluginCandidate {
  name: string;
  /** directory of the plugin below the root that was looked at; `''` for the root itself */
  subdir: string;
  version?: string;
  description?: string;
}

/** A dependency the installer installed into a plugin's own `node_modules`. */
export interface InstalledDependency {
  name: string;
  /** as the plugin declared it */
  spec: string;
  /** the exact version npm installed */
  version: string;
}

/** What the installer knows about a plugin in the plugins directory. */
export interface InstalledPlugin {
  /** directory name */
  name: string;
  /** `name` in the plugin's package.json, when there is one */
  packageName?: string;
  version?: string;
  path: string;
  source: PluginSource;
  /** for this source: the commit, the version, the digest… */
  resolved: Record<string, string>;
  /** ISO time */
  installedAt: string;
  warnings: string[];
  /**
   * what was installed into the plugin's own `node_modules` because it
   * declared it (`installDependencies`); by name, left out when nothing was
   */
  installedDependencies?: InstalledDependency[];
}

/** One package a plugin declares under `dependencies` in its package.json. */
export interface PluginDependency {
  name: string;
  /** as declared: a range, a version, a tag, `file:…`, `workspace:…` */
  spec: string;
}
