import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unpackArchive, type ArchiveExtension } from './archive.js';
import { readPluginPackage } from './candidates.js';
import { downloadToFile, emptyDir } from './download.js';
import { redactUrl } from './exec.js';
import { PluginIntegrityError, PluginSourceError } from './errors.js';
import { copyTree } from './fs-safe.js';
import { ARCHIVE_EXTENSIONS, FILE_EXTENSIONS, codeloadArchiveFormat } from './source.js';
import { describeIntegrity, verifyIntegrity } from './integrity.js';
import type { AcquireContext, AcquireResult, UrlSource } from './types.js';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** The extension of a URL path that this source handles, or `''`. Longest match wins, so `.tar.gz` beats `.gz`. */
export function urlExtension(pathname: string): string {
  const lower = pathname.toLowerCase();
  return [...ARCHIVE_EXTENSIONS, ...FILE_EXTENSIONS].find((ext) => lower.endsWith(ext)) ?? '';
}

/**
 * `url` source: a tarball (npm style or not) or one plugin file, over
 * `https:` (or `http:` to localhost; elsewhere only with `insecure`).
 * Fills `stagingDir`; leaves it empty when anything goes wrong.
 */
export async function acquireUrl(
  source: UrlSource,
  context: AcquireContext
): Promise<AcquireResult> {
  let url: URL;
  try {
    url = new URL(source.url);
  } catch (error) {
    throw new PluginSourceError(
      `Invalid URL ${JSON.stringify(source.url)}: ${(error as Error).message}`
    );
  }
  const isLocal = url.protocol === 'http:' && LOCAL_HOSTS.includes(url.hostname);
  if (url.protocol !== 'https:' && !isLocal && source.insecure !== true) {
    throw new PluginSourceError(
      `Refusing plain http:// for ${source.url}: pass insecure to allow it. ` +
        'A plugin fetched over plain http can be replaced in transit by anyone on the network.'
    );
  }
  // said here too: a source passed as data does not go through the parser
  if (codeloadArchiveFormat(url.href) === 'zip') {
    throw new PluginSourceError(
      `Unsupported URL ${redactUrl(source.url)}: it is a .zip archive, and the installer reads no .zip: only ${ARCHIVE_EXTENSIONS.join(', ')}. Give the .tar.gz address of the same ref instead.`
    );
  }
  const extension = urlExtension(url.pathname) || codeloadArchiveFormat(url.href) || '';
  if (!extension) {
    throw new PluginSourceError(
      `Unsupported URL ${source.url}: the path has to end in one of ` +
        [...ARCHIVE_EXTENSIONS, ...FILE_EXTENSIONS].join(', ')
    );
  }

  try {
    return await acquireUnchecked(source, context, url, extension);
  } catch (error) {
    // What got as far as the staging directory goes with the failure.
    await emptyDir(context.stagingDir);
    throw error;
  }
}

async function acquireUnchecked(
  source: UrlSource,
  context: AcquireContext,
  url: URL,
  extension: string
): Promise<AcquireResult> {
  const downloadPath = join(context.workDir, `download${extension}`);
  const download = await downloadToFile(url.href, downloadPath, {
    fetch: context.fetch,
    timeoutMs: context.timeoutMs,
  });
  const shown = redactUrl(source.url);

  if (FILE_EXTENSIONS.includes(extension)) {
    mkdirSync(context.stagingDir, { recursive: true });
    copyFileSync(downloadPath, join(context.stagingDir, `index${extension}`));
    return { resolved: { url: source.url, integrity: download.integrity } };
  }

  if (source.integrity !== undefined) {
    if (!verifyIntegrity(readFileSync(downloadPath), source.integrity)) {
      throw new PluginIntegrityError(
        `Integrity mismatch for ${shown}: expected ${describeIntegrity(source.integrity)}, ` +
          `downloaded ${describeIntegrity(download.integrity)} (${download.bytes} bytes)`
      );
    }
  }

  const extractDir = join(context.workDir, 'extract');
  const root = unpackArchive(
    downloadPath,
    extractDir,
    extension as ArchiveExtension,
    source.subdir,
    shown
  );
  copyTree(root, context.stagingDir);

  const pkg = readPluginPackage(context.stagingDir);
  return {
    name: pkg?.name,
    version: pkg?.version,
    resolved: { url: source.url, integrity: download.integrity },
  };
}
