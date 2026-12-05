import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validatePluginName } from './fs-safe.js';

export const MANIFEST_FILENAME = '.installed-plugins.json';

export interface InstalledManifest<T extends { name: string }> {
  version: 1;
  plugins: T[];
}

interface StoredManifest {
  version?: unknown;
  plugins?: unknown;
}

export function manifestPath(pluginsDir: string): string {
  return join(pluginsDir, MANIFEST_FILENAME);
}

function emptyManifest<T extends { name: string }>(): InstalledManifest<T> {
  return { version: 1, plugins: [] };
}

/**
 * Read the installed-plugins manifest.
 *
 * A missing file yields an empty manifest. A file that cannot be parsed, or
 * whose `plugins` is not an array, is renamed to `.corrupt-<timestamp>` so
 * the bytes survive, and an empty manifest is returned. Entries whose `name`
 * is not a valid plugin name are dropped.
 */
export function readManifest<T extends { name: string }>(pluginsDir: string): InstalledManifest<T> {
  const filePath = manifestPath(pluginsDir);
  if (!existsSync(filePath)) return emptyManifest<T>();

  let stored: StoredManifest;
  try {
    stored = JSON.parse(readFileSync(filePath, 'utf8')) as StoredManifest;
  } catch {
    return quarantineCorrupt(filePath);
  }

  if (stored === null || typeof stored !== 'object' || !Array.isArray(stored.plugins)) {
    return quarantineCorrupt(filePath);
  }

  return {
    version: 1,
    plugins: stored.plugins.filter((entry) => isEntry(entry)) as T[],
  };
}

function isEntry(entry: unknown): boolean {
  return (
    entry !== null && typeof entry === 'object' && isValidName((entry as { name?: unknown }).name)
  );
}

function isValidName(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  try {
    validatePluginName(name);
    return true;
  } catch {
    return false;
  }
}

function quarantineCorrupt<T extends { name: string }>(filePath: string): InstalledManifest<T> {
  const timestamp = new Date().toISOString().replace(/:/g, '-');
  renameSync(filePath, `${filePath}.corrupt-${timestamp}`);
  return emptyManifest<T>();
}

/**
 * Write the manifest atomically: to a `.tmp-<hex>` file in the same directory,
 * then renamed over the real file.
 */
export function writeManifest<T extends { name: string }>(
  pluginsDir: string,
  manifest: InstalledManifest<T>
): void {
  mkdirSync(pluginsDir, { recursive: true });
  const filePath = manifestPath(pluginsDir);
  const tmpPath = `${filePath}.tmp-${randomBytes(3).toString('hex')}`;
  writeFileSync(tmpPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  renameSync(tmpPath, filePath);
}

/** Add or replace the entry with the same `name`; writes and returns the manifest. */
export function upsertManifestEntry<T extends { name: string }>(
  pluginsDir: string,
  entry: T
): InstalledManifest<T> {
  const manifest = readManifest<T>(pluginsDir);
  const index = manifest.plugins.findIndex((p) => p.name === entry.name);
  if (index === -1) {
    manifest.plugins.push(entry);
  } else {
    manifest.plugins[index] = entry;
  }
  writeManifest(pluginsDir, manifest);
  return manifest;
}

/** Remove the entry called `name`; returns whether anything was removed. */
export function removeManifestEntry(pluginsDir: string, name: string): boolean {
  const manifest = readManifest<{ name: string }>(pluginsDir);
  const remaining = manifest.plugins.filter((p) => p.name !== name);
  if (remaining.length === manifest.plugins.length) return false;
  writeManifest(pluginsDir, { version: 1, plugins: remaining });
  return true;
}
