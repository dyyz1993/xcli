import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { unpackArchive } from './archive.js';
import { emptyDir, sha512Sri } from './download.js';
import {
  PluginAcquireError,
  PluginIntegrityError,
  PluginNotFoundError,
  PluginSourceError,
} from './errors.js';
import { ProcessError, redactUrl } from './exec.js';
import { copyTree } from './fs-safe.js';
import { describeIntegrity, verifyIntegrity } from './integrity.js';
import type { AcquireContext, AcquireResult, NpmSource } from './types.js';

const MAX_SPEC_LENGTH = 512;
const STDERR_EXCERPT = 400;

export interface NpmPackPlan {
  args: string[];
  env: NodeJS.ProcessEnv;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Refuse an npm spec that is empty, too long, carries control characters or
 * starts with `-` (which npm would read as an option). Returns it otherwise.
 */
export function validateNpmSpec(spec: string): string {
  if (typeof spec !== 'string' || spec.trim().length === 0) {
    throw new PluginSourceError('Invalid npm source: spec is empty');
  }
  if (spec.length > MAX_SPEC_LENGTH) {
    throw new PluginSourceError(
      `Invalid npm source: spec is longer than ${MAX_SPEC_LENGTH} characters`
    );
  }
  if (hasControlChars(spec)) {
    throw new PluginSourceError('Invalid npm source: spec contains control characters');
  }
  if (spec.startsWith('-')) {
    throw new PluginSourceError(
      `Invalid npm source: spec ${JSON.stringify(spec)} starts with "-", which npm would read as an option`
    );
  }
  return spec;
}

/**
 * Refuse a registry address that is empty, carries control characters or
 * starts with `-` (which npm would read as an option). Returns it otherwise.
 */
export function validateNpmRegistry(registry: string): string {
  if (registry.length === 0 || hasControlChars(registry) || registry.startsWith('-')) {
    throw new PluginSourceError(
      `Invalid npm source: unusable registry ${JSON.stringify(registry)}`
    );
  }
  return registry;
}

/**
 * The environment every npm call of the installer runs with: the user's own,
 * plus no colour, no update notifier, no audit and no funding notice, and
 * errors only.
 */
export function npmEnvironment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NO_COLOR: '1',
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    npm_config_loglevel: 'error',
  };
}

/**
 * The `npm pack` arguments and environment for `source`: no colour, no
 * update notifier, no audit, errors only, and nothing executed from the
 * package's lifecycle scripts.
 */
export function planNpmPack(source: NpmSource, workDir: string): NpmPackPlan {
  const spec = validateNpmSpec(source.spec);
  const args = ['pack', spec, '--json', '--ignore-scripts', '--pack-destination', workDir];
  if (source.registry !== undefined) {
    args.push('--registry', validateNpmRegistry(source.registry));
  }
  return { args, env: npmEnvironment() };
}

export function excerpt(stderr: string): string {
  const trimmed = stderr.trim();
  return trimmed.length > STDERR_EXCERPT ? `${trimmed.slice(0, STDERR_EXCERPT)}…` : trimmed;
}

/**
 * Turn a failed `npm pack` into the installer error it means, or `null` when
 * the stderr says nothing specific (the caller wraps that as a generic
 * acquire failure).
 */
export function classifyNpmFailure(error: ProcessError, spec: string): Error | null {
  const stderr = error.stderr ?? '';
  if (/\bE404\b/.test(stderr)) {
    return new PluginNotFoundError(
      `Package "${spec}" was not found: ${excerpt(redactUrl(stderr))}`
    );
  }
  if (/\bE40[13]\b/.test(stderr)) {
    return new PluginAcquireError(
      `npm refused "${spec}": this package needs a login or this account has no access to the registry. ` +
        'Check the npm login state and the registry address.',
      error
    );
  }
  if (/\b(?:ENOTFOUND|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN)\b/.test(stderr)) {
    return new PluginAcquireError(
      `Could not reach the registry for "${spec}": check the network and proxy settings.`,
      error
    );
  }
  if (error.timedOut) {
    return new PluginAcquireError(`npm pack ${spec} timed out after ${timeoutOf(error)}ms`, error);
  }
  if (error.exitCode === null && error.message.includes('is not installed or not on PATH')) {
    return error;
  }
  return null;
}

