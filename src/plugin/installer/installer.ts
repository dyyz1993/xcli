import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { analyzePlugin, type PluginAccessReport } from '../access-report.js';
import { gateOnPluginAccess } from '../access-gate.js';
import { findPluginCandidates, isPluginRoot, readPluginPackage } from './candidates.js';
import { treeDigest } from './digest.js';
import { execFileText } from './exec.js';
import {
  PluginAlreadyInstalledError,
  PluginIntegrityError,
  PluginInvalidError,
  PluginNotFoundError,
  PluginNotInstalledError,
  PluginSourceError,
} from './errors.js';
import {
  assertNoSymlinks,
  copyTree,
  makeStagingDir,
  moveIntoPlace,
  removeStaleLeftovers,
  validatePluginName,
} from './fs-safe.js';
import { installPluginDependencies } from './dependency-install.js';
import { acquireGit } from './git.js';
import { acquireLocal } from './local.js';
import { readManifest, removeManifestEntry, upsertManifestEntry } from './manifest.js';
import { acquireNpm, validateNpmRegistry } from './npm.js';
import { findIndexEntry, loadPluginIndex, loadPluginIndexDocument } from './plugin-index.js';
import { linkPluginRuntime } from '../plugin-runtime.js';
import {
  providedPackageNames,
  uninstalledDependencies,
  uninstalledDependenciesWarning,
} from '../dependencies.js';
import {
  describePluginSource,
  normalizePluginSource,
  parsePluginSource,
  pluginNameFromPackageName,
  stripNpmVersion,
} from './source.js';
import { SourceRegistry } from './sources.js';
import type {
  AcquireContext,
  AcquireResult,
  InstallIo,
  PluginCandidate,
  PluginIndexDocument,
  PluginIndexEntry,
  PluginIndexInput,
  PluginDependency,
  PluginSource,
  SourceAcquirer,
  InstalledPlugin,
  InstalledDependency,
} from './types.js';
import { acquireUrl } from './url.js';
import { verifyPlugin } from './verify.js';

const DEFAULT_TIMEOUT_MS = 300_000;
/** The package.json key that holds a plugin's metadata when the product names none. */
const DEFAULT_METADATA_FIELD = 'xcli';
const BUILTIN_KINDS: readonly string[] = ['git', 'npm', 'local', 'url', 'index'];
/** Staging roots are `.<this>.staging-<hex>` inside the plugins directory. */
const STAGING_NAME = 'incoming';

/** What a listing (an index entry) says about a plugin, beyond where its files are. */
interface Listing {
  /** an index named the files: its `path` is the directory that holds the package.json */
  fromIndex: boolean;
  reviewed?: boolean;
  permissions?: string[];
  /** the version the listing says the plugin is; checked against package.json */
  version?: string;
  /** the commit the listing says a git source is at; checked against HEAD */
  commit?: string;
  deprecated?: { message: string; replacedBy?: string };
  /** where the listing was read from, for the manifest */
  index?: string;
}

export interface PluginInstallerOptions {
  /**
   * Where plugins go: one directory per plugin, plus the manifest. Required —
   * the framework has no default directory for plugins; a product passes its
   * own.
   */
  pluginsDir: string;
  /** the package.json key that holds the plugin metadata; default `'xcli'` */
  metadataField?: string;
  /** refuse a plugin whose package.json has no such key, instead of warning about it */
  requireMetadata?: boolean;
  /** the CLI's name, only used to word the "plugin inspect" hints; no hint without it */
  productName?: string;
  /** hosts that are package infrastructure rather than user sites; see the access report */
  infrastructureHosts?: string[];
  /** streams installs talk on; default the process streams */
  io?: InstallIo;
  /** the caller read the access reports and accepts them, for every install */
  yes?: boolean;
  /**
   * Install what a plugin declares under `dependencies` in its own
   * package.json when the plugin is installed — only that list (never its
   * `devDependencies`, `peerDependencies` or `optionalDependencies`), with
   * npm's lifecycle scripts disabled, into the plugin's own `node_modules`,
   * after the access gate. Off by default: the code of those packages runs
   * with the plugin, and the access report does not read them.
   */
  installDependencies?: boolean;
  /**
   * The registry npm installs a plugin's dependencies from; by default
   * whatever the user's npm configuration says. A plugin that came from an
   * `npm` source naming a `registry` uses that one.
   */
  registry?: string;
  /** used for downloads and index lookups; default the global fetch */
  fetch?: typeof fetch;
  /** per program call and download; default 5 minutes */
  timeoutMs?: number;
  gitBin?: string;
  npmBin?: string;
  /** source kinds to know from the start; the same as calling `sources.register` afterwards */
  sources?: Record<string, SourceAcquirer>;
  /** told what an install is doing; for a CLI that wants to show it */
  onProgress?: (event: InstallProgress) => void;
}

