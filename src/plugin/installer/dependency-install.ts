/**
 * Installing what a plugin declares under `dependencies` — the installer's
 * `installDependencies` switch, off by default.
 *
 * On, a plugin's dependencies are installed into the plugin's own
 * `node_modules`, after the access gate and before the plugin lands:
 *
 *   - only `dependencies`, exactly as declared; never `devDependencies`,
 *     `peerDependencies` or `optionalDependencies`;
 *   - never a package the host provides (the framework and what it runs
 *     with): a plugin imports the running copy, not a second one;
 *   - nothing when the plugin already carries a `node_modules`: it brought
 *     what it has;
 *   - by npm, from a scratch manifest, with lifecycle scripts disabled and
 *     no links — an installed plugin is plain files;
 *   - at the versions the plugin locked, when it ships a `package-lock.json`
 *     or an `npm-shrinkwrap.json`: they are copied next to the scratch
 *     manifest, never modified, and the copy is discarded with the work
 *     directory. Without one, the declared ranges resolve at install time.
 *     None of npm's own lock files are kept inside the plugin — they describe
 *     a manifest in a directory that will not exist;
 *   - a failure fails the install, and nothing of the plugin is left.
 *
 * The code of those packages runs with the plugin when the plugin imports it.
 * The access report reads the plugin's own files, not those packages — which
 * is why the switch is opt-in.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { providedPackageNames, readPluginDependencies } from '../dependencies.js';
import { PluginDependenciesFailedError } from './errors.js';
import { ProcessError, redactUrl } from './exec.js';
import { assertNoSymlinks } from './fs-safe.js';
import { excerpt, npmCwd, npmEnvironment, validateNpmRegistry } from './npm.js';
import type { AcquireContext, InstalledDependency, PluginDependency } from './types.js';

export interface DependencyInstallPlan {
  args: string[];
  env: NodeJS.ProcessEnv;
  /** where npm is run: the user's directory, so their `.npmrc` applies */
  cwd: string;
  /** the scratch directory: its package.json is the manifest, `node_modules` lands there */
  dir: string;
  /** what the plugin declared and the host does not provide */
  wanted: PluginDependency[];
}

/** Lock files a plugin may ship, in the order npm prefers them. */
const LOCK_FILES = ['npm-shrinkwrap.json', 'package-lock.json'] as const;

/** What the step needs to know about the plugin whose dependencies are at stake. */
export interface DependencyInstallInput {
  /** the plugin's name, for the error and the disclosure */
  name: string;
  /** the plugin's files as acquired */
  stagingDir: string;
  /** a registry the installer was given */
  registry?: string;
}

/**
 * The npm call that installs `wanted`: a scratch manifest with exactly those
 * packages, installed into the scratch directory whatever the working
 * directory is (`--prefix`, measured on npm 10), lifecycle scripts disabled.
 * `undefined` when there is nothing to install.
 */
export function planDependencyInstall(
  context: AcquireContext,
  input: DependencyInstallInput
): DependencyInstallPlan | undefined {
  const wanted = readPluginDependencies(input.stagingDir).filter(
    (dep) => !providedPackageNames().includes(dep.name)
  );
  if (wanted.length === 0) return undefined;
  if (existsSync(join(input.stagingDir, 'node_modules'))) return undefined;

  const dir = join(context.workDir, 'dependencies');
  mkdirSync(dir, { recursive: true });
  const manifest: Record<string, string> = {};
  for (const dep of wanted) manifest[dep.name] = dep.spec;
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ private: true, dependencies: manifest }, null, 2),
    'utf8'
  );

  // What the plugin locked comes along, to be honoured by npm and never
  // modified; the copy is discarded with the work directory.
  for (const lock of LOCK_FILES) {
    const at = join(input.stagingDir, lock);
    if (existsSync(at)) copyFileSync(at, join(dir, lock));
  }

  // The real path: npm writes its own lock files with keys relative to the
  // prefix, and a prefix with a symbolic link in it (a `/tmp/…`-style path on
  // macOS, a linked plugins directory) makes them climb out of the tree —
  // keys like `../../../private/tmp/…` instead of `node_modules/<package>`
  // (measured on npm 10). The tree itself is right either way.
  const prefix = realpathSync(dir);

  const args = [
    'install',
    '--prefix',
    prefix,
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--no-bin-links',
  ];
  if (input.registry !== undefined) args.push('--registry', validateNpmRegistry(input.registry));
  return { args, env: npmEnvironment(), cwd: npmCwd(context.workDir), dir, wanted };
}

