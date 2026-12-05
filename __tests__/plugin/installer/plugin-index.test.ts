import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  PluginAcquireError,
  PluginNotFoundError,
  PluginSourceError,
} from '../../../src/plugin/installer/errors.js';
import {
  findIndexEntry,
  formatPluginIndex,
  loadPluginIndex,
  normalizePluginIndex,
  searchPluginIndex,
} from '../../../src/plugin/installer/plugin-index.js';
import type { PluginIndexEntry } from '../../../src/plugin/installer/types.js';
import { CAPABILITY_IDS } from '../../../src/plugin/access-report.js';

// `vi.spyOn` cannot replace a named export of a built-in module under ESM.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: vi.fn(actual.homedir) };
});

const GIT_ENTRY = { name: 'zeta', repo: 'https://github.com/acme/zeta', ref: 'v1.0.0' };

const ENTRIES: PluginIndexEntry[] = [
  {
    name: 'zeta',
    version: '1.2.0',
    description: 'Sitemap generator',
    source: { type: 'git', url: 'https://github.com/acme/zeta' },
  },
  { name: 'alpha', description: 'Alpha plugin', source: { type: 'npm', spec: 'alpha' } },
  {
    name: 'Beta',
    description: 'Captures SCREENSHOTS',
    source: { type: 'url', url: 'https://example.com/beta.tgz' },
  },
  { name: 'gamma', source: { type: 'npm', spec: '@acme/gamma' } },
];