export interface InstallOptions {
  /** replace a plugin that is already installed under that name */
  force?: boolean;
  /** the caller read the access report and accepts it (see access-gate.ts) */
  yes?: boolean;
  /**
   * The caller knows this plugin was reviewed — an entry of a marketplace the
   * product runs itself, for instance, where no index says so. A plugin that is
   * merely medium risk is then disclosed and installed where it would be asked
   * about; high risk is never waived by it. Left out, the listing's own
   * `reviewed` decides; given, it outranks the listing.
   */
  reviewed?: boolean;
  io?: InstallIo;
  /** per program call and download; default the installer's */
  timeoutMs?: number;
  /** what to call the plugin, instead of its package's name — a CLI's `--name` */
  name?: string;
  /** for this call only: install the plugin's `dependencies` (see `PluginInstallerOptions.installDependencies`); default the installer's */
  installDependencies?: boolean;
}

export type InstallPhase = 'acquire' | 'verify' | 'gate' | 'dependencies' | 'place';

export interface InstallProgress {
  phase: InstallPhase;
  message: string;
}

export interface UpdateResult {
  plugin: InstalledPlugin;
  /** whether what is installed now differs from what was installed before */
  changed: boolean;
  previous: InstalledPlugin;
}

/** What `inspect` found: a plugin's access report without installing it, or the plugins a source holds. */
export interface SourceInspection {
  /** the plugin's name, when the source is one plugin */
  name?: string;
  /** that one plugin's access report */
  report?: PluginAccessReport;
  /** the plugins below the root, when the root itself is none */
  candidates: PluginCandidate[];
  warnings: string[];
  /**
   * what the one plugin declares under `dependencies` for which nothing
   * installed the package: neither provided by the host, nor carried by the
   * plugin under its own `node_modules`. Only for a source that is one
   * plugin; `[]` when it declares none such.
   */
  uninstalledDependencies?: PluginDependency[];
}

/**
 * Installs plugins into one directory, from every kind of source alike.
 *
 * An install is the same whatever the source:
 *
 *   1. the source kind brings the plugin's files into a staging directory
 *      next to the plugins (`.incoming.staging-…`)
 *   2. the files are checked — an `index.ts` or `index.js` where the loader looks
 *   3. the access report is made and the gate asks, unless the risk is low,
 *      the plugin is local, or consent was given
 *   4. the staging directory is renamed into place; a failed install leaves
 *      nothing behind
 *   5. where the plugin came from and which exact version it is (a commit, a
 *      version, a digest) is written to the manifest, so `update` and
 *      `uninstall` need nothing else
 *
 * Every plugin is one directory named after its package without the scope,
 * so `@acme/tools` and `tools` are one plugin to the loader.
 *
 * Source kinds are on `sources`: the built-in `git`, `npm`, `local` and `url`,
 * and kinds a product registers. A kind only brings files over; the five steps
 * above are not any kind's to change.
 */
export class PluginInstaller {
  readonly pluginsDir: string;
  readonly sources: SourceRegistry;

