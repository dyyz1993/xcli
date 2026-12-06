import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';
import { fileURLToPath } from 'url';

/**
 * The framework belongs to every CLI that needs plugins, not to one of them.
 * The name of a product built on it has no place in its source, tests, docs,
 * scripts, README or changelog — not in a comment, not as an example value.
 * Not in the working manual either: AGENTS.md is the first thing an agent
 * reads here.
 *
 * The needle is assembled at run time so that this file does not contain the
 * literal either.
 */
const NEEDLE = ['x', 'browser'].join('').toLowerCase();

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

/** Directories are walked recursively; every other path is a single file. A new top-level file or directory goes in here. */
const SCAN = [
  'AGENTS.md',
  'package.json',
  'pnpm-workspace.yaml',
  'vitest.config.ts',
  'vitest.live.config.ts',
  'src',
  '__tests__',
  'packages',
  'docs',
  'scripts',
  '.github',
  'README.md',
  'CHANGELOG.md',
  'MIGRATION-v0.15.md',
];

function listFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  const files: string[] = [];
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const full = join(path, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFiles(full));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files.sort();
}

describe('no product references', () => {
  it('names no product built on the framework anywhere in the repository', () => {
    const offenders = SCAN.flatMap((rel) => listFiles(resolve(ROOT, rel))).filter((file) =>
      readFileSync(file, 'utf-8').toLowerCase().includes(NEEDLE)
    );

    expect(
      offenders,
      `These files name a product built on the framework:\n${offenders
        .map((f) => f.slice(ROOT.length + 1))
        .join('\n')}`
    ).toEqual([]);
  });
});
