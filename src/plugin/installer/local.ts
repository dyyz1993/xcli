import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readPluginPackage } from './candidates.js';
import { emptyDir } from './download.js';
import { PluginNotFoundError, PluginSourceError } from './errors.js';
import { copyTree } from './fs-safe.js';
import type { AcquireContext, AcquireResult, LocalSource } from './types.js';

/**
 * `local` source: copy a directory on this machine. `.git` is left out;
 * everything else goes over as it is, `node_modules` and symbolic links
 * included — it is the user's own directory.
 */
export async function acquireLocal(
  source: LocalSource,
  context: AcquireContext
): Promise<AcquireResult> {
  const root = source.subdir ? join(source.dir, source.subdir) : source.dir;
  if (!existsSync(root)) {
    throw new PluginNotFoundError(`Local directory does not exist: ${root}`);
  }
  if (!statSync(root).isDirectory()) {
    throw new PluginSourceError(`Local source is not a directory: ${root}`);
  }
  try {
    copyTree(root, context.stagingDir);
    const pkg = readPluginPackage(context.stagingDir);
    return { name: pkg?.name, version: pkg?.version };
  } catch (error) {
    // What got as far as the staging directory goes with the failure.
    await emptyDir(context.stagingDir);
    throw error;
  }
}
