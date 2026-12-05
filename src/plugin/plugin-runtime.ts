/**
 * What a plugin may import from the framework, wherever it is installed.
 *
 * A plugin is loaded from a directory of its own — a plugins directory the
 * product keeps, or anywhere else — and Node resolves its imports from there
 * upwards. Nothing of the framework is on that path: a plugin that does
 * `import { z } from 'zod'` or imports the framework by name would find none
 * of it.
 *
 * So two things are done, and neither downloads anything:
 *
 *   - the loader hands a TypeScript plugin the framework that is already
 *     running, in memory (`PluginLoader`);
 *   - a plugins directory gets `node_modules/<package>` links to the framework
 *     and to the packages it runs with, as this process resolved them — the
 *     ordinary way for a JavaScript plugin, and for `zod` in any plugin.
 *
 * The installer puts the links there when it installs. The loader only keeps
 * links that are already there pointing at the framework it runs — a product
 * upgrade moves the framework — and never adds one: loading writes nothing a
 * previous install did not. A real directory of the same name is never
 * touched: whoever put it there — npm, a product — meant it.
 */
import { lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The framework's own package: what a plugin imports to get the API at run time. */
export const FRAMEWORK_PACKAGE = '@dyyz1993/xcli-core';

/** A package plugins may import, and where this process has it. */
export interface RuntimePackage {
  name: string;
  dir: string;
}

/** What linking did. `warnings` are for the installer to pass on. */
export interface RuntimeLinks {
  /** the packages whose link was created or moved, in `dirs` order */
  linked: string[];
  /** the packages left alone: a real directory or a link that leads elsewhere */
  kept: string[];
  warnings: string[];
}

export interface LinkOptions {
  /**
   * Create links that are missing (the installer does). With `false`, only
   * links that exist are kept right — the loader's way, which adds nothing.
   */
  create?: boolean;
}

type Outcome = { linked?: string; kept?: string; warning?: string };

function readManifest(dir: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function packageName(dir: string): string | undefined {
  const name = readManifest(dir)?.name;
  return typeof name === 'string' ? name : undefined;
}

function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/** The directory of the package `name` that holds `start`: the nearest one upwards whose package.json says so. */
function packageDir(start: string, name: string): string | undefined {
  let current = realPath(start);
  if (!current) return undefined;
  for (;;) {
    if (packageName(current) === name) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/**
 * The framework and the packages it runs with, as this process has them: the
 * framework's own directory first, then each of its runtime dependencies that
 * resolves from there.
 */
export function runtimePackages(): RuntimePackage[] {
  const frameworkDir = packageDir(dirname(fileURLToPath(import.meta.url)), FRAMEWORK_PACKAGE);
  if (!frameworkDir) return [];

  const packages: RuntimePackage[] = [{ name: FRAMEWORK_PACKAGE, dir: frameworkDir }];
  const dependencies = readManifest(frameworkDir)?.dependencies;
  if (!dependencies || typeof dependencies !== 'object') return packages;

  const require = createRequire(join(frameworkDir, 'package.json'));
  for (const name of Object.keys(dependencies)) {
    if (name === FRAMEWORK_PACKAGE) continue;
    try {
      const dir = packageDir(dirname(require.resolve(name)), name);
      if (dir) packages.push({ name, dir });
    } catch {
      // not resolvable from the framework: there is nothing to link
    }
  }
  return packages;
}

function linkOne(pluginsDir: string, pkg: RuntimePackage, create: boolean): Outcome {
  const modules = join(pluginsDir, 'node_modules');
  const link = join(modules, ...pkg.name.split('/'));
  const target = realPath(pkg.dir);
  const nothing: Outcome = {
    warning: `Could not link ${pkg.name} into ${modules}: nothing to link to.`,
  };

  // `node_modules` may be something else entirely — a file, a link to one —
  // which is an error other than "no such entry".
  let existing: Stats | undefined;
  try {
    existing = lstatSync(link, { throwIfNoEntry: false });
  } catch (error) {
    return create ? { warning: couldNotLink(pkg.name, modules, error) } : {};
  }
  if (!existing) {
    if (!create) return {};
    return target ? createLink(link, pkg.name, target, modules) : nothing;
  }
  if (!existing.isSymbolicLink()) return { kept: pkg.name };

  // Follows the link: undefined once what it points at is gone.
  const current = realPath(link);
  if (current === target) return {};
  // A link to the same package elsewhere is ours from another install of the
  // framework; one that leads anywhere else is somebody's choice.
  if (current !== undefined && packageName(current) !== pkg.name) return { kept: pkg.name };

  // Ours and wrong: what it pointed at is gone, or the framework moved.
  try {
    unlinkSync(link);
  } catch (error) {
    return { warning: couldNotLink(pkg.name, modules, error) };
  }
  return target ? createLink(link, pkg.name, target, modules) : nothing;
}

function createLink(link: string, name: string, target: string, modules: string): Outcome {
  try {
    mkdirSync(dirname(link), { recursive: true });
    // A junction needs no privilege on Windows.
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    return { linked: name };
  } catch (error) {
    return { warning: couldNotLink(name, modules, error) };
  }
}

function couldNotLink(name: string, modules: string, error: unknown): string {
  const why = (error as NodeJS.ErrnoException).code ?? String(error);
  return (
    `Could not link ${name} into ${modules} (${why}): ` +
    `a plugin there that imports ${name} by name may not load.`
  );
}

/**
 * Make `dirs` places their plugins can import `packages` from: for each, a
 * link at `<dir>/node_modules/<name>` to the package's directory. Safe to run
 * on every install and every load: a link that is right is left alone.
 */
export function linkPackages(
  dirs: string[],
  packages: RuntimePackage[],
  options: LinkOptions = {}
): RuntimeLinks {
  const create = options.create !== false;
  const result: RuntimeLinks = { linked: [], kept: [], warnings: [] };
  for (const dir of new Set(dirs.map((each) => resolve(each)))) {
    for (const pkg of packages) {
      const outcome = linkOne(dir, pkg, create);
      if (outcome.linked) result.linked.push(outcome.linked);
      if (outcome.kept) result.kept.push(outcome.kept);
      if (outcome.warning) result.warnings.push(outcome.warning);
    }
  }
  return result;
}

/** `linkPackages` with what this process runs: the framework, and `zod` and the rest it depends on. */
export function linkPluginRuntime(dirs: string[], options?: LinkOptions): RuntimeLinks {
  return linkPackages(dirs, runtimePackages(), options);
}
