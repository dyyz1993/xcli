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
  loadPluginIndexDocument,
  normalizePluginIndex,
  readPluginIndex,
  searchPluginIndex,
} from '../../../src/plugin/installer/plugin-index.js';
import type { PluginIndexEntry } from '../../../src/plugin/installer/types.js';
import { CAPABILITY_IDS } from '../../../src/plugin/access-report.js';

// `vi.spyOn` cannot replace a named export of a built-in module under ESM.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: vi.fn(actual.homedir) };
});

const REPO = 'https://git.example.com/acme/plugins';
const HEAD = '3f6a1c9e2b7d4058a1c6e9f0b2d4357a8c9e0f12';
const OTHER = 'a'.repeat(40);
const UPDATED = '2026-12-05T08:00:00Z';

/** One entry as an index writes it, with anything put over it. */
const listed = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'github',
  version: '1.2.0',
  repo: REPO,
  path: 'plugins/github',
  ref: 'v1.2.0',
  ...extra,
});

/** The object form, as an index publishes it. */
function v1(...plugins: Record<string, unknown>[]): RawIndex {
  return { version: 1, updated: UPDATED, plugins };
}

interface RawIndex {
  version: number;
  updated: string;
  plugins: Record<string, unknown>[];
}

/** The listing the entry above is read into. */
const readListed = (): PluginIndexEntry[] => [
  {
    name: 'github',
    version: '1.2.0',
    source: { type: 'git', url: REPO, subdir: 'plugins/github', ref: 'v1.2.0' },
  },
];

const at = (repo: string, subdir?: string): PluginIndexEntry['source'] => ({
  type: 'git',
  url: `https://github.com/acme/${repo}`,
  ...(subdir ? { subdir } : {}),
  ref: 'v1.0.0',
});

// Hand-made entries: find, search and format take them as they are.
const ENTRIES: PluginIndexEntry[] = [
  { name: 'zeta', version: '1.2.0', description: 'Sitemap generator', source: at('zeta') },
  { name: 'alpha', version: '1.0.0', description: 'Alpha plugin', source: at('alpha') },
  {
    name: 'Beta',
    version: '0.9.0',
    description: 'Captures SCREENSHOTS',
    source: at('beta', 'packages/beta'),
  },
  { name: 'gamma', version: '2.3.4', source: at('gamma') },
];