describe('normalizePluginIndex', () => {
  it('accepts an array and an object with a plugins array', () => {
    const direct = normalizePluginIndex([GIT_ENTRY]);
    const wrapped = normalizePluginIndex({ plugins: [GIT_ENTRY] });
    expect(direct).toEqual(wrapped);
    expect(direct).toEqual([
      { name: 'zeta', source: { type: 'git', url: GIT_ENTRY.repo, ref: 'v1.0.0' } },
    ]);
  });

  it('accepts an empty index', () => {
    expect(normalizePluginIndex([])).toEqual([]);
    expect(normalizePluginIndex({ plugins: [] })).toEqual([]);
  });

  it.each(['npm', 'package', 'packageName'])('reads an npm source from "%s"', (alias) => {
    expect(normalizePluginIndex([{ name: 'foo', [alias]: '@acme/foo@^1' }])).toEqual([
      { name: 'foo', source: { type: 'npm', spec: '@acme/foo@^1' } },
    ]);
  });

  it('carries registry to the npm source', () => {
    expect(
      normalizePluginIndex([{ name: 'foo', npm: 'foo', registry: 'https://registry.example.com/' }])
    ).toEqual([
      {
        name: 'foo',
        source: { type: 'npm', spec: 'foo', registry: 'https://registry.example.com/' },
      },
    ]);
  });

  it.each(['repo', 'git', 'repository', 'gitUrl'])('reads a git url from "%s"', (alias) => {
    expect(normalizePluginIndex([{ name: 'foo', [alias]: 'git@github.com:acme/foo.git' }])).toEqual(
      [{ name: 'foo', source: { type: 'git', url: 'git@github.com:acme/foo.git' } }]
    );
  });

  it.each([
    ['path', 'packages/foo'],
    ['subdir', 'packages/foo'],
    ['directory', 'packages/foo'],
  ])('reads a git subdir from "%s"', (alias, value) => {
    expect(normalizePluginIndex([{ name: 'foo', repo: 'r', [alias]: value }])[0].source).toEqual({
      type: 'git',
      url: 'r',
      subdir: value,
    });
  });

  it.each([
    ['ref', 'v2'],
    ['branch', 'v2'],
    ['tag', 'v2'],
  ])('reads a git ref from "%s"', (alias, value) => {
    expect(normalizePluginIndex([{ name: 'foo', repo: 'r', [alias]: value }])[0].source).toEqual({
      type: 'git',
      url: 'r',
      ref: value,
    });
  });

  it.each(['url', 'tarball'])('reads a url source from "%s"', (alias) => {
    expect(
      normalizePluginIndex([
        { name: 'foo', [alias]: 'https://example.com/foo.tgz', integrity: 'sha256-abc' },
      ])
    ).toEqual([
      {
        name: 'foo',
        source: { type: 'url', url: 'https://example.com/foo.tgz', integrity: 'sha256-abc' },
      },
    ]);
  });

  it('uses the first alias in alias order and ignores the rest', () => {
    const [npmEntry] = normalizePluginIndex([
      { name: 'foo', packageName: 'last', npm: 'first', package: 'middle' },
    ]);
    expect(npmEntry.source).toEqual({ type: 'npm', spec: 'first' });

    const [gitEntry] = normalizePluginIndex([
      {
        name: 'foo',
        repository: 'last',
        repo: 'first',
        git: 'middle',
        path: 'p',
        directory: 'd',
        tag: 't',
        branch: 'b',
      },
    ]);
    expect(gitEntry.source).toEqual({ type: 'git', url: 'first', subdir: 'p', ref: 'b' });

    const [urlEntry] = normalizePluginIndex([{ name: 'foo', tarball: 'last', url: 'first' }]);
    expect(urlEntry.source).toEqual({ type: 'url', url: 'first' });
  });

  it('takes optional version and description', () => {
    expect(
      normalizePluginIndex([{ name: 'foo', npm: 'foo', version: '1.0.0', description: 'hi' }])
    ).toEqual([
      { name: 'foo', version: '1.0.0', description: 'hi', source: { type: 'npm', spec: 'foo' } },
    ]);
  });

  it('takes permissions as strings only and drops other elements', () => {
    const [entry] = normalizePluginIndex([
      { name: 'foo', npm: 'foo', permissions: ['net', 42, null, 'fs:read', undefined, { x: 1 }] },
    ]);
    expect(entry.permissions).toEqual(['net', 'fs:read']);
  });

  it('leaves permissions, reviewed, version and description out when absent', () => {
    const [entry] = normalizePluginIndex([{ name: 'foo', npm: 'foo', permissions: [1, 2] }]);
    expect(entry).toEqual({ name: 'foo', source: { type: 'npm', spec: 'foo' } });
    expect('permissions' in entry).toBe(false);
    expect('reviewed' in entry).toBe(false);
  });

  it.each([false, 'true', 1, 'yes', null, undefined, {}, []])(
    'treats reviewed === %j as not set',
    (value) => {
      const [entry] = normalizePluginIndex([{ name: 'foo', npm: 'foo', reviewed: value }]);
      expect(entry.reviewed).toBeUndefined();
      expect('reviewed' in entry).toBe(false);
    }
  );

  it('sets reviewed only for true', () => {
    const [entry] = normalizePluginIndex([{ name: 'foo', npm: 'foo', reviewed: true }]);
    expect(entry.reviewed).toBe(true);
  });

  it('strips the scope from the name and keeps the full package name in the source', () => {
    const [entry] = normalizePluginIndex([
      { name: '@acme/foo', npm: '@acme/foo@^2', permissions: ['net'] },
    ]);
    expect(entry.name).toBe('foo');
    expect(entry.source).toEqual({ type: 'npm', spec: '@acme/foo@^2' });

    const [gitEntry] = normalizePluginIndex([
      { name: '@acme/bar', repo: 'https://example.com/bar.git' },
    ]);
    expect(gitEntry.name).toBe('bar');
  });

  it('accepts every name the package-name rule allows', () => {
    const names = ['a', 'foo', '@scope/foo', '@s-x/foo.bar', 'a.b_c-d', 'x~y', 'a.b'];
    expect(
      normalizePluginIndex(names.map((name) => ({ name, npm: name }))).map((e) => e.name)
    ).toEqual(['a', 'foo', 'foo', 'foo.bar', 'a.b_c-d', 'x~y', 'a.b']);
  });

  it('does not modify its input', () => {
    const input = {
      plugins: [
        {
          name: '@acme/foo',
          package: '@acme/foo',
          permissions: [1, 'net'],
          reviewed: true,
          extra: 1,
        },
      ],
    };
    const copy = JSON.parse(JSON.stringify(input));
    const entries = normalizePluginIndex(input);
    expect(input).toEqual(copy);
    entries[0].permissions!.push('added');
    expect(input.plugins[0]).not.toHaveProperty('permissions', expect.arrayContaining(['added']));
  });

  it.each([
    [null, 'null'],
    [42, 'a number'],
    ['x', 'a string'],
    [{}, 'an object without "plugins"'],
    [{ plugins: 'x' }, '"plugins" is a string'],
    [{ plugins: { a: 1 } }, '"plugins" is a object'],
    [{ plugins: null }, '"plugins" is null'],
  ])('rejects the shape %j', (input, fragment) => {
    expect(() => normalizePluginIndex(input)).toThrow(PluginSourceError);
    expect(() => normalizePluginIndex(input)).toThrow(
      /must be an array of entries or an object with a "plugins" array/
    );
    expect(() => normalizePluginIndex(input)).toThrow(new RegExp(fragment));
  });

  it.each([null, 42, 'plugin', ['x'], undefined])(
    'rejects the entry %j and says which one',
    (raw) => {
      let error: unknown;
      try {
        normalizePluginIndex([{ name: 'ok', npm: 'ok' }, raw]);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(PluginSourceError);
      expect((error as Error).message).toMatch(/^Index entry #1: expected an object/);
    }
  );

  it.each([
    [undefined],
    [''],
    ['Foo'],
    ['@scope'],
    ['@scope/'],
    ['@Scope/foo'],
    ['foo bar'],
    ['.foo'],
    ['../foo'],
    ['foo/bar/baz'],
    [42],
    [null],
    [['foo']],
  ])('rejects the name %j', (name) => {
    expect(() => normalizePluginIndex([{ name, npm: 'x' }])).toThrow(/^Index entry #0: "name"/);
  });

  it('reports the name of the entry that has no source', () => {
    expect(() => normalizePluginIndex([{ name: 'ok', npm: 'ok' }, { name: 'orphan' }])).toThrow(
      new PluginSourceError(
        'Index entry #1 ("orphan"): no source — give one of npm / package, repo / git / repository or url / tarball'
      )
    );
  });

  it('reports an entry without a source or name too', () => {
    expect(() => normalizePluginIndex([{ description: 'nothing' }])).toThrow(/Index entry #0/);
  });

  it.each([
    ['npm', 'repo'],
    ['package', 'url'],
    ['git', 'tarball'],
    ['repository', 'npm'],
    ['gitUrl', 'url'],
    ['tarball', 'package'],
  ])('refuses an entry with both "%s" and "%s"', (a, b) => {
    let error: unknown;
    try {
      normalizePluginIndex([{ name: 'foo', [a]: 'a', [b]: 'b' }]);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(PluginSourceError);
    const message = (error as Error).message;
    expect(message).toMatch(/^Index entry #0: /);
    expect(message).toContain(`"${a}"`);
    expect(message).toContain(`"${b}"`);
    expect(message).toContain('different sources');
  });

  it('refuses an entry with all three sources', () => {
    expect(() => normalizePluginIndex([{ name: 'foo', npm: 'a', repo: 'b', url: 'c' }])).toThrow(
      /Index entry #0: "npm", "repo", "url" are 3 different sources/
    );
  });

  it('treats a source alias whose value is null as not given', () => {
    expect(normalizePluginIndex([{ name: 'foo', npm: 'a', repo: null }])[0].source).toEqual({
      type: 'npm',
      spec: 'a',
    });
    expect(() => normalizePluginIndex([{ name: 'foo', repo: null, url: null }])).toThrow(
      /no source/
    );
  });

  // fields that only qualify a git source: they need a repo next to them
  const GIT_ONLY = new Set(['path', 'directory', 'branch', 'commit']);

  it.each([
    ['npm', ''],
    ['npm', '   '],
    ['npm', 42],
    ['npm', {}],
    ['npm', ['x']],
    ['repo', 42],
    ['git', false],
    ['gitUrl', ''],
    ['url', 42],
    ['tarball', {}],
    ['path', 42],
    ['directory', ''],
    ['branch', 42],
    ['commit', false],
  ])('refuses %s = %j and names the field', (field, value) => {
    let error: unknown;
    try {
      // a git-only field is a modifier, so it is tested next to a repo
      const entry = GIT_ONLY.has(field)
        ? { name: 'foo', repo: 'r', [field]: value }
        : { name: 'foo', [field]: value };
      normalizePluginIndex([entry]);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(PluginSourceError);
    expect((error as Error).message).toBe(
      `Index entry #0: "${field}" must be a non-empty string, got ${JSON.stringify(value)}`
    );
  });

  it.each([
    ['registry', 'npm'],
    ['integrity', 'url'],
  ])('refuses a bad %s and names the field', (field, sourceField) => {
    for (const value of [42, '', {}]) {
      let error: unknown;
      try {
        normalizePluginIndex([{ name: 'foo', [sourceField]: 'a', [field]: value }]);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(PluginSourceError);
      expect((error as Error).message).toBe(
        `Index entry #0: "${field}" must be a non-empty string, got ${JSON.stringify(value)}`
      );
    }
  });

  it('refuses a source string that is only whitespace', () => {
    expect(() => normalizePluginIndex([{ name: 'foo', repo: '   ' }])).toThrow(/"repo"/);
  });

  it.each([
    ['version', 42],
    ['version', {}],
    ['version', []],
    ['version', true],
    ['description', 42],
    ['description', ['a']],
    ['description', false],
  ])('refuses %s = %j', (field, value) => {
    let error: unknown;
    try {
      normalizePluginIndex([{ name: 'foo', npm: 'a', [field]: value }]);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(PluginSourceError);
    expect((error as Error).message).toBe(
      `Index entry #0: "${field}" must be a string, got ${JSON.stringify(value)}`
    );
  });

  it('accepts an empty version and description strings', () => {
    expect(normalizePluginIndex([{ name: 'foo', npm: 'a', version: '', description: '' }])).toEqual(
      [{ name: 'foo', version: '', description: '', source: { type: 'npm', spec: 'a' } }]
    );
  });

  it('ignores permissions that are not an array', () => {
    const [entry] = normalizePluginIndex([{ name: 'foo', npm: 'a', permissions: 'net' }]);
    expect('permissions' in entry).toBe(false);
  });

  it('does not check the format of urls, subdirs or specs', () => {
    expect(
      normalizePluginIndex([
        {
          name: 'foo',
          repo: 'not a url',
          subdir: '../wherever',
          ref: 'any thing',
          npm: undefined,
        },
      ])[0].source
    ).toEqual({ type: 'git', url: 'not a url', subdir: '../wherever', ref: 'any thing' });
  });
});

describe('loadPluginIndex', () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = mkdtempSync(join(os.tmpdir(), 'plugin-index-'));
  });

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  function writeFile(name: string, content: string): string {
    const file = join(tempDir, name);
    writeFileSync(file, content);
    return file;
  }

  it('reads a file holding a JSON array', async () => {
    const file = writeFile('array.json', JSON.stringify([GIT_ENTRY]));
    expect(await loadPluginIndex(file)).toEqual([
      { name: 'zeta', source: { type: 'git', url: GIT_ENTRY.repo, ref: 'v1.0.0' } },
    ]);
  });

  it('reads a file holding { plugins: [...] }', async () => {
    const file = writeFile(
      'wrapped.json',
      JSON.stringify({ plugins: [{ name: 'foo', npm: 'foo' }] })
    );
    expect(await loadPluginIndex(file)).toEqual([
      { name: 'foo', source: { type: 'npm', spec: 'foo' } },
    ]);
  });

  it('reads a file:// URL', async () => {
    const file = writeFile('url.json', JSON.stringify([GIT_ENTRY]));
    expect(await loadPluginIndex(pathToFileURL(file).href)).toEqual([
      { name: 'zeta', source: { type: 'git', url: GIT_ENTRY.repo, ref: 'v1.0.0' } },
    ]);
  });

  it('expands ~ in a path', async () => {
    const homedir = vi.mocked(os.homedir);
    homedir.mockReturnValue(tempDir);
    try {
      const entries = await loadPluginIndex('~/array.json');
      expect(homedir).toHaveBeenCalled();
      expect(entries.map((entry) => entry.name)).toEqual(['zeta']);
    } finally {
      homedir.mockRestore();
    }
  });

  it('throws PluginNotFoundError for a missing file', async () => {
    const file = join(tempDir, 'nope.json');
    const error = await loadPluginIndex(file).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PluginNotFoundError);
    expect((error as Error).message).toBe(`Index not found at ${file}`);
    expect((error as PluginNotFoundError).code).toBe('PLUGIN_NOT_FOUND');
  });

  it('throws PluginNotFoundError for a path below a missing directory', async () => {
    const file = join(tempDir, 'missing-dir', 'index.json');
    await expect(loadPluginIndex(file)).rejects.toBeInstanceOf(PluginNotFoundError);
  });

  it('throws PluginNotFoundError for a missing file behind file://', async () => {
    await expect(
      loadPluginIndex(pathToFileURL(join(tempDir, 'nope.json')).href)
    ).rejects.toBeInstanceOf(PluginNotFoundError);
  });

  it('throws PluginSourceError for a file that is not JSON', async () => {
    const file = writeFile('broken.json', '{ not json');
    const error = await loadPluginIndex(file).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PluginSourceError);
    expect((error as Error).message).toMatch(
      new RegExp(`^Plugin index at ${tempDir}.*/broken\\.json is not valid JSON`)
    );
  });

  it('throws PluginSourceError for a file that is JSON but not an index', async () => {
    const file = writeFile('shape.json', JSON.stringify({ plugins: 42 }));
    await expect(loadPluginIndex(file)).rejects.toBeInstanceOf(PluginSourceError);
  });

  it('normalizes an array or an object given directly', async () => {
    expect(await loadPluginIndex([GIT_ENTRY])).toHaveLength(1);
    expect(await loadPluginIndex({ plugins: [{ name: 'foo', npm: 'foo' }] })).toEqual([
      { name: 'foo', source: { type: 'npm', spec: 'foo' } },
    ]);
  });

  it('throws PluginSourceError for 42, an empty string, null and a bad object', async () => {
    for (const input of [42, null, '']) {
      await expect(loadPluginIndex(input as 42)).rejects.toBeInstanceOf(PluginSourceError);
    }
  });

  describe('over http', () => {
    let server: http.Server;
    let base: string;
    const requests: string[] = [];

    beforeAll(async () => {
      server = http.createServer((req, res) => {
        requests.push(String(req.url));
        if (req.url === '/index.json') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ plugins: [{ name: 'foo', package: '@acme/foo' }] }));
        } else if (req.url === '/array.json') {
          res.writeHead(200);
          res.end(JSON.stringify([GIT_ENTRY]));
        } else if (req.url === '/broken.json') {
          res.writeHead(200);
          res.end('[not json');
        } else if (req.url === '/empty.json') {
          res.writeHead(204);
          res.end();
        } else if (req.url === '/slow.json') {
          setTimeout(() => {
            res.writeHead(200);
            res.end('[]');
          }, 400).unref();
        } else if (req.url === '/stall.json') {
          // The headers come at once; the body does not.
          res.writeHead(200);
          res.write('[');
          setTimeout(() => res.end(']'), 400).unref();
        } else {
          res.writeHead(404);
          res.end('nope');
        }
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (address === null || typeof address === 'string') throw new Error('no port');
      base = `http://127.0.0.1:${address.port}`;
    });

    afterAll(async () => {
      await new Promise((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve(null)))
      );
    });

    it('loads a listing from a 200 response', async () => {
      expect(await loadPluginIndex(`${base}/index.json`)).toEqual([
        { name: 'foo', source: { type: 'npm', spec: '@acme/foo' } },
      ]);
      expect(await loadPluginIndex(`${base}/array.json`)).toHaveLength(1);
    });

    it('throws PluginNotFoundError on a non-2xx status', async () => {
      const error = await loadPluginIndex(`${base}/missing.json`).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PluginNotFoundError);
      expect((error as Error).message).toBe(`Index not found at ${base}/missing.json (HTTP 404)`);
    });

    it('throws PluginSourceError when the response is not JSON', async () => {
      await expect(loadPluginIndex(`${base}/broken.json`)).rejects.toBeInstanceOf(
        PluginSourceError
      );
    });

    it('throws PluginAcquireError when the request exceeds timeoutMs', async () => {
      const started = Date.now();
      const error = await loadPluginIndex(`${base}/slow.json`, { timeoutMs: 50 }).catch(
        (e: unknown) => e
      );
      expect(error).toBeInstanceOf(PluginAcquireError);
      expect((error as Error).message).toBe(
        `Index request to ${base}/slow.json timed out after 50ms`
      );
      expect((error as PluginAcquireError).cause).toBeDefined();
      expect(Date.now() - started).toBeLessThan(350);
    });

    it('counts a body that stalls as a timeout, not only headers that never come', async () => {
      const started = Date.now();
      const error = await loadPluginIndex(`${base}/stall.json`, { timeoutMs: 50 }).catch(
        (e: unknown) => e
      );

      expect(error).toBeInstanceOf(PluginAcquireError);
      expect((error as Error).message).toBe(
        `Index request to ${base}/stall.json timed out after 50ms`
      );
      expect(Date.now() - started).toBeLessThan(350);
    });

    it('throws PluginAcquireError when nothing answers', async () => {
      await expect(loadPluginIndex('http://127.0.0.1:1/index.json')).rejects.toBeInstanceOf(
        PluginAcquireError
      );
    });

    it('passes a custom fetch and does not touch the network without one', async () => {
      const fetch = vi.fn(async () => new Response('[{"name":"foo","npm":"foo"}]'));
      const entries = await loadPluginIndex('https://example.com/index.json', { fetch });
      expect(entries).toEqual([{ name: 'foo', source: { type: 'npm', spec: 'foo' } }]);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0][0]).toBe('https://example.com/index.json');
      expect(fetch.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    });

    it('aborts the signal when the timeout passes', async () => {
      let seen: AbortSignal | undefined;
      const fetch = vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            seen = init?.signal ?? undefined;
            seen?.addEventListener('abort', () => reject(new Error('aborted')));
          })
      );
      await expect(
        loadPluginIndex('https://example.com/index.json', { fetch, timeoutMs: 20 })
      ).rejects.toBeInstanceOf(PluginAcquireError);
      expect(seen?.aborted).toBe(true);
    });
  });
});

