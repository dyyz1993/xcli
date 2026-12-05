import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';
import { fileURLToPath } from 'url';

const SRC_DIR = resolve(fileURLToPath(new URL('../../src', import.meta.url)));

function listTsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listTsFiles(full));
    } else if (entry.name.endsWith('.ts') && statSync(full).isFile()) {
      files.push(full);
    }
  }
  return files;
}

describe('no product defaults in src/', () => {
  it('no file under src/ contains the literal ".xcli"', () => {
    const offenders = listTsFiles(SRC_DIR).filter((file) =>
      readFileSync(file, 'utf-8').includes('.xcli')
    );
    expect(
      offenders,
      `These files hardcode the ".xcli" directory:\n${offenders.join('\n')}`
    ).toEqual([]);
  });
});