/** One line that says what is about to come in, and what it means. */
export function dependencyDisclosure(name: string, wanted: PluginDependency[]): string {
  const list = wanted.map((dep) => `${dep.name} ${dep.spec}`).join(', ');
  return (
    `Installing ${wanted.length} dependencies of "${name}": ${list} — their code runs with the ` +
    'plugin; the access report does not read them.'
  );
}

/**
 * Why npm could not install a plugin's dependencies, in words where its
 * stderr says so; otherwise an excerpt of the stderr, redacted.
 */
export function describeDependencyFailure(error: unknown, name: string): string {
  if (!(error instanceof ProcessError)) {
    return `Could not install the dependencies of "${name}": ${(error as Error).message}`;
  }
  const stderr = error.stderr ?? '';
  if (/\bE404\b/.test(stderr)) {
    return (
      `Could not install the dependencies of "${name}": a package was not found on the ` +
      `registry, or not at that version: ${excerpt(redactUrl(stderr))}`
    );
  }
  if (/\bE40[13]\b/.test(stderr)) {
    return (
      `Could not install the dependencies of "${name}": npm needs a login, or this account ` +
      'has no access to that registry. Check the npm login state and the registry address.'
    );
  }
  if (/\b(?:ENOTFOUND|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN)\b/.test(stderr)) {
    return (
      `Could not install the dependencies of "${name}": the registry could not be reached. ` +
      'Check the network and proxy settings.'
    );
  }
  if (error.timedOut) {
    return `npm install for the dependencies of "${name}" timed out after ${error.message.match(/timed out after (\d+)ms/)?.[1] ?? 'the configured'}ms`;
  }
  return `Could not install the dependencies of "${name}": ${excerpt(redactUrl(error.detail))}`;
}

/** What is at `node_modules/<name>` after npm said it was done: its version, or why not. */
function installedVersion(dir: string, name: string): string | undefined {
  try {
    const pkg = JSON.parse(
      readFileSync(join(dir, 'node_modules', ...name.split('/'), 'package.json'), 'utf8')
    ) as { version?: unknown };
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Install what `input.stagingDir` declares, into the plugin's own
 * `node_modules`. Returns what was installed, or `undefined` when there was
 * nothing to do (nothing declared, only what the host provides, or a
 * `node_modules` the plugin carries).
 */
export async function installPluginDependencies(
  context: AcquireContext,
  input: DependencyInstallInput,
  onProgress?: (message: string) => void
): Promise<InstalledDependency[] | undefined> {
  const plan = planDependencyInstall(context, input);
  if (!plan) return undefined;
  const { name } = input;
  try {
    context.io.output.write(`${dependencyDisclosure(name, plan.wanted)}\n`);
    onProgress?.(`Installing the dependencies of "${name}" (${plan.wanted.length} packages)`);
    await context.run(context.bins.npm, plan.args, {
      cwd: plan.cwd,
      timeoutMs: context.timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      env: plan.env,
    });
  } catch (error) {
    throw new PluginDependenciesFailedError(describeDependencyFailure(error, name), error);
  }

  const installed: InstalledDependency[] = [];
  for (const dep of plan.wanted) {
    const version = installedVersion(plan.dir, dep.name);
    if (version === undefined) {
      throw new PluginDependenciesFailedError(
        `Could not install the dependencies of "${name}": npm did not install "${dep.name}" ` +
          `(${dep.spec}), and said nothing about it. Nothing of the plugin was kept.`,
        new Error(`npm install left no node_modules/${dep.name}`)
      );
    }
    installed.push({ name: dep.name, spec: dep.spec, version });
  }
  // npm's own lock files describe the scratch manifest, in a directory that
  // goes away: none of them travels into the plugin. What was installed is
  // recorded as `installedDependencies`, with each direct dependency's
  // version.
  rmSync(join(plan.dir, 'node_modules', '.package-lock.json'), { force: true });
  // An installed plugin is plain files: a dependency npm linked (a `file:`
  // directory, a `link:` spec) is refused by name.
  try {
    assertNoSymlinks(join(plan.dir, 'node_modules'));
  } catch (error) {
    const refused = (error as Error).message;
    if (!refused.startsWith('Refusing to install: ')) throw error;
    throw new PluginDependenciesFailedError(
      `Could not install the dependencies of "${name}": npm installed a dependency as a link ` +
        `(${refused.slice('Refusing to install: '.length).replace(/ is a symbolic link$/, '')}) ` +
        '— a `file:` directory or a `link:` spec. An installed plugin is plain files: ' +
        'have the plugin bring the package itself, or name a published version.',
      new Error(refused)
    );
  }

  renameSync(join(plan.dir, 'node_modules'), join(input.stagingDir, 'node_modules'));
  return installed.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