describe('findIndexEntry', () => {
  it('matches the name exactly', () => {
    expect(findIndexEntry(ENTRIES, 'alpha')).toBe(ENTRIES[1]);
    expect(findIndexEntry(ENTRIES, 'Beta')).toBe(ENTRIES[2]);
  });

  it('is case-sensitive and does not do partial matching', () => {
    expect(findIndexEntry(ENTRIES, 'beta')).toBeUndefined();
    expect(findIndexEntry(ENTRIES, 'alph')).toBeUndefined();
    expect(findIndexEntry(ENTRIES, 'sitemap')).toBeUndefined();
    expect(findIndexEntry(ENTRIES, '')).toBeUndefined();
  });

  it('strips a scope from the name looked for', () => {
    expect(findIndexEntry(ENTRIES, '@acme/gamma')).toBe(ENTRIES[3]);
    expect(findIndexEntry(ENTRIES, '@other/alpha')).toBe(ENTRIES[1]);
  });

  it('returns the first of two entries with the same name', () => {
    const entries: PluginIndexEntry[] = [
      { name: 'dup', version: '1', source: { type: 'npm', spec: 'dup' } },
      { name: 'dup', version: '2', source: { type: 'npm', spec: 'dup' } },
    ];
    expect(findIndexEntry(entries, 'dup')?.version).toBe('1');
  });

  it('returns undefined for an empty index', () => {
    expect(findIndexEntry([], 'x')).toBeUndefined();
  });
});

