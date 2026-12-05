import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { verifyPlugin, type PluginVerifyResult } from '../../../src/plugin/installer/verify.js';

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'xcli-core-verify-test-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  vi.restoreAllMocks();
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