const refusal = (input: unknown): string => {
  try {
    normalizePluginIndex(input);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the index was accepted');
};

const MISSING_VERSION =
  'Plugin index does not say which format it is: an object has "version": 1, "updated" and ' +
  '"plugins"; a bare array is read as format 1. The index is refused rather than guessed at.';
const notAnIsoTime = (value: unknown): string =>
  `Plugin index: "updated" must be an ISO 8601 time string such as ${UPDATED}, got ${JSON.stringify(value)}`;

describe('readPluginIndex', () => {
  it('reads the object form: the format, when the index last changed, and the plugins', () => {
    expect(readPluginIndex(v1(listed()))).toEqual({
      version: 1,
      updated: UPDATED,
      plugins: readListed(),
    });
  });

  it('a bare array is format 1 without the two fields the object has', () => {
    const document = readPluginIndex([listed()]);

    expect(document.version).toBe(1);
    expect('updated' in document).toBe(false);
    expect(document.plugins).toEqual(readListed());
  });

  it('an empty index is fine', () => {
    expect(readPluginIndex([]).plugins).toEqual([]);
    expect(readPluginIndex(v1()).plugins).toEqual([]);
  });

  it('ignores what it does not know at the top', () => {
    const document = readPluginIndex({ $schema: 'x', notes: 'hi', ...v1(listed()) });

    expect(Object.keys(document).sort()).toEqual(['plugins', 'updated', 'version']);
    expect(document.plugins).toEqual(readListed());
  });

  it('an object says which format it is', () => {
    expect(refusal({ updated: UPDATED, plugins: [listed()] })).toBe(MISSING_VERSION);
    expect(refusal({ plugins: [listed()] })).toBe(MISSING_VERSION);
    expect(refusal({ ...v1(listed()), version: null })).toBe(MISSING_VERSION);
  });

  it.each([[2], ['1'], [1.5], [true]])('refuses the whole index for version %j', (version) => {
    expect(refusal({ ...v1(listed()), version })).toMatch(
      /^Plugin index says version .*; this installer reads version 1\. The index is refused rather than guessed at\.$/
    );
  });

  it('an object says when it last changed, as an ISO 8601 time', () => {
    const object = { version: 1, plugins: [listed()] };

    const missing =
      'Plugin index: "updated" is missing: the time the index last changed, as an ISO 8601 string';
    expect(refusal(object)).toBe(missing);
    expect(refusal({ ...object, updated: null })).toBe(missing);
    for (const value of [42, 'yesterday', 'December 5, 2026', '2026-13-45T00:00:00Z', '']) {
      expect(refusal({ ...object, updated: value })).toBe(notAnIsoTime(value));
    }
    for (const value of [
      '2026-12-05',
      '2026-12-05T08:00Z',
      '2026-12-05T08:00:00+08:00',
      '2026-12-05T08:00:00.123Z',
    ]) {
      expect(readPluginIndex({ ...object, updated: value }).updated).toBe(value);
    }
  });

  it('does not modify its input', () => {
    const input = v1(
      listed({ permissions: ['network'], reviewed: true, author: 'ada', commands: ['push'] })
    );
    const copy = JSON.parse(JSON.stringify(input));

    const entries = readPluginIndex(input).plugins;
    expect(input).toEqual(copy);
    // what is handed on is not the listing's own to change
    entries[0].permissions!.push('added');
    entries[0].extra!.author = 'grace';
    expect(input).toEqual(copy);
    // the values inside `extra` are the listing's, as they were
    expect(entries[0].extra!.commands).toBe(input.plugins[0].commands);
  });

  it.each([
    [null, 'null'],
    [42, 'a number'],
    ['x', 'a string'],
    [{}, 'an object without "plugins"'],
    [{ updated: UPDATED }, 'an object without "plugins"'],
    [{ plugins: 'x' }, '"plugins" is a string'],
    [{ plugins: { a: 1 } }, '"plugins" is a object'],
    [{ plugins: null }, '"plugins" is null'],
  ])('refuses the shape %j', (input, fragment) => {
    expect(() => readPluginIndex(input)).toThrow(PluginSourceError);
    expect(refusal(input)).toMatch(
      /^Plugin index must be an array of entries or an object with a "plugins" array, got /
    );
    expect(refusal(input)).toMatch(new RegExp(fragment));
  });
});

describe('an entry of format 1', () => {
  it('has nothing but what the format asks for', () => {
    expect(normalizePluginIndex(v1(listed()))).toEqual(readListed());
  });

  it('path "." is the repository root', () => {
    expect(normalizePluginIndex(v1(listed({ path: '.' })))[0].source).toEqual({
      type: 'git',
      url: REPO,
      ref: 'v1.2.0',
    });
  });

  it('refuses an entry that is not an object, and says which one', () => {
    for (const raw of [null, 42, 'plugin', ['x'], undefined]) {
      expect(refusal(v1(listed(), raw))).toMatch(/^Index entry #1: expected an object/);
    }
  });

  it('an entry with nothing but a description is refused, as entry #1', () => {
    expect(refusal(v1(listed(), { description: 'nothing' }))).toMatch(/^Index entry #1: "name"/);
  });

  it.each(['version', 'repo', 'path', 'ref'])('needs "%s"', (field) => {
    const entry = listed();
    delete entry[field];
    expect(refusal(v1(entry))).toMatch(
      new RegExp(`^Index entry #0 \\("github"\\): "${field}" is missing`)
    );
    // there, but empty, is not given either
    for (const value of ['', '   ']) {
      expect(refusal(v1(listed({ [field]: value })))).toMatch(
        new RegExp(`^Index entry #0.*"${field}"`)
      );
    }
    expect(refusal(v1(listed({ [field]: null })))).toMatch(
      new RegExp(`^Index entry #0 \\("github"\\): "${field}" is missing`)
    );
  });

  it.each([
    [undefined],
    [null],
    [42],
    [''],
    ['-github'],
    ['github-'],
    ['GitHub'],
    ['github/plugin'],
    ['@acme/github'],
    ['github.plugin'],
    ['a'.repeat(65)],
  ])('refuses the name %j', (name) => {
    expect(refusal(v1(listed({ name })))).toBe(
      'Index entry #0: "name" must be the plugin\'s own name: lower case letters, digits and "-", ' +
        `starting and ending with a letter or a digit, at most 64 characters, got ${JSON.stringify(name)}`
    );
  });

  it('accepts the longest name, and digits to start and to end', () => {
    const names = ['a'.repeat(64), '7zip', 'a-b-c', 'a1'];
    expect(
      normalizePluginIndex(
        v1(...names.map((name) => listed({ name, path: `plugins/${name}` })))
      ).map((entry) => entry.name)
    ).toEqual(names);
  });

  it.each([
    ['/plugins/github'],
    ['plugins//github'],
    ['plugins/../github'],
    ['plugins/./github'],
    ['plugins/..github'],
    ['plugins/github/'],
    ['plugins\\github'],
    ['plugins/gi\tthub'],
  ])('refuses the path %j', (path) => {
    expect(refusal(v1(listed({ path })))).toBe(
      'Index entry #0 ("github"): "path" must be a path from the repository\'s root: "/" between ' +
        `folders, no leading "/", no "." or ".." in it, got ${JSON.stringify(path)}`
    );
  });

  it.each([
    ['owner/repo'],
    ['/srv/plugins'],
    ['file:///srv/plugins'],
    ['http://git.example.com/acme/plugins'],
    ['git://git.example.com/acme/plugins'],
    ['git+https://git.example.com/acme/plugins'],
    ['git+ssh://git.example.com/acme/plugins'],
  ])('refuses the repo %j', (repo) => {
    expect(refusal(v1(listed({ repo })))).toBe(
      'Index entry #0 ("github"): "repo" must be a full git address — https://host/owner/repo, ' +
        `git@host:owner/repo or ssh://host/owner/repo — got ${JSON.stringify(repo)}`
    );
  });

  it.each([
    'https://git.example.com/acme/plugins',
    'https://git.example.com/acme/plugins.git',
    'git@git.example.com:acme/plugins',
    'git@git.example.com:acme/plugins.git',
    'ssh://git@git.example.com/acme/plugins',
    'ssh://git@git.example.com/acme/plugins.git',
  ])('accepts the repo %j', (repo) => {
    expect(normalizePluginIndex(v1(listed({ repo })))[0].source.url).toBe(repo);
  });

  it('a ref is a tag, a branch or a commit', () => {
    for (const ref of ['v1.2.0', 'main', HEAD, 'release/1.2']) {
      expect(normalizePluginIndex(v1(listed({ ref })))[0].source.ref).toBe(ref);
    }
    for (const ref of ['-x', 'v'.repeat(201), 42, true]) {
      expect(refusal(v1(listed({ ref })))).toMatch(/^Index entry #0.*"ref"/);
    }
    expect(refusal(v1(listed({ ref: '--upload-pack=evil' })))).toMatch(
      /"ref" must not start with "-"/
    );
    expect(refusal(v1(listed({ ref: 'v'.repeat(201) })))).toMatch(/"ref" is longer than 200/);
  });

  it('commit is the commit the plugin must be at — not another word for ref', () => {
    const [entry] = normalizePluginIndex(v1(listed({ commit: HEAD })));

    expect(entry.commit).toBe(HEAD);
    expect(entry.source.ref).toBe('v1.2.0');
    expect('commit' in normalizePluginIndex(v1(listed()))[0]).toBe(false);
  });

  it('a commit that is not a full commit id is refused', () => {
    for (const commit of [
      'abc',
      HEAD.slice(0, 7),
      HEAD.toUpperCase(),
      `${HEAD}0`,
      OTHER.slice(1),
      42,
    ]) {
      expect(refusal(v1(listed({ commit })))).toMatch(
        /^Index entry #0 \("github"\): "commit" must be/
      );
    }
  });

  it('format 1 lists git repositories: a package or a tarball is installed directly', () => {
    const missing = (name: string): string =>
      `Index entry #0 ("${name}"): "repo" is missing: the git repository the plugin is in, as a full git address`;
    expect(refusal(v1({ name: 'tools', version: '1.0.0', npm: '@acme/tools' }))).toBe(
      missing('tools')
    );
    expect(
      refusal(v1({ name: 'tools', version: '1.0.0', url: 'https://example.com/tools.tgz' }))
    ).toBe(missing('tools'));
  });

  it('the fields have one spelling', () => {
    const { repo, ...withoutRepo } = listed();
    expect(refusal(v1({ ...withoutRepo, repository: repo }))).toMatch(/"repo" is missing/);
    const { path, ...withoutPath } = listed();
    expect(refusal(v1({ ...withoutPath, subdir: path }))).toMatch(/"path" is missing/);
    const { ref, ...withoutRef } = listed();
    for (const alias of ['branch', 'tag']) {
      expect(refusal(v1({ ...withoutRef, [alias]: ref }))).toMatch(/"ref" is missing/);
    }
  });

  it('refuses a field of the wrong type, and names the field', () => {
    const nonEmpty = ['version', 'commit'];
    for (const [field, value] of [
      ['version', 42],
      ['version', {}],
      ['version', []],
      ['version', true],
      ['commit', false],
      ['commit', {}],
      ['description', 42],
      ['description', ['a']],
      ['description', false],
    ] as const) {
      expect(refusal(v1(listed({ [field]: value })))).toBe(
        `Index entry #0 ("github"): "${field}" must be a ${nonEmpty.includes(field) ? 'non-empty ' : ''}string, got ${JSON.stringify(value)}`
      );
    }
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

  it('permissions are a list of those words, or nothing', () => {
    expect(refusal(v1(listed({ permissions: 'network' })))).toBe(
      'Index entry #0 ("github"): "permissions" must be a list of capability words, got "network"'
    );
    for (const permissions of [['network', 42], ['network', null], [['cookies']]]) {
      expect(refusal(v1(listed({ permissions })))).toMatch(
        /^Index entry #0 \("github"\): "permissions" has .*; the access report knows: /
      );
    }
    for (const permissions of [[], null]) {
      expect('permissions' in normalizePluginIndex(v1(listed({ permissions })))[0]).toBe(false);
    }
    expect(
      normalizePluginIndex(v1(listed({ permissions: ['network', 'cookies'] })))[0].permissions
    ).toEqual(['network', 'cookies']);
  });

  it('reviewed is true, or not said', () => {
    expect(normalizePluginIndex(v1(listed({ reviewed: true })))[0].reviewed).toBe(true);
    for (const value of [false, null]) {
      expect('reviewed' in normalizePluginIndex(v1(listed({ reviewed: value })))[0]).toBe(false);
    }
    for (const value of ['yes', 'true', 1, {}]) {
      expect(refusal(v1(listed({ reviewed: value })))).toBe(
        `Index entry #0 ("github"): "reviewed" must be true or false, got ${JSON.stringify(value)}`
      );
    }
  });

  it('homepage and site are http or https addresses', () => {
    for (const field of ['homepage', 'site']) {
      for (const value of [
        'github.com/acme/plugins',
        'ftp://example.com',
        'javascript:alert(1)',
        42,
      ]) {
        expect(refusal(v1(listed({ [field]: value })))).toBe(
          `Index entry #0 ("github"): "${field}" must be an http:// or https:// address, got ${JSON.stringify(value)}`
        );
      }
      for (const value of [
        'https://github.com/acme/plugins/tree/main/plugins/github',
        'http://example.com',
      ]) {
        expect(normalizePluginIndex(v1(listed({ [field]: value })))[0].extra?.[field]).toBe(value);
      }
      // not said at all, and said as null: nothing is checked, and the null is the product's to see
      expect(normalizePluginIndex(v1(listed()))[0].extra).toBeUndefined();
      expect(normalizePluginIndex(v1(listed({ [field]: null })))[0].extra).toEqual({
        [field]: null,
      });
    }
  });

  it('deprecated needs a message, and replacedBy another name of the index', () => {
    expect(refusal(v1(listed({ deprecated: true })))).toMatch(
      /^Index entry #0 \("github"\): "deprecated" must be an object/
    );
    expect(refusal(v1(listed({ deprecated: { replacedBy: 'hub' } })))).toMatch(
      /^Index entry #0 \("github"\): "deprecated.message" must be/
    );
    expect(refusal(v1(listed({ deprecated: { message: 'x', replacedBy: 'hub' } })))).toMatch(
      /"github" is deprecated in favour of "hub", which the index does not list/
    );
    expect(refusal(v1(listed({ deprecated: { message: 'x', replacedBy: 'github' } })))).toMatch(
      /in favour of itself/
    );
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

  it('the fields this framework does not read are kept for the product', () => {
    const product = {
      author: 'ada',
      license: 'MIT',
      homepage: 'https://github.com/acme/plugins',
      site: 'https://github.com',
      commands: ['push', 'draft'],
      keywords: ['git', 'commits'],
      requiresLogin: true,
      dependencies: ['@acme/plugin-kit'],
      minProduct: '1.44.0',
    };
    const [entry] = normalizePluginIndex(v1(listed(product)));

    expect(entry.extra).toEqual(product);
    expect(normalizePluginIndex(v1(listed()))[0].extra).toBeUndefined();
  });
});

describe('across the index', () => {
  it('a bad entry refuses the whole index, and is named by number and field', () => {
    expect(
      refusal(v1(listed(), listed({ name: 'hub', path: 'plugins/hub', ref: '--upload-pack=evil' })))
    ).toMatch(/^Index entry #1 \("hub"\): "ref" must not start with "-"/);
  });

  it('a name twice is refused, and so is one directory for two names', () => {
    expect(refusal(v1(listed(), listed({ path: 'plugins/github-2' })))).toBe(
      'Index entries #0 and #1 are both named "github".'
    );
    expect(refusal(v1(listed(), listed({ name: 'hub', ref: 'main' })))).toMatch(
      /#0 and #1 both point at .*acme\/plugins at plugins\/github, as "github" and "hub"\.$/
    );
  });

  it('a directory is one directory however its repository is spelled', () => {
    const spellings = [
      'https://git.example.com/acme/plugins.git',
      'git@git.example.com:acme/plugins',
      'git@git.example.com:acme/plugins.git',
      'ssh://git@git.example.com/acme/plugins',
      'HTTPS://GIT.EXAMPLE.COM/acme/plugins',
    ];
    for (const repo of spellings) {
      expect(refusal(v1(listed(), listed({ name: 'hub', repo })))).toMatch(
        /#0 and #1 both point at .*acme\/plugins at plugins\/github/
      );
    }
    // another directory of the same repository, and the same path in another one
    expect(
      normalizePluginIndex(
        v1(listed(), listed({ name: 'hub', repo: spellings[0], path: 'plugins/hub' }))
      )
    ).toHaveLength(2);
    expect(
      normalizePluginIndex(
        v1(listed(), listed({ name: 'hub', repo: 'https://git.example.com/other/plugins' }))
      )
    ).toHaveLength(2);
  });

  it('a bare array is held to the same rules', () => {
    expect(refusal([{ name: 'github', repo: REPO, ref: 'v1.2.0' }])).toMatch(
      /^Index entry #0 \("github"\): "version" is missing/
    );
    expect(refusal([listed(), listed()])).toBe('Index entries #0 and #1 are both named "github".');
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

  // the same plugin as above, under a name of its own, in a file that holds an array
  const zeta = (): Record<string, unknown> => ({ ...listed(), name: 'zeta', version: '1.0.0' });
  const readZeta = (): PluginIndexEntry[] => [
    {
      name: 'zeta',
      version: '1.0.0',
      source: { type: 'git', url: REPO, subdir: 'plugins/github', ref: 'v1.2.0' },
    },
  ];

  it('reads a file holding the object form', async () => {
    const file = writeFile('object.json', JSON.stringify(v1(listed())));
    expect(await loadPluginIndex(file)).toEqual(readListed());
  });

  it('reads a file holding a bare array', async () => {
    const file = writeFile('array.json', JSON.stringify([zeta()]));
    expect(await loadPluginIndex(file)).toEqual(readZeta());
  });

  it('reads a file:// URL', async () => {
    const file = writeFile('url.json', JSON.stringify([zeta()]));
    expect(await loadPluginIndex(pathToFileURL(file).href)).toEqual(readZeta());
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
    const notAnIndex = writeFile('shape.json', JSON.stringify({ plugins: 42 }));
    await expect(loadPluginIndex(notAnIndex)).rejects.toBeInstanceOf(PluginSourceError);
    const undeclared = writeFile('undeclared.json', JSON.stringify({ plugins: [listed()] }));
    await expect(loadPluginIndex(undeclared)).rejects.toBeInstanceOf(PluginSourceError);
    const bad = writeFile('bad.json', JSON.stringify(v1(listed({ ref: '-x' }))));
    await expect(loadPluginIndex(bad)).rejects.toBeInstanceOf(PluginSourceError);
  });

  it('reads an object or an array given directly', async () => {
    expect(await loadPluginIndex([listed()])).toEqual(readListed());
    expect(await loadPluginIndex(v1(listed()))).toEqual(readListed());
  });

  it('throws PluginSourceError for 42, an empty string and null', async () => {
    for (const input of [42, null, '']) {
      await expect(loadPluginIndex(input as 42)).rejects.toBeInstanceOf(PluginSourceError);
    }
  });

  describe('over http', () => {
    let server: http.Server;
    let base: string;

    beforeAll(async () => {
      server = http.createServer((req, res) => {
        if (req.url === '/index.json') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(v1(listed())));
        } else if (req.url === '/array.json') {
          res.writeHead(200);
          res.end(JSON.stringify([zeta()]));
        } else if (req.url === '/broken.json') {
          res.writeHead(200);
          res.end('[not json');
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
      expect(await loadPluginIndex(`${base}/index.json`)).toEqual(readListed());
      expect(await loadPluginIndex(`${base}/array.json`)).toEqual(readZeta());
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
      const fetch = vi.fn(async () => new Response(JSON.stringify(v1(listed()))));
      const entries = await loadPluginIndex('https://example.com/index.json', { fetch });
      expect(entries).toEqual(readListed());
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

describe('loadPluginIndexDocument', () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = mkdtempSync(join(os.tmpdir(), 'plugin-index-document-'));
  });

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('gives the whole index as read, updated included', async () => {
    const file = join(tempDir, 'index.json');
    writeFileSync(file, JSON.stringify(v1(listed())));

    const document = await loadPluginIndexDocument(file);
    expect(document).toEqual({ version: 1, updated: UPDATED, plugins: readListed() });
    // what loadPluginIndex gives is the plugins of it
    expect(await loadPluginIndex(file)).toEqual(document.plugins);
  });

  it('a bare array has no updated to give', async () => {
    expect(await loadPluginIndexDocument([listed()])).toEqual({
      version: 1,
      plugins: readListed(),
    });
  });

  it('fetches with the fetch it is given', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(v1(listed()))));
    const document = await loadPluginIndexDocument('https://example.com/index.json', { fetch });
    expect(document.updated).toBe(UPDATED);
    expect(document.plugins).toEqual(readListed());
    expect(fetch.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('is refused like the plugins are', async () => {
    await expect(loadPluginIndexDocument({ plugins: [listed()] })).rejects.toBeInstanceOf(
      PluginSourceError
    );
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
      { name: 'dup', version: '1', source: at('dup') },
      { name: 'dup', version: '2', source: at('dup') },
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
      'alpha@1.0.0  Alpha plugin',
      'Beta@0.9.0  Captures SCREENSHOTS',
      'gamma@2.3.4',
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
    expect(formatPluginIndex([{ name: 'x', version: '2.0.0', source: at('x') }])).toBe(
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