  private readonly metadataField: string | undefined;
  private readonly requireMetadata: boolean;
  private readonly productName: string | undefined;
  private readonly infrastructureHosts: string[] | undefined;
  private readonly io: InstallIo;
  private readonly yes: boolean;
  private readonly fetch: typeof fetch | undefined;
  private readonly installDependencies: boolean;
  private readonly registry: string | undefined;
  private readonly timeoutMs: number;
  private readonly bins: { git: string; npm: string };
  private readonly onProgress: ((event: InstallProgress) => void) | undefined;
  /** installs, updates and removals take turns: they share the manifest */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: PluginInstallerOptions) {
    if (!options || typeof options.pluginsDir !== 'string' || !options.pluginsDir.trim()) {
      throw new Error(
        'PluginInstaller needs a pluginsDir: the framework has no default directory for plugins. ' +
          'Pass the directory your product keeps plugins in.'
      );
    }
    this.pluginsDir = resolve(options.pluginsDir.trim());
    this.metadataField = options.metadataField;
    this.requireMetadata = options.requireMetadata === true;
    this.productName = options.productName;
    this.infrastructureHosts = options.infrastructureHosts;
    this.io = options.io ?? { input: process.stdin, output: process.stderr };
    this.yes = options.yes === true;
    this.fetch = options.fetch;
    this.installDependencies = options.installDependencies === true;
    // Checked as npm would read it: the same rule as an npm source's registry.
    this.registry =
      options.registry === undefined ? undefined : validateNpmRegistry(options.registry);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.bins = { git: options.gitBin ?? 'git', npm: options.npmBin ?? 'npm' };
    this.onProgress = options.onProgress;
    // A product's kinds come last, so registering a built-in's name replaces it.
    this.sources = new SourceRegistry({
      git: acquireGit,
      npm: acquireNpm,
      local: acquireLocal,
      url: acquireUrl,
      ...options.sources,
    });
  }

  /**
   * Install one plugin.
   *
   * `source` is a `PluginSource` or a shorthand for one (`parsePluginSource`).
   * A source that holds several plugins and names none of them is refused
   * with a list of them; one that holds exactly one, below its root, installs
   * that one.
   *
   * Throws `PluginAlreadyInstalledError` when a plugin of that name is
   * installed, unless `force` is set.
   */
  install(source: PluginSource | string, options: InstallOptions = {}): Promise<InstalledPlugin> {
    return this.exclusive(async () => {
      const { source: normalized, listing } = await this.resolveSource(source);
      this.assertNotInstalled(options.name ?? this.expectedName(normalized), options);
      return this.installOne(normalized, listing, options);
    });
  }

  /**
   * Install every plugin the source holds. The source is fetched once; each
   * plugin passes the gate on its own.
   */
  installAll(
    source: PluginSource | string,
    options: InstallOptions = {}
  ): Promise<InstalledPlugin[]> {
    return this.exclusive(async () => {
      const { source: normalized, listing } = await this.resolveSource(source);
      const io = this.ioOf(options);
      const root = this.openRoot();
      try {
        const whole = this.context(root, io, options.timeoutMs);
        const acquired = await this.acquire(normalized, whole);
        if (isPluginRoot(whole.stagingDir)) {
          return [await this.finish(normalized, listing, whole, acquired, options)];
        }

        const candidates = findPluginCandidates(whole.stagingDir);
        if (candidates.length === 0) throw new PluginInvalidError(noPluginMessage(normalized));

        const installed: InstalledPlugin[] = [];
        for (const candidate of candidates) {
          const each = this.openRoot();
          const context = this.context(each, io, options.timeoutMs);
          try {
            copyTree(join(whole.stagingDir, candidate.subdir), context.stagingDir);
            installed.push(
              await this.finish(
                withSubdir(normalized, candidate.subdir),
                listing,
                context,
                { resolved: acquired.resolved },
                options
              )
            );
          } finally {
            rmSync(each, { recursive: true, force: true });
          }
        }
        return installed;
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

  /**
   * Look without installing: the access report of the one plugin the source
   * is, or the plugins the source holds.
   */
  async inspect(
    source: PluginSource | string,
    options: InstallOptions = {}
  ): Promise<SourceInspection> {
    const { source: normalized, listing } = await this.resolveSource(source);
    const root = this.openRoot();
    try {
      const context = this.context(root, this.ioOf(options), options.timeoutMs);
      await this.acquire(normalized, context);

      const pkg = readPluginPackage(context.stagingDir, {
        metadataField: this.effectiveMetadataField,
      });
      const verify = verifyPlugin(context.stagingDir, { metadataField: this.metadataField });
      const warnings = [...(verify.warnings ?? [])];
      if (!isPluginRoot(context.stagingDir)) {
        return { candidates: findPluginCandidates(context.stagingDir), warnings };
      }
      const report = analyzePlugin(context.stagingDir, {
        metadataField: this.metadataField,
        infrastructureHosts: this.infrastructureHosts,
        declaredPermissions: listing.permissions,
      });
      return {
        name: this.nameOf(normalized, pkg, {}, {}),
        report,
        candidates: [],
        warnings,
        uninstalledDependencies: uninstalledDependencies(
          context.stagingDir,
          providedPackageNames()
        ),
      };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  /** Remove a plugin: its directory and its manifest entry. */
  uninstall(name: string): Promise<void> {
    // eslint-disable-next-line require-await -- takes its turn with the others
    return this.exclusive(async () => {
      const entry = this.entryOf(name);
      const target = join(this.pluginsDir, entry.name);
      assertInside(this.pluginsDir, target);
      if (existsSync(target)) rmSync(target, { recursive: true, force: true });
      removeManifestEntry(this.pluginsDir, entry.name);
    });
  }

  /**
   * Install the recorded source of `name` again and keep what comes back.
   *
   * An update is new code: it goes through the gate again, and a listing's
   * review does not carry over. The caller may say again that it was reviewed
   * (`reviewed`). `changed` says whether what is installed now is another
   * commit, version or digest than before.
   */
  update(name: string, options: InstallOptions = {}): Promise<UpdateResult> {
    return this.exclusive(async () => {
      // An update is the recorded source again: never a new name.
      const previous = this.entryOf(name);
      const { source } = await this.resolveSource(previous.source);
      const plugin = await this.installOne(
        source,
        { fromIndex: false },
        {
          force: true,
          yes: options.yes,
          reviewed: options.reviewed,
          io: options.io,
          timeoutMs: options.timeoutMs,
          installDependencies: options.installDependencies,
        }
      );
      return { plugin, changed: !sameResolved(previous.resolved, plugin.resolved), previous };
    });
  }

  /** Every installed plugin, as the manifest records them. */
  // eslint-disable-next-line require-await -- one shape for every method a CLI awaits
  async list(): Promise<InstalledPlugin[]> {
    return readManifest<InstalledPlugin>(this.pluginsDir).plugins;
  }

  // eslint-disable-next-line require-await -- one shape for every method a CLI awaits
  async get(name: string): Promise<InstalledPlugin | undefined> {
    const safe = scopelessOrNull(name) ?? name;
    return readManifest<InstalledPlugin>(this.pluginsDir).plugins.find((p) => p.name === safe);
  }

  async isInstalled(name: string): Promise<boolean> {
    return (await this.get(name)) !== undefined;
  }

  /**
   * Read a static index whole: the format, when the index last changed, and
   * its plugins. `from` is an `http(s)://` URL, a file path, or the listing itself.
   * Every entry is checked, and the whole index is refused for any breach.
   */
  readIndex(from: string | PluginIndexInput): Promise<PluginIndexDocument> {
    return loadPluginIndexDocument(from, { fetch: this.fetch, timeoutMs: this.timeoutMs });
  }

  /** The plugins of a static index — `readIndex` without the format and the time. */
  loadIndex(from: string | PluginIndexInput): Promise<PluginIndexEntry[]> {
    return loadPluginIndex(from, { fetch: this.fetch, timeoutMs: this.timeoutMs });
  }

  /** The package.json key the metadata is read under: the product's, else the default. */
  private get effectiveMetadataField(): string {
    return this.metadataField ?? DEFAULT_METADATA_FIELD;
  }

  // ---- inside the turn -------------------------------------------------------------------------------

  private async installOne(
    source: PluginSource,
    listing: Listing,
    options: InstallOptions
  ): Promise<InstalledPlugin> {
    const root = this.openRoot();
    try {
      const context = this.context(root, this.ioOf(options), options.timeoutMs);
      const acquired = await this.acquire(source, context);
      return await this.finish(source, listing, context, acquired, options);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  /** Steps 2 to 5 for files that are in `context.stagingDir`. */
  private async finish(
    source: PluginSource,
    listing: Listing,
    context: AcquireContext,
    acquired: AcquireResult,
    options: InstallOptions
  ): Promise<InstalledPlugin> {
    this.progress('verify', `Checking ${describePluginSource(source)}`);
    let placed = source;
    if (!isPluginRoot(context.stagingDir)) {
      // The source did not say which plugin it meant: a directory that holds several?
      const candidates = findPluginCandidates(context.stagingDir);
      if (candidates.length === 0) throw new PluginInvalidError(noPluginMessage(source));
      if (candidates.length > 1) {
        throw new PluginInvalidError(severalPluginsMessage(source, candidates));
      }
      promote(context, candidates[0].subdir);
      placed = withSubdir(source, candidates[0].subdir);
    }

    const pkg = readPluginPackage(context.stagingDir, {
      metadataField: this.effectiveMetadataField,
    });
    const name = this.nameOf(placed, pkg, acquired, options);
    this.assertNotInstalled(name, options);
    this.assertListingSatisfied(name, pkg, acquired, listing);

    const verify = verifyPlugin(context.stagingDir, { metadataField: this.metadataField });
    if (this.requireMetadata && pkg?.metadata === undefined) {
      // No package.json is read as no metadata either; it says so in its own words.
      const noPackage = verify.warnings?.includes('No package.json found') === true;
      throw new PluginInvalidError(
        noPackage
          ? `"${name}" has no package.json, so it declares no ` +
              `"${this.effectiveMetadataField}" metadata, and this installer requires it`
          : `"${name}" has no "${this.effectiveMetadataField}" metadata in its ` +
              'package.json, and this installer requires it'
      );
    }
    this.progress('gate', `Reading what "${name}" can do`);
    await gateOnPluginAccess({
      dir: context.stagingDir,
      source: source.type,
      reviewed: (options.reviewed ?? listing.reviewed) === true,
      yes: options.yes ?? this.yes,
      io: context.io,
      metadataField: this.metadataField,
      infrastructureHosts: this.infrastructureHosts,
      declaredPermissions: listing.permissions,
      productName: this.productName,
    });

    // A local directory is the user's own, symlinks and all; anything that came
    // over a network is installed as plain files.
    if (source.type !== 'local') assertNoSymlinks(context.stagingDir);

    // Read the staging directory before it moves: afterwards it is the plugin's.
    const resolved: Record<string, string> = {
      ...acquired.resolved,
      ...(pkg?.version ? { version: pkg.version } : {}),
      // A directory has no commit or version of its own: its files are what it is.
      ...(source.type === 'local' ? { tree: treeDigest(context.stagingDir) } : {}),
      // Where the listing that named this plugin was read from.
      ...(listing.index ? { index: listing.index } : {}),
    };
    // So the plugin can import the framework and `zod` once it is in place.
    // Nothing is downloaded: the links point at what this process runs with.
    // What the plugin declares, when asked for: after the gate (a declined
    // plugin never reaches npm) and after the digest (a local plugin's tree
    // is its own files), before the move (a failure leaves nothing).
    let installedDependencies: InstalledDependency[] | undefined;
    if ((options.installDependencies ?? this.installDependencies) === true) {
      installedDependencies = await installPluginDependencies(
        context,
        {
          name,
          stagingDir: context.stagingDir,
          // An npm source that names a registry: that one is the plugin's.
          registry: placed.type === 'npm' ? (placed.registry ?? this.registry) : this.registry,
        },
        (message) => this.progress('dependencies', message)
      );
    }
    const runtime = linkPluginRuntime([this.pluginsDir]);
    const warnings = [
      ...(verify.warnings ?? []),
      ...(acquired.warnings ?? []),
      ...runtime.warnings,
    ];
    // The listing no longer maintains this plugin: said here, on paper, and
    // kept with the plugin.
    if (listing.deprecated) {
      const { message, replacedBy } = listing.deprecated;
      const note = `"${name}" is deprecated by its listing: ${message}${
        replacedBy ? ` (use "${replacedBy}")` : ''
      }.`;
      context.io.output.write(`${note}\n`);
      warnings.push(note);
    }
    // After the gate, so a plugin that is declined costs nothing more. What
    // the plugin declares and nothing put there is said here, on paper, and
    // kept with the plugin: it will fail to load when it imports one of them.
    // After the step above: what it installed is no longer uninstalled.
    const uninstalled = uninstalledDependencies(context.stagingDir, providedPackageNames());
    if (uninstalled.length) {
      const note = uninstalledDependenciesWarning(name, uninstalled);
      context.io.output.write(`${note}\n`);
      warnings.push(note);
    }
    const installedAt = new Date().toISOString();

    const target = join(this.pluginsDir, name);
    this.progress('place', `Installing "${name}" into ${target}`);
    moveIntoPlace(context.stagingDir, target);

    const plugin: InstalledPlugin = {
      name,
      packageName: pkg?.name,
      version: pkg?.version ?? acquired.version,
      path: target,
      source: placed,
      resolved,
      installedAt,
      warnings,
      // Left out when nothing was installed: the manifest stays as it was.
      ...(installedDependencies ? { installedDependencies } : {}),
    };
    upsertManifestEntry(this.pluginsDir, plugin);
    return plugin;
  }

  /** A shorthand, a source, or an index entry, as a normalised source plus what a listing says about it. */
  private async resolveSource(
    input: string | PluginSource
  ): Promise<{ source: PluginSource; listing: Listing }> {
    const parsed =
      typeof input === 'string'
        ? parsePluginSource(input, { customKinds: this.customKinds() })
        : input;
    const source = normalizePluginSource(parsed);
    if (source.type !== 'index') return { source, listing: { fromIndex: false } };

    const entries = await loadPluginIndex(source.index, {
      fetch: this.fetch,
      timeoutMs: this.timeoutMs,
    });
    const entry = findIndexEntry(entries, source.name);
    if (!entry) {
      const known = entries.length ? ` It lists: ${entries.map((e) => e.name).join(', ')}.` : '';
      throw new PluginNotFoundError(`"${source.name}" is not in the index.${known}`);
    }
    return {
      source: normalizePluginSource({ ...entry.source, name: entry.name }),
      listing: {
        fromIndex: true,
        reviewed: entry.reviewed === true,
        permissions: entry.permissions,
        version: entry.version,
        commit: entry.commit,
        deprecated: entry.deprecated,
        index: typeof source.index === 'string' ? source.index : undefined,
      },
    };
  }

  private acquire(source: PluginSource, context: AcquireContext): Promise<AcquireResult> {
    const acquirer = this.acquirerFor(source);
    this.progress('acquire', `Getting ${describePluginSource(source)}`);
    return acquirer(source, context).then((result) => result ?? {});
  }

  private acquirerFor(source: PluginSource): SourceAcquirer {
    const acquirer = this.sources.get(source.type);
    if (!acquirer) {
      throw new PluginSourceError(
        `No source kind "${source.type}" to install from. Known kinds: ${this.sources.kinds().join(', ')}.`
      );
    }
    return acquirer;
  }

  private expectedName(source: PluginSource): string | undefined {
    if (source.type === 'npm') {
      return explicitName(source) ?? scopelessOrNull(stripNpmVersion(source.spec));
    }
    return explicitName(source);
  }

  /**
   * What the listing said the plugin is, it has to be. Checked on the staging
   * directory, before the gate, so that a plugin that is not what the listing
   * says never lands.
   */
  private assertListingSatisfied(
    name: string,
    pkg: { version?: string } | undefined,
    acquired: AcquireResult,
    listing: Listing
  ): void {
    if (!pkg && listing.fromIndex) {
      throw new PluginInvalidError(
        `"${name}" has no package.json: the listing's path is the directory that holds one`
      );
    }
    const version = pkg?.version ?? acquired.version;
    if (listing.version !== undefined && version !== listing.version) {
      throw new PluginIntegrityError(
        `"${name}" is version ${version ?? 'unknown'}; the listing says ${listing.version}`
      );
    }
    const commit = acquired.resolved?.commit;
    if (listing.commit !== undefined && commit !== listing.commit) {
      throw new PluginIntegrityError(
        `"${name}" is at commit ${commit ?? 'unknown'}; the listing says ${listing.commit}`
      );
    }
  }

  /** The directory name: the option's `name`, else the source's `name`, else the package's name without its scope, else what the source is called. */
  private nameOf(
    source: PluginSource,
    pkg: { name?: string } | undefined,
    acquired: AcquireResult,
    options: Pick<InstallOptions, 'name'>
  ): string {
    const name =
      options.name ??
      explicitName(source) ??
      scopelessOrNull(pkg?.name) ??
      scopelessOrNull(acquired.name) ??
      fallbackName(source);
    if (name === undefined) throw new PluginSourceError(cannotNameMessage(source));
    return validatePluginName(name);
  }

  private assertNotInstalled(name: string | undefined, options: InstallOptions): void {
    if (name === undefined || options.force) return;
    const existing = readManifest<InstalledPlugin>(this.pluginsDir).plugins.find(
      (p) => p.name === name
    );
    if (existing) {
      throw new PluginAlreadyInstalledError(name, existing.path ?? join(this.pluginsDir, name));
    }
  }

  private entryOf(name: string): InstalledPlugin {
    const safe = scopelessOrNull(name) ?? name;
    const entry = readManifest<InstalledPlugin>(this.pluginsDir).plugins.find(
      (p) => p.name === safe
    );
    if (!entry) throw new PluginNotInstalledError(name, this.pluginsDir);
    return entry;
  }

  private openRoot(): string {
    removeStaleLeftovers(this.pluginsDir);
    mkdirSync(this.pluginsDir, { recursive: true });
    return makeStagingDir(join(this.pluginsDir, STAGING_NAME));
  }

  private context(root: string, io: InstallIo, timeoutMs = this.timeoutMs): AcquireContext {
    const stagingDir = join(root, 'plugin');
    const workDir = join(root, 'work');
    mkdirSync(stagingDir, { recursive: true });
    mkdirSync(workDir, { recursive: true });
    return {
      stagingDir,
      workDir,
      fetch: this.fetch ?? fetch,
      run: execFileText,
      timeoutMs,
      io,
      bins: this.bins,
    };
  }

  private ioOf(options: InstallOptions): InstallIo {
    return options.io ?? this.io;
  }

  /** The kinds a product registered: the known ones minus the built-ins. */
  private customKinds(): string[] {
    return this.sources.kinds().filter((kind) => !BUILTIN_KINDS.includes(kind));
  }

  private progress(phase: InstallPhase, message: string): void {
    this.onProgress?.({ phase, message });
  }

  /** Installs, updates and removals one after another, whichever is called first. */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }
}

function explicitName(source: PluginSource): string | undefined {
  const name = (source as { name?: unknown }).name;
  return typeof name === 'string' && name ? name : undefined;
}

function scopelessOrNull(name: string | undefined): string | undefined {
  if (!name) return undefined;
  try {
    return pluginNameFromPackageName(name);
  } catch {
    return undefined;
  }
}

/** What a source is called when neither it nor its package names the plugin. */
function fallbackName(source: PluginSource): string | undefined {
  switch (source.type) {
    case 'git': {
      if (source.subdir) return lastSegment(source.subdir);
      const path = scpPath(source.url) ?? new URL(source.url).pathname;
      return stripGitSuffix(lastSegment(path));
    }
    case 'npm':
      return scopelessOrNull(stripNpmVersion(source.spec));
    case 'local':
      return basename(source.subdir ?? source.dir);
    case 'url':
      return new URL(source.url).pathname
        .split('/')
        .filter(Boolean)
        .pop()
        ?.replace(/\.(?:tgz|tar\.gz|tar|js|cjs|mjs|ts)$/i, '');
    default:
      return undefined;
  }
}

function lastSegment(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? '';
}

function stripGitSuffix(name: string): string {
  return name.replace(/\.git$/i, '');
}

/** The path of an scp-style remote (`git@host:owner/repo.git`); undefined for any other form. */
function scpPath(url: string): string | undefined {
  const match = /^git@[^:]+:(.+)$/.exec(url);
  return match ? match[1] : undefined;
}

function withSubdir(source: PluginSource, subdir: string): PluginSource {
  const takesSubdir =
    source.type === 'git' ||
    source.type === 'npm' ||
    source.type === 'local' ||
    source.type === 'url';
  return takesSubdir ? { ...source, subdir } : source;
}

/** Replace the staging directory's contents by those of `stagingDir/subdir`. */
function promote(context: AcquireContext, subdir: string): void {
  const next = join(dirname(context.stagingDir), 'promoted');
  copyTree(join(context.stagingDir, subdir), next);
  rmSync(context.stagingDir, { recursive: true, force: true });
  renameSync(next, context.stagingDir);
}

/** Why a plugin could not be named. A product writes a kind of its own, so it is told where a name goes. */
function cannotNameMessage(source: PluginSource): string {
  const what = `Cannot tell what to call the plugin from ${describePluginSource(
    source
  )}: it has no package.json name.`;
  return BUILTIN_KINDS.includes(source.type)
    ? `${what} Pass name.`
    : `${what} Give the source a name, or have the "${source.type}" handler return one.`;
}

function noPluginMessage(source: PluginSource): string {
  return (
    `${describePluginSource(source)} has no index.ts or index.js at its root, and no plugin ` +
    'was found below it. A directory below the root counts only with a package.json of ' +
    'its own; one that the source names (subdir) needs the entry file only. The installer ' +
    'runs no build scripts: a plugin that has to be built must arrive built.'
  );
}

function severalPluginsMessage(source: PluginSource, candidates: PluginCandidate[]): string {
  const list = candidates.map((c) => `  - ${c.name}  (subdir: "${c.subdir}")`).join('\n');
  return (
    `${describePluginSource(source)} holds ${candidates.length} plugins and has none at its root:\n` +
    `${list}\n` +
    `Install one of them with its directory named (subdir: "${candidates[0].subdir}"), ` +
    'or all of them with installAll().'
  );
}

/** Whether the two records of "which exact plugin" disagree on anything. */
function sameResolved(previous: unknown, next: Record<string, string>): boolean {
  if (previous === null || typeof previous !== 'object') return false;
  const before = previous as Record<string, unknown>;
  const keys = new Set([...Object.keys(before), ...Object.keys(next)]);
  for (const key of keys) {
    const a = before[key];
    const b = next[key];
    if (a === b) continue;
    if ((a === undefined || a === '') && (b === undefined || b === '')) continue;
    return false;
  }
  return true;
}

function assertInside(parent: string, target: string): void {
  const base = parent.endsWith(sep) ? parent : parent + sep;
  if (!target.startsWith(base)) {
    throw new PluginSourceError(`Refusing to remove ${target}: it is not inside ${parent}`);
  }
}
