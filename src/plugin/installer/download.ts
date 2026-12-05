import { createHash } from 'node:crypto';
import { open, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { PluginAcquireError, PluginNotFoundError, PluginSourceError } from './errors.js';

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_BYTES = 200 * 1024 * 1024;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface DownloadOptions {
  /** `fetch` to use; the global one by default */
  fetch?: typeof fetch;
  /** for the whole request, headers and body; 120 seconds by default */
  timeoutMs?: number;
  /** largest body accepted; 200 MiB by default */
  maxBytes?: number;
}

export interface DownloadResult {
  bytes: number;
  /** sha512 of the file content, as SRI: `sha512-<base64>` */
  integrity: string;
}

/**
 * Parse `url` and refuse anything but `https:`, plus plain `http:` to
 * localhost. Throws `PluginSourceError` otherwise; never depends on the
 * caller having checked first.
 */
export function parseDownloadUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (error) {
    throw new PluginSourceError(`Invalid URL ${JSON.stringify(url)}: ${(error as Error).message}`);
  }
  if (parsed.protocol === 'https:') return parsed;
  if (parsed.protocol === 'http:' && LOCAL_HOSTS.has(parsed.hostname)) return parsed;
  throw new PluginSourceError(
    `Refusing to download over ${parsed.protocol}// to "${parsed.hostname}": ` +
      'only https:// is allowed, or http:// to localhost. ' +
      'A plugin fetched over plain http can be replaced in transit by anyone on the network.'
  );
}

/** sha512 of `data` as SRI. */
export function sha512Sri(data: Buffer): string {
  return `sha512-${createHash('sha512').update(data).digest('base64')}`;
}

/** Remove everything inside `dir`, keeping the directory itself. */
export async function emptyDir(dir: string): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return;
  }
  await Promise.all(entries.map((entry) => rm(join(dir, entry), { recursive: true, force: true })));
}

async function removeQuietly(path: string): Promise<void> {
  try {
    await rm(path, { force: true });
  } catch {
    /* nothing more to do; the caller's error is the one that matters */
  }
}

/**
 * Download `url` to `destPath`, hashing as the bytes arrive.
 *
 * `https:` only (plus `http:` to localhost). 404 is `PluginNotFoundError`,
 * every other non-2xx status, a body over `maxBytes` and a timeout are
 * `PluginAcquireError`. Whatever fails, `destPath` does not survive it.
 */
export async function downloadToFile(
  url: string,
  destPath: string,
  options: DownloadOptions = {}
): Promise<DownloadResult> {
  const target = parseDownloadUrl(url);
  const fetchFn = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    let response: Response;
    try {
      response = await fetchFn(target.href, { signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new PluginAcquireError(`Download of ${url} timed out after ${timeoutMs}ms`, error);
      }
      throw new PluginAcquireError(`Could not download ${url}: ${(error as Error).message}`, error);
    }

    // A redirect can leave the scheme that was checked; hold the final URL to the same rule.
    if (response.url) parseDownloadUrl(response.url);

    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 404) {
        throw new PluginNotFoundError(`Not found at ${url} (HTTP 404)`);
      }
      throw new PluginAcquireError(
        `Download of ${url} failed with HTTP ${response.status} ${response.statusText}`.trim(),
        new Error(`HTTP ${response.status}`)
      );
    }

    const hash = createHash('sha512');
    let bytes = 0;
    try {
      handle = await open(destPath, 'w');
      if (response.body) {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > maxBytes) {
            void reader.cancel().catch(() => {});
            throw new Error('too large');
          }
          hash.update(value);
          await handle.write(value);
        }
      }
    } catch (error) {
      await handle?.close().catch(() => {});
      handle = undefined;
      await removeQuietly(destPath);
      if (error instanceof Error && error.message === 'too large') {
        throw new PluginAcquireError(
          `Download of ${url} exceeds the size limit of ${maxBytes} bytes`,
          error
        );
      }
      if (controller.signal.aborted) {
        throw new PluginAcquireError(`Download of ${url} timed out after ${timeoutMs}ms`, error);
      }
      throw new PluginAcquireError(`Could not download ${url}: ${(error as Error).message}`, error);
    }
    await handle.close();
    handle = undefined;
    return { bytes, integrity: `sha512-${hash.digest('base64')}` };
  } finally {
    clearTimeout(timer);
    // Anything that got past the guards above (a failing close, say) must not leave a file behind.
    if (handle) {
      await handle.close().catch(() => {});
      await removeQuietly(destPath);
    }
  }
}
