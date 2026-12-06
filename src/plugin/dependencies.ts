/**
 * What a plugin declares under `dependencies` in its package.json, and what
 * of that nothing installed.
 *
 * By default the installer downloads no dependencies (docs/plugin-installer.md):
 * it brings the plugin's own files, and links what this process runs with —
 * the framework and `zod` and the rest — into the plugins directory. A plugin
 * that declares a package and imports it fails to load when nobody put the
 * package there. Given `installDependencies: true`, it installs what is
 * declared instead (installer/dependency-install.ts). These helpers read what is declared, so the installer can
 * say so at install time and the loader when the import fails. Nothing here
 * writes, downloads or runs anything.
 *
 * Only `dependencies` is read: `devDependencies`, `peerDependencies` and
 * `optionalDependencies` are not packages a plugin counts on finding.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runtimePackages } from './plugin-runtime.js';
import type { PluginDependency } from './installer/types.js';

export type { PluginDependency } from './installer/types.js';

/** The dependencies a parsed package.json declares: an object of non-empty strings, sorted by name. */
export function dependenciesOf(pkg: unknown): PluginDependency[] {
  if (pkg === null || typeof pkg !== 'object' || Array.isArray(pkg)) return [];
  const declared = (pkg as Record<string, unknown>).dependencies;
  if (declared === null || typeof declared !== 'object' || Array.isArray(declared)) return [];
  const out: PluginDependency[] = [];
  for (const [name, spec] of Object.entries(declared as Record<string, unknown>)) {
    if (name && typeof spec === 'string' && spec) out.push({ name, spec });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The `dependencies` of `<dir>/package.json`, sorted by name; none without a readable object of a package.json. */
export function readPluginDependencies(dir: string): PluginDependency[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  } catch {
    return [];
  }
  return dependenciesOf(parsed);
}

/** The packages the host provides: the framework and the packages it runs with (`runtimePackages`). */
export function providedPackageNames(): string[] {
  return runtimePackages().map((pkg) => pkg.name);
}

/** Whether `<dir>/node_modules/<name>/package.json` is there (a scoped name under `node_modules/@scope/`). */
function bringsPackage(dir: string, name: string): boolean {
  return existsSync(join(dir, 'node_modules', ...name.split('/'), 'package.json'));
}

/**
 * The dependencies `dir` declares for which nothing installed the package:
 * no provided package has that name, and the plugin does not carry the
 * package itself under its own `node_modules`.
 */
export function uninstalledDependencies(
  dir: string,
  provided: Iterable<string>
): PluginDependency[] {
  const names = new Set(provided);
  return readPluginDependencies(dir).filter(
    (dep) => !names.has(dep.name) && !bringsPackage(dir, dep.name)
  );
}

/** The install-time warning for a plugin that declares what nothing installed. */
export function uninstalledDependenciesWarning(
  name: string,
  uninstalled: PluginDependency[]
): string {
  const list = uninstalled.map((dep) => `${dep.name} ${dep.spec}`).join(', ');
  return (
    `"${name}" declares ${uninstalled.length} dependenc${uninstalled.length === 1 ? 'y' : 'ies'} ` +
    `that nothing installed: ${list}. The installer installs a plugin's dependencies only ` +
    `when it is given installDependencies: true; a plugin that imports one of them fails to load.`
  );
}

/** Node's wording for a package that is not there: `Cannot find package 'x'` (ESM) or `Cannot find module 'x'` (CJS, jiti). */
const CANNOT_FIND = /^Cannot find (?:package|module) '([^']+)'/;

/**
 * The package a load error says cannot be found, when it says so: the first
 * line of the message only, so a path or a snippet further down never counts.
 */
export function missingPackageName(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const message = (error as { message?: unknown }).message;
  if (typeof message !== 'string') return undefined;
  return CANNOT_FIND.exec(message.split('\n')[0])?.[1];
}

/**
 * What to add to the error a plugin's load failed with, when it failed on a
 * package the plugin declares under `dependencies` and nothing installed.
 * Undefined for any other failure, and for a missing package the plugin does
 * not declare: the error then says all there is to say.
 */
export function missingDependencyHint(error: unknown, pluginDir: string): string | undefined {
  const missing = missingPackageName(error);
  if (missing === undefined) return undefined;
  const declared = readPluginDependencies(pluginDir).some((dep) => dep.name === missing);
  if (!declared) return undefined;
  return (
    ` ${missing} is declared in this plugin's dependencies, but nothing installed it. ` +
    `Install the plugin again with installDependencies: true, have the plugin bring the ` +
    `package itself, or let the product provide it.`
  );
}
