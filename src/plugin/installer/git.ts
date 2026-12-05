import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readPluginPackage } from './candidates.js';
import { ProcessError, redactUrl } from './exec.js';
import { PluginAcquireError, PluginNotFoundError } from './errors.js';
import { copyTree } from './fs-safe.js';
import type { AcquireContext, AcquireResult, GitSource } from './types.js';

/**
 * The `git` source kind: fetch a repository, or one directory inside it, into
 * the staging directory and report the exact commit that came over.
 *
 * Internal module, not exported from the package root. The caller must
 * validate the url first (`normalizePluginSource` → `validateGitUrl`);
 * nothing here checks it, which is also what lets the tests fetch from local
 * repository paths.
 *
 * The sequence is: a fresh empty repository, a sparse checkout narrowed to
 * the subdirectory, one shallow fetch of the wanted ref, and a detached
 * checkout of what arrived. It works for a branch, a tag and a full commit id
 * alike, and checks out the subdirectory only. Every call goes through
 * `context.run` with an argument array, never a shell string.
 *
 * When a step fails, the staging directory is the installer's to discard.
 */

/** Environment for every git call: a credential prompt nobody answers would hang until the timeout. */
export function gitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' };
}

/** What `planGitSteps` plans for. */
export interface GitPlanInput {
  repoDir: string;
  url: string;
  ref?: string;
  subdir?: string;
}

/**
 * The git calls that bring `url`[@`ref`] into `repoDir`, in order, as
 * argument arrays without the program name. `rev-parse HEAD` is not among
 * them: it is the call whose output is read.
 */
export function planGitSteps(input: GitPlanInput): string[][] {
  const { repoDir, url, ref, subdir } = input;
  const steps: string[][] = [['init', '--quiet', repoDir]];
  if (subdir) {
    steps.push(['-C', repoDir, 'sparse-checkout', 'init', '--cone']);
    steps.push(['-C', repoDir, 'sparse-checkout', 'set', subdir]);
  }
  const fetch = ['-C', repoDir, 'fetch', '--quiet', '--depth', '1', '--no-tags', '--', url];
  if (ref) fetch.push(ref);
  steps.push(fetch);
  steps.push(['-C', repoDir, 'checkout', '--detach', '--quiet', 'FETCH_HEAD']);
  return steps;
}

/** The sub-command an argument array runs (`fetch` for `['-C', dir, 'fetch', …]`), for messages. */
export function gitCommand(args: readonly string[]): string {
  let index = 0;
  while (index < args.length && args[index].startsWith('-')) {
    // `-C <dir>` takes a value; a long option may be written `--option=value`.
    index += args[index] === '-C' ? 2 : 1;
  }
  return args[index] ?? '';
}

/**
 * Translate a failed git call into the installer error it means, or `null`
 * when it says nothing specific (the caller wraps those as `PluginAcquireError`).
 *
 * - an unknown ref, or a remote that is not a repository → `PluginNotFoundError`
 * - a timeout → `PluginAcquireError`
 * - git itself missing → the original error, which already says so
 */
export function classifyGitFailure(
  error: ProcessError,
  context: { url: string; ref?: string }
): Error | null {
  if (error.exitCode === null && error.detail.includes('is not installed or not on PATH')) {
    return error;
  }
  if (error.timedOut) {
    const command = gitCommand(error.args);
    const detail = redactUrl(error.detail);
    return new PluginAcquireError(
      detail ? `git ${command} timed out: ${detail}` : `git ${command} timed out`,
      error
    );
  }
  const stderr = error.stderr ?? '';
  if (stderr.includes("couldn't find remote ref")) {
    return new PluginNotFoundError(
      `Branch, tag or commit "${context.ref}" does not exist in ${redactUrl(context.url)}`
    );
  }
  if (
    stderr.includes('does not appear to be a git repository') ||
    stderr.includes('Repository not found') ||
    stderr.includes('repository not found') ||
    stderr.includes('not found')
  ) {
    return new PluginNotFoundError(
      `No repository at ${redactUrl(context.url)}: ${redactUrl(stderr.trim())}`
    );
  }
  return null;
}

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;

/**
 * Fetch `source` into `context.workDir/repo` and copy the plugin's directory
 * into `context.stagingDir`, without `.git`.
 */
export async function acquireGit(
  source: GitSource,
  context: AcquireContext
): Promise<AcquireResult> {
  const repoDir = join(context.workDir, 'repo');
  const where = { url: source.url, ref: source.ref };
  mkdirSync(context.workDir, { recursive: true });

  for (const args of planGitSteps({ repoDir, ...where, subdir: source.subdir })) {
    // `init` creates `repoDir`, so it cannot run inside it yet.
    await runGit(context, args, args[0] === 'init' ? context.workDir : repoDir, where);
  }

  const { stdout } = await runGit(context, ['-C', repoDir, 'rev-parse', 'HEAD'], repoDir, where);
  const commit = stdout.trim();
  if (!COMMIT_PATTERN.test(commit)) {
    throw new PluginAcquireError(
      `git rev-parse HEAD returned ${JSON.stringify(commit)}, not a commit id`,
      undefined
    );
  }

  const pluginRoot = source.subdir ? join(repoDir, source.subdir) : repoDir;
  if (!isDirectory(pluginRoot)) {
    throw new PluginNotFoundError(
      `"${source.subdir}" does not exist in ${redactUrl(source.url)}${source.ref ? `@${source.ref}` : ''}`
    );
  }
  copyTree(pluginRoot, context.stagingDir);

  const resolved: Record<string, string> = { commit };
  if (source.ref) resolved.ref = source.ref;
  const pkg = readPluginPackage(pluginRoot);
  return { resolved, name: pkg?.name, version: pkg?.version };
}

/** Run one git call in `cwd`; a failure is translated or wrapped and rethrown. */
async function runGit(
  context: AcquireContext,
  args: string[],
  cwd: string,
  where: { url: string; ref?: string }
): Promise<{ stdout: string; stderr: string }> {
  try {
    return await context.run(context.bins.git, args, {
      cwd,
      timeoutMs: context.timeoutMs,
      env: gitEnv(),
    });
  } catch (error) {
    if (!(error instanceof ProcessError)) throw error;
    const mapped = classifyGitFailure(error, where);
    throw (
      mapped ??
      new PluginAcquireError(`git ${gitCommand(args)} failed: ${redactUrl(error.detail)}`, error)
    );
  }
}

function isDirectory(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}