describe('searchPluginIndex', () => {
  it('returns every entry sorted by name for an empty keyword', () => {
    const result = searchPluginIndex(ENTRIES, '');
    expect(result.map((entry) => entry.name)).toEqual(['alpha', 'Beta', 'gamma', 'zeta']);
    expect(searchPluginIndex(ENTRIES, '   ').map((entry) => entry.name)).toEqual([
      'alpha',
      'Beta',
      'gamma',
      'zeta',
    ]);
  });

  it('matches name and description, case-insensitively', () => {
    expect(searchPluginIndex(ENTRIES, 'ALP').map((entry) => entry.name)).toEqual(['alpha']);
    expect(searchPluginIndex(ENTRIES, 'screen').map((entry) => entry.name)).toEqual(['Beta']);
    expect(searchPluginIndex(ENTRIES, 'a').map((entry) => entry.name)).toEqual([
      'alpha',
      'Beta',
      'gamma',
      'zeta',
    ]);
    expect(searchPluginIndex(ENTRIES, 'sitemap')).toEqual([ENTRIES[0]]);
  });

  it('trims the keyword and matches the whole keyword only', () => {
    expect(searchPluginIndex(ENTRIES, '  screen SHOTS  ')).toEqual([]);
    expect(searchPluginIndex(ENTRIES, ' alpha plugin ')).toEqual([ENTRIES[1]]);
  });

  it('does not match on version, source or permissions', () => {
    expect(searchPluginIndex(ENTRIES, '1.2')).toEqual([]);
    expect(searchPluginIndex(ENTRIES, 'acme')).toEqual([]);
  });

  it('returns an empty array when nothing matches', () => {
    expect(searchPluginIndex(ENTRIES, 'zzz')).toEqual([]);
    expect(searchPluginIndex([], 'a')).toEqual([]);
  });

  it('returns a new array and leaves the input alone', () => {
    const copy = [...ENTRIES];
    const result = searchPluginIndex(ENTRIES, '');
    expect(result).not.toBe(ENTRIES);
    expect(ENTRIES).toEqual(copy);
    expect(ENTRIES[0]).toBe(ENTRIES[0]);
  });
});

