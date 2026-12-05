import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  downloadToFile,
  extractTarGz,
  flattenPackageRoot,
  verifyPlugin,
  safeCleanup,
  type PluginVerifyResult,
} from '../../src/plugin/installers/utils.js';

// `tar` invocation must actually run for the happy-path test; we use a
// module-level mock only in the dedicated command-shape assertion.

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'xcli-core-utils-test-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('downloadToFile', () => {
  it('downloads remote URL body to destination file', async () => {
    const content = 'export default function() { return {}; }';
    const webStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(content));
        controller.close();
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        body: webStream,
      })
    );

    const dest = join(tempDir, 'plugin.js');
    await downloadToFile('https://example.com/plugin.js', dest);

    expect(existsSync(dest)).toBe(true);
    expect(readFileSync(dest, 'utf-8')).toBe(content);
  });

  it('copies file:// URL to destination', async () => {
    const src = join(tempDir, 'src.js');
    writeFileSync(src, '// local file', 'utf-8');
    const dest = join(tempDir, 'copied.js');

    await downloadToFile(`file://${src}`, dest);

    expect(readFileSync(dest, 'utf-8')).toBe('// local file');
  });

  it('throws on non-2xx HTTP response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
      })
    );

    await expect(
      downloadToFile('https://example.com/missing', join(tempDir, 'out'))
    ).rejects.toThrow('Download failed: HTTP 404');
  });

  it('throws when response body is empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        body: null,
      })
    );

    await expect(downloadToFile('https://example.com/empty', join(tempDir, 'out'))).rejects.toThrow(
      'No response body'
    );
  });
});

describe('extractTarGz', () => {
  it('extracts tar.gz into target directory (runs tar -xzf without a shell)', async () => {
    const execFileAsync = promisify(execFile);
    const srcDir = join(tempDir, 'build');
    mkdirSync(join(srcDir, 'pkg', 'lib'), { recursive: true });
    writeFileSync(join(srcDir, 'pkg', 'index.js'), '// entry', 'utf-8');
    writeFileSync(join(srcDir, 'pkg', 'lib', 'x.js'), '// lib', 'utf-8');

    // Both the archive path and the target contain a space and a double quote:
    // a shell-string implementation would split or truncate them.
    const archiveDir = join(tempDir, 'arc ve "dir');
    mkdirSync(archiveDir, { recursive: true });
    const gzPath = join(archiveDir, 'pk g".tgz');
    await execFileAsync('tar', ['-czf', gzPath, '-C', srcDir, 'pkg']);

    const targetDir = join(tempDir, 'ext ract "ed');
    extractTarGz(gzPath, targetDir);

    expect(existsSync(join(targetDir, 'pkg', 'index.js'))).toBe(true);
    expect(readFileSync(join(targetDir, 'pkg', 'index.js'), 'utf-8')).toBe('// entry');
    expect(existsSync(join(targetDir, 'pkg', 'lib', 'x.js'))).toBe(true);
    expect(readFileSync(join(targetDir, 'pkg', 'lib', 'x.js'), 'utf-8')).toBe('// lib');
  });
});

describe('flattenPackageRoot', () => {
  it('flattens single package/ wrapper directory', () => {
    const pkgRoot = join(tempDir, 'package');
    mkdirSync(join(pkgRoot, 'src'), { recursive: true });
    writeFileSync(join(pkgRoot, 'index.js'), '// entry', 'utf-8');
    writeFileSync(join(pkgRoot, 'package.json'), '{}', 'utf-8');
    writeFileSync(join(pkgRoot, 'src', 'a.js'), '// a', 'utf-8');

    flattenPackageRoot(tempDir);

    expect(existsSync(join(tempDir, 'index.js'))).toBe(true);
    expect(existsSync(join(tempDir, 'package.json'))).toBe(true);
    expect(existsSync(join(tempDir, 'src', 'a.js'))).toBe(true);
    expect(existsSync(pkgRoot)).toBe(false);
  });

  it('is a no-op when there are multiple top-level entries', () => {
    writeFileSync(join(tempDir, 'a.txt'), 'a', 'utf-8');
    writeFileSync(join(tempDir, 'b.txt'), 'b', 'utf-8');

    flattenPackageRoot(tempDir);

    expect(existsSync(join(tempDir, 'a.txt'))).toBe(true);
    expect(existsSync(join(tempDir, 'b.txt'))).toBe(true);
  });
});

