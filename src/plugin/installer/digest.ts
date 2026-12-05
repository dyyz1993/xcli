import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';

/** Directories that say nothing about the plugin's own code. */
const SKIP = new Set(['node_modules', '.git']);

/**
 * One digest for everything in a directory: file names, their contents, and
 * where symbolic links point. Two directories digest the same exactly when
 * their files do — not when their timestamps do. `node_modules` and `.git`
 * are left out.
 *
 * This is what "which exact plugin" means for a source that has no commit or
 * version of its own, such as a local directory.
 */
export function treeDigest(dir: string): string {
  const hash = createHash('sha256');
  walk(dir, '');
  return hash.digest('hex');

  function walk(current: string, relative: string): void {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (SKIP.has(entry.name)) continue;
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      const full = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        hash.update(`L ${path} -> ${readlinkSync(full)}\n`);
      } else if (entry.isDirectory()) {
        hash.update(`D ${path}\n`);
        walk(full, path);
      } else if (entry.isFile()) {
        hash.update(`F ${path} ${createHash('sha256').update(readFileSync(full)).digest('hex')}\n`);
      }
    }
  }
}