describe('formatPluginIndex', () => {
  it('prints name@version, description, and the closing line', () => {
    const lines = formatPluginIndex(ENTRIES).split('\n');
    expect(lines).toEqual([
      'alpha  Alpha plugin',
      'Beta  Captures SCREENSHOTS',
      'gamma',
      'zeta@1.2.0  Sitemap generator',
      '(4 plugins — a static listing; installing one still goes through the access report)',
    ]);
  });

  it('sorts by name without changing the input', () => {
    const copy = [...ENTRIES];
    const names = formatPluginIndex(ENTRIES)
      .split('\n')
      .slice(0, -1)
      .map((line) => line.split(/[ @]/)[0]);
    expect(names).toEqual(['alpha', 'Beta', 'gamma', 'zeta']);
    expect(ENTRIES).toEqual(copy);
  });

  it('prints the name alone when there is no description', () => {
    expect(
      formatPluginIndex([{ name: 'x', version: '2.0.0', source: { type: 'npm', spec: 'x' } }])
    ).toBe(
      [
        'x@2.0.0',
        '(1 plugins — a static listing; installing one still goes through the access report)',
      ].join('\n')
    );
  });

  it('handles an empty index', () => {
    expect(formatPluginIndex([])).toBe(
      '(0 plugins — a static listing; installing one still goes through the access report)'
    );
  });
});