describe('verifyPlugin', () => {
  it('accepts directory with index.ts', () => {
    const dir = join(tempDir, 'good');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.ts'), '// entry', 'utf-8');

    const result: PluginVerifyResult = verifyPlugin(dir);

    expect(result.valid).toBe(true);
    expect(result.error).toBeUndefined();
  });

  it('accepts directory with index.js', () => {
    const dir = join(tempDir, 'good-js');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.js'), '// entry', 'utf-8');

    const result = verifyPlugin(dir);

    expect(result.valid).toBe(true);
  });

  it('rejects directory without entry file', () => {
    const dir = join(tempDir, 'empty');
    mkdirSync(dir, { recursive: true });

    const result = verifyPlugin(dir);

    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/No index\.ts or index\.js/);
  });

  it('warns when package.json is missing', () => {
    const dir = join(tempDir, 'no-pkg');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.ts'), '// entry', 'utf-8');

    const result = verifyPlugin(dir);

    expect(result.valid).toBe(true);
    expect(result.warnings).toContain('No package.json found');
  });

  it('warns when package.json lacks xcli metadata', () => {
    const dir = join(tempDir, 'no-meta');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.ts'), '// entry', 'utf-8');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0' }));

    const result = verifyPlugin(dir);

    expect(result.valid).toBe(true);
    expect(result.warnings?.some((w) => w.includes('xcli'))).toBe(true);
  });

  it('warns on malformed package.json', () => {
    const dir = join(tempDir, 'bad-json');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.ts'), '// entry', 'utf-8');
    writeFileSync(join(dir, 'package.json'), '{not valid', 'utf-8');

    const result = verifyPlugin(dir);

    expect(result.valid).toBe(true);
    expect(result.warnings).toContain('Invalid package.json');
  });

  describe('metadataField option', () => {
    it('defaults to checking the xcli field', () => {
      const dir = join(tempDir, 'default-xcli');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'index.ts'), '// entry', 'utf-8');
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'p' }));

      const result = verifyPlugin(dir);

      expect(result.warnings).toContain('No xcli metadata in package.json');
    });

    it('passes silently when xcli metadata is present (default)', () => {
      const dir = join(tempDir, 'has-xcli');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'index.ts'), '// entry', 'utf-8');
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'p', xcli: { name: 'p', commands: [] } })
      );

      const result = verifyPlugin(dir);

      expect(result.warnings ?? []).not.toContain('No xcli metadata in package.json');
    });

    it('checks the custom metadataField when provided', () => {
      const dir = join(tempDir, 'acme-style');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'index.ts'), '// entry', 'utf-8');
      // package.json with only `acme` field (no `xcli`)
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({
          name: '@acme/example',
          version: '1.0.0',
          acme: {
            author: 'someone',
            commands: ['scrape'],
            site: 'https://example.com',
          },
        })
      );

      // Default call warns about missing xcli
      const defaultResult = verifyPlugin(dir);
      expect(defaultResult.warnings).toContain('No xcli metadata in package.json');

      // Custom call passes silently because acme is present
      const customResult = verifyPlugin(dir, { metadataField: 'acme' });
      expect(customResult.warnings ?? []).not.toContain('No acme metadata in package.json');
    });

    it('warns with the custom field name when missing', () => {
      const dir = join(tempDir, 'missing-custom');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'index.ts'), '// entry', 'utf-8');
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'p', xcli: { name: 'p' } }));

      const result = verifyPlugin(dir, { metadataField: 'acme' });

      expect(result.warnings).toContain('No acme metadata in package.json');
    });
  });
});

describe('safeCleanup', () => {
  it('removes existing directory', () => {
    const dir = join(tempDir, 'to-remove');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'a.txt'), 'a', 'utf-8');

    safeCleanup(dir);

    expect(existsSync(dir)).toBe(false);
  });

  it('does not throw when directory does not exist', () => {
    expect(() => safeCleanup(join(tempDir, 'never-existed'))).not.toThrow();
  });
});
