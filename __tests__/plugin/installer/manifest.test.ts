import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  MANIFEST_FILENAME,
  manifestPath,
  readManifest,
  removeManifestEntry,
  upsertManifestEntry,
  writeManifest,
  type InstalledManifest,
} from '../../../src/plugin/installer/manifest.js';

interface Entry {
  name: string;
  source: string;
  ref?: string;
}

let tempDir: string;
let pluginsDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'xcli-manifest-test-'));
  pluginsDir = join(tempDir, 'plugins');
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function files(): string[] {
  return existsSync(pluginsDir) ? readdirSync(pluginsDir).sort() : [];
}

describe('manifestPath', () => {
  it('is the manifest file inside the plugins directory', () => {
    expect(manifestPath(pluginsDir)).toBe(join(pluginsDir, '.installed-plugins.json'));
    expect(MANIFEST_FILENAME).toBe('.installed-plugins.json');
  });
});

describe('readManifest', () => {
  it('returns an empty manifest when the file is absent', () => {
    expect(readManifest<Entry>(pluginsDir)).toEqual({ version: 1, plugins: [] });
    expect(existsSync(pluginsDir)).toBe(false);
  });

  it('round-trips a written manifest', () => {
    const manifest: InstalledManifest<Entry> = {
      version: 1,
      plugins: [
        { name: 'baidu', source: 'github:o/r', ref: 'abc' },
        { name: 'my-plugin', source: 'npm:pkg' },
      ],
    };
    writeManifest(pluginsDir, manifest);

    expect(readManifest<Entry>(pluginsDir)).toEqual(manifest);
  });

  it('writes two-space JSON with a trailing newline and leaves no .tmp- file', () => {
    writeManifest(pluginsDir, { version: 1, plugins: [{ name: 'a', source: 's' }] });

    const text = readFileSync(manifestPath(pluginsDir), 'utf8');
    expect(text).toBe(
      '{\n  "version": 1,\n  "plugins": [\n    {\n      "name": "a",\n      "source": "s"\n    }\n  ]\n}\n'
    );
    expect(files()).toEqual([MANIFEST_FILENAME]);
    expect(files().some((f) => f.includes('.tmp-'))).toBe(false);
  });

  it('backs up a corrupt file with its content intact and returns an empty manifest', () => {
    mkdirSync(pluginsDir, { recursive: true });
    const original = '{ this is not json';
    writeFileSync(manifestPath(pluginsDir), original, 'utf8');

    expect(readManifest<Entry>(pluginsDir)).toEqual({ version: 1, plugins: [] });

    const backup = files().find((f) => f.startsWith(`${MANIFEST_FILENAME}.corrupt-`));
    expect(backup).toBeDefined();
    expect(backup).toMatch(/\.corrupt-\d{4}-\d{2}-\d{2}T[\d.-]+Z$/);
    expect(backup).not.toContain(':');
    expect(readFileSync(join(pluginsDir, backup as string), 'utf8')).toBe(original);
    expect(existsSync(manifestPath(pluginsDir))).toBe(false);
  });

  it('backs up a valid JSON file whose plugins is not an array', () => {
    mkdirSync(pluginsDir, { recursive: true });
    writeFileSync(manifestPath(pluginsDir), '{"version":1,"plugins":{"a":1}}', 'utf8');

    expect(readManifest<Entry>(pluginsDir)).toEqual({ version: 1, plugins: [] });
    expect(files().some((f) => f.startsWith(`${MANIFEST_FILENAME}.corrupt-`))).toBe(true);
  });

  it('does not delete a corrupt file', () => {
    mkdirSync(pluginsDir, { recursive: true });
    writeFileSync(manifestPath(pluginsDir), 'garbage', 'utf8');

    readManifest<Entry>(pluginsDir);

    expect(files().length).toBe(1);
  });

  it('drops entries with invalid names on read', () => {
    mkdirSync(pluginsDir, { recursive: true });
    writeFileSync(
      manifestPath(pluginsDir),
      JSON.stringify({
        version: 1,
        plugins: [
          { name: 'good', source: 'a' },
          { name: '../evil', source: 'b' },
          { name: '.hidden', source: 'c' },
          { name: '@scope/pkg', source: 'd' },
          { name: 42, source: 'e' },
          'not-an-object',
          null,
        ],
      })
    );

    expect(readManifest<Entry>(pluginsDir)).toEqual({
      version: 1,
      plugins: [{ name: 'good', source: 'a' }],
    });
  });
});

describe('upsertManifestEntry', () => {
  it('appends when the name is new and returns the written manifest', () => {
    const first = upsertManifestEntry<Entry>(pluginsDir, { name: 'a', source: 'one' });

    expect(first).toEqual({ version: 1, plugins: [{ name: 'a', source: 'one' }] });
    expect(readManifest<Entry>(pluginsDir)).toEqual(first);
  });

  it('replaces the entry with the same name in place', () => {
    upsertManifestEntry<Entry>(pluginsDir, { name: 'a', source: 'one' });
    upsertManifestEntry<Entry>(pluginsDir, { name: 'b', source: 'two' });

    const result = upsertManifestEntry<Entry>(pluginsDir, {
      name: 'a',
      source: 'changed',
      ref: 'r1',
    });

    expect(result).toEqual({
      version: 1,
      plugins: [
        { name: 'a', source: 'changed', ref: 'r1' },
        { name: 'b', source: 'two' },
      ],
    });
    expect(readManifest<Entry>(pluginsDir)).toEqual(result);
    expect(files().some((f) => f.includes('.tmp-'))).toBe(false);
  });
});

describe('removeManifestEntry', () => {
  it('returns true when the entry exists, then false on a second call', () => {
    upsertManifestEntry<Entry>(pluginsDir, { name: 'a', source: 'one' });
    upsertManifestEntry<Entry>(pluginsDir, { name: 'b', source: 'two' });

    expect(removeManifestEntry(pluginsDir, 'a')).toBe(true);
    expect(readManifest<Entry>(pluginsDir)).toEqual({
      version: 1,
      plugins: [{ name: 'b', source: 'two' }],
    });
    expect(removeManifestEntry(pluginsDir, 'a')).toBe(false);
  });

  it('returns false without writing when nothing changed', () => {
    upsertManifestEntry<Entry>(pluginsDir, { name: 'a', source: 'one' });
    const before = readFileSync(manifestPath(pluginsDir), 'utf8');

    expect(removeManifestEntry(pluginsDir, 'missing')).toBe(false);

    expect(readFileSync(manifestPath(pluginsDir), 'utf8')).toBe(before);
    expect(files()).toEqual([MANIFEST_FILENAME]);
  });
});