/** `timed out after Nms` in the message, when there is one. */
function timeoutOf(error: ProcessError): string {
  return /timed out after (\d+)ms/.exec(error.message)?.[1] ?? 'the configured';
}

/** The directory npm is run in: the user's, so their `.npmrc` applies as it would on the command line. */
export function npmCwd(workDir: string): string {
  try {
    const cwd = process.cwd();
    return existsSync(cwd) ? cwd : workDir;
  } catch {
    return workDir;
  }
}

interface NpmPackEntry {
  filename: unknown;
  name: unknown;
  version: unknown;
  integrity: unknown;
  shasum: unknown;
}

function parsePackOutput(stdout: string, stderr: string, spec: string): NpmPackEntry {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    parsed = undefined;
  }
  const first = Array.isArray(parsed) ? parsed[0] : undefined;
  if (!first || typeof first !== 'object') {
    throw new PluginAcquireError(
      `npm pack ${spec} did not report a tarball${stderr.trim() ? `: ${excerpt(stderr)}` : ''}`,
      new Error(`unusable npm output: ${stdout.slice(0, 200)}`)
    );
  }
  return first as NpmPackEntry;
}

function requireString(value: unknown, field: string, spec: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new PluginAcquireError(
      `npm pack ${spec} reported no ${field}`,
      new Error(`missing field ${field}`)
    );
  }
  return value;
}

/**
 * `npm` source: let npm's own CLI resolve the spec (scope, range, dist-tag,
 * private registry, `.npmrc` credentials) and download the tarball; check
 * the tarball, unpack it and copy the plugin over here.
 */
export async function acquireNpm(
  source: NpmSource,
  context: AcquireContext
): Promise<AcquireResult> {
  const plan = planNpmPack(source, context.workDir);
  // npm pack fails with ENOENT when the destination does not exist yet.
  mkdirSync(context.workDir, { recursive: true });

  let ran: { stdout: string; stderr: string };
  try {
    ran = await context.run(context.bins.npm, plan.args, {
      cwd: npmCwd(context.workDir),
      timeoutMs: context.timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      env: plan.env,
    });
  } catch (error) {
    if (error instanceof ProcessError) {
      throw (
        classifyNpmFailure(error, source.spec) ??
        new PluginAcquireError(
          `npm pack ${source.spec} failed: ${excerpt(redactUrl(error.detail))}`,
          error
        )
      );
    }
    throw new PluginAcquireError(
      `npm pack ${source.spec} failed: ${(error as Error).message}`,
      error
    );
  }

  try {
    const entry = parsePackOutput(ran.stdout, ran.stderr, source.spec);
    const filename = requireString(entry.filename, 'filename', source.spec);
    if (basename(filename) !== filename) {
      throw new PluginAcquireError(
        `npm pack ${source.spec} reported a tarball path, not a file name: ${JSON.stringify(filename)}`,
        new Error('filename is not a plain file name')
      );
    }
    const name = requireString(entry.name, 'name', source.spec);
    const version = requireString(entry.version, 'version', source.spec);

    const tarballPath = join(context.workDir, filename);
    if (!existsSync(tarballPath)) {
      throw new PluginAcquireError(
        `npm pack ${source.spec} did not write the tarball ${filename} into ${context.workDir}`,
        new Error('tarball missing')
      );
    }

    const data = readFileSync(tarballPath);
    const integrity = sha512Sri(data);
    if (typeof entry.integrity === 'string' && entry.integrity.length > 0) {
      if (!verifyIntegrity(data, entry.integrity)) {
        throw new PluginIntegrityError(
          `Integrity mismatch for ${name}@${version}: npm announced ${describeIntegrity(
            entry.integrity
          )}, the tarball has ${describeIntegrity(integrity)}`
        );
      }
    }

    const extractDir = join(context.workDir, 'extract');
    const root = unpackArchive(
      tarballPath,
      extractDir,
      '.tgz',
      source.subdir,
      `${name}@${version}`
    );
    copyTree(root, context.stagingDir);

    const resolved: Record<string, string> = { version, integrity };
    if (typeof entry.shasum === 'string' && entry.shasum.length > 0) {
      resolved.shasum = entry.shasum;
    }
    return { name, version, resolved };
  } catch (error) {
    // What got as far as the staging directory goes with the failure.
    await emptyDir(context.stagingDir);
    throw error;
  }
}