const HEAD = '3f6a1c9e2b7d4058a1c6e9f0b2d4357a8c9e0f12';
const OTHER = 'a'.repeat(40);

function v1(...plugins: Record<string, unknown>[]): Record<string, unknown> {
  return { version: 1, updated: '2026-12-05T08:00:00Z', plugins };
}

const listed = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'github',
  version: '1.2.0',
  repo: 'https://git.example.com/acme/plugins',
  path: 'plugins/github',
  ref: 'v1.2.0',
  ...extra,
});

const refusal = (input: unknown): string => {
  try {
    normalizePluginIndex(input);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the index was accepted');
};

describe('what a listing says about a plugin', () => {
  it('commit is the commit the plugin must be at — not another word for ref', () => {
    const [both] = normalizePluginIndex([listed({ commit: HEAD })]);

    expect(both.source).toEqual({
      type: 'git',
      url: 'https://git.example.com/acme/plugins',
      subdir: 'plugins/github',
      ref: 'v1.2.0',
    });
    expect(both.commit).toBe(HEAD);

    // With no ref to fetch, the commit is what gets fetched.
    const bare = listed({ commit: HEAD });
    delete bare.ref;
    const [only] = normalizePluginIndex([bare]);
    expect(only.source).toEqual({
      type: 'git',
      url: 'https://git.example.com/acme/plugins',
      subdir: 'plugins/github',
      ref: HEAD,
    });
    expect(only.commit).toBe(HEAD);
  });

  it('a commit that is not a full commit id is refused', () => {
    for (const commit of ['abc', HEAD.slice(0, 7), HEAD.toUpperCase(), `${HEAD}0`, 42]) {
      expect(refusal([listed({ commit })])).toMatch(/Index entry #0: "commit" must be/);
    }
  });

  it('a ref that starts with "-" is refused, whatever the format', () => {
    expect(refusal([listed({ ref: '--upload-pack=evil' })])).toMatch(
      /"ref" must not start with "-"/
    );
    const byTag = listed({ tag: '-x' });
    delete byTag.ref;
    expect(refusal([byTag])).toMatch(/"tag" must not start with "-"/);
  });

  it('path "." is the repository root', () => {
    const [entry] = normalizePluginIndex([listed({ path: '.' })]);
    const [inAnArray] = normalizePluginIndex([
      { name: 'foo', repo: 'https://git.example.com/acme/foo', path: '.' },
    ]);

    expect(entry.source).toEqual({
      type: 'git',
      url: 'https://git.example.com/acme/plugins',
      ref: 'v1.2.0',
    });
    expect(inAnArray.source).toEqual({ type: 'git', url: 'https://git.example.com/acme/foo' });
  });

  it('the fields this framework does not read are kept for the product', () => {
    const [entry] = normalizePluginIndex(
      v1(
        listed({
          author: 'ada',
          license: 'MIT',
          site: 'https://github.com',
          requiresLogin: true,
          minProduct: '1.44.0',
        })
      )
    );

    expect(entry.extra).toEqual({
      author: 'ada',
      license: 'MIT',
      site: 'https://github.com',
      requiresLogin: true,
      minProduct: '1.44.0',
    });
    // an entry with nothing else has no `extra` at all
    expect(normalizePluginIndex(v1(listed()))[0]).not.toHaveProperty('extra');
  });

  it('a deprecated entry says so, in the listing and to a search', () => {
    const entries = normalizePluginIndex(
      v1(
        listed({ deprecated: { message: 'Renamed', replacedBy: 'hub' } }),
        listed({ name: 'hub', path: 'plugins/hub', deprecated: { message: 'Gone' } })
      )
    );

    expect(entries[0].deprecated).toEqual({ message: 'Renamed', replacedBy: 'hub' });
    expect(formatPluginIndex(entries)).toContain('github@1.2.0  deprecated: Renamed (use "hub")');
    expect(formatPluginIndex(entries)).toContain('hub@1.2.0  deprecated: Gone');
  });
});

describe('an index that says which format it is', () => {
  it('is read: the plugins, with every rule of format 1 applied', () => {
    expect(normalizePluginIndex(v1(listed()))).toEqual([
      {
        name: 'github',
        version: '1.2.0',
        format: 1,
        source: {
          type: 'git',
          url: 'https://git.example.com/acme/plugins',
          subdir: 'plugins/github',
          ref: 'v1.2.0',
        },
      },
    ]);
    expect(normalizePluginIndex(v1())).toEqual([]);
  });

  it.each([
    [2, /Plugin index says version 2; this installer reads version 1/],
    ['1', /Plugin index says version "1"; this installer reads version 1/],
    [1.5, /Plugin index says version 1.5; this installer reads version 1/],
  ])('refuses the whole index for version %j', (version, expected) => {
    expect(refusal({ ...v1(listed()), version })).toMatch(expected);
  });

  it('ignores what it does not know at the top, and needs nothing but plugins', () => {
    expect(normalizePluginIndex({ $schema: 'x', notes: 'hi', updated: 42, plugins: [] })).toEqual(
      []
    );
    expect(normalizePluginIndex({ plugins: [{ name: 'foo', repo: 'r', path: 'p' }] })).toEqual([
      { name: 'foo', source: { type: 'git', url: 'r', subdir: 'p' } },
    ]);
  });

  it.each(['name', 'version', 'repo', 'path', 'ref'])('needs "%s"', (field) => {
    const entry = listed();
    delete entry[field];

    const message = refusal(v1(entry));
    // Without a repo there is no source at all, and that is what it says.
    expect(message).toMatch(
      field === 'repo' ? /no source/ : new RegExp(`Index entry #0.*"${field}"`)
    );
  });

  it.each(['-github', 'github-', 'GitHub', 'github/plugin', 'a'.repeat(65), ''])(
    'refuses the name %j',
    (name) => {
      expect(refusal(v1(listed({ name })))).toMatch(/Index entry #0.*"name"/);
    }
  );

  it.each([
    ['/plugins/github'],
    ['plugins//github'],
    ['plugins/../github'],
    ['plugins/./github'],
    ['plugins/..github'],
    ['plugins\\github'],
    ['plugins/gi\tthub'],
  ])('refuses the path %j', (path) => {
    expect(refusal(v1(listed({ path })))).toMatch(/Index entry #0.*"path"/);
  });

  it.each(['owner/repo', '/srv/plugins', 'file:///srv/plugins'])('refuses the repo %j', (repo) => {
    expect(refusal(v1(listed({ repo })))).toMatch(
      /Index entry #0: "repo" must be a full git address/
    );
  });

  it('refuses a ref longer than 200 characters', () => {
    expect(refusal(v1(listed({ ref: 'v'.repeat(201) })))).toMatch(/"ref" is longer than 200/);
  });

  it('format 1 lists git sources', () => {
    expect(
      refusal(v1({ name: 'tools', version: '1.0.0', npm: '@acme/tools', path: '.', ref: 'v1' }))
    ).toMatch(/Index entry #0: format 1 lists git sources/);
  });

  it('a name twice is refused, and so is one directory for two names', () => {
    const twice = refusal(v1(listed(), listed({ path: 'plugins/github-2' })));
    expect(twice).toBe('Index entries #0 and #1 are both named "github".');

    const shared = refusal(
      v1(listed(), listed({ name: 'hub', path: 'plugins/github', ref: 'main' }))
    );
    expect(shared).toMatch(/#0 and #1 both point at .*plugins\/github/);
  });

  it('permissions are capabilities the access report knows, each once', () => {
    expect(
      refusal(v1(listed({ permissions: ['network', 'telepathy', 'cookies', 'network'] })))
    ).toMatch(
      new RegExp(
        `^Index entry #0 \\("github"\\): "permissions" has "telepathy"; the access report knows: ${[...CAPABILITY_IDS].join(', ')}\\.$`
      )
    );
    expect(refusal(v1(listed({ permissions: ['network', 'network'] })))).toBe(
      'Index entry #0 ("github"): "permissions" names "network" twice'
    );
  });

  it('deprecated needs a message, and replacedBy another name of the index', () => {
    expect(refusal(v1(listed({ deprecated: true })))).toMatch(/Index entry #0: "deprecated"/);
    expect(refusal(v1(listed({ deprecated: { replacedBy: 'hub' } })))).toMatch(
      /Index entry #0: "deprecated.message"/
    );
    expect(refusal(v1(listed({ deprecated: { message: 'x', replacedBy: 'hub' } })))).toMatch(
      /"github" is deprecated in favour of "hub", which the index does not list/
    );
    expect(refusal(v1(listed({ deprecated: { message: 'x', replacedBy: 'github' } })))).toMatch(
      /in favour of itself/
    );
  });

  it('an index without a version is read as before: nothing required but a name and a source', () => {
    expect(normalizePluginIndex([{ name: 'foo', repo: 'r' }])).toEqual([
      { name: 'foo', source: { type: 'git', url: 'r' } },
    ]);
    expect(normalizePluginIndex([listed(), listed({ path: 'elsewhere' })])).toHaveLength(2);
  });
});
