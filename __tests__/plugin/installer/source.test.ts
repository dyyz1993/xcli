import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'node:path';

/**
 * `os.homedir()` is pinned: the home directory of the machine running the
 * tests must not leak into what is expected. The module namespace of a built
 * in module cannot be spied on, so the module is mocked as a whole.
 */
const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }));
vi.mock('node:os', () => ({ default: { homedir: homedirMock }, homedir: homedirMock }));
import {
  NPM_PACKAGE_NAME_PATTERN,
  NPM_VERSION_CHARS,
  describePluginSource,
  normalizePluginSource,
  parsePluginSource,
  pluginNameFromPackageName,
  stripNpmVersion,
  validateSubdir,
} from '../../../src/plugin/installer/source.js';
import { PluginSourceError } from '../../../src/plugin/installer/errors.js';
import { describeGitUrlForms } from '../../../src/plugin/installer/exec.js';

const HOME = '/home/demo-user';
const CWD = process.cwd();

/** A directory that "exists" as far as the parser is concerned. */
const PRESENT = new Set(['my-plugin', 'acme/old-plugin', 'scanned']);

beforeEach(() => {
  homedirMock.mockReturnValue(HOME);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const exists = (p: string): boolean => PRESENT.has(p);

function fail(input: unknown, options: Record<string, unknown> = {}): PluginSourceError {
  try {
    parsePluginSource(input as string, options);
  } catch (error) {
    expect(error).toBeInstanceOf(PluginSourceError);
    return error as PluginSourceError;
  }
  throw new Error(`expected ${JSON.stringify(input)} to be rejected`);
}

function failNormalize(source: unknown): PluginSourceError {
  try {
    normalizePluginSource(source as never);
  } catch (error) {
    expect(error).toBeInstanceOf(PluginSourceError);
    return error as PluginSourceError;
  }
  throw new Error(`expected ${JSON.stringify(source)} to be rejected`);
}

const p = (rel: string): string => path.resolve(CWD, rel);

describe('parsePluginSource: local', () => {
  it.each([
    ['./x', { type: 'local', dir: p('./x') }],
    ['../x', { type: 'local', dir: p('../x') }],
    ['/abs/x', { type: 'local', dir: '/abs/x' }],
    ['~/x', { type: 'local', dir: '/home/demo-user/x' }],
    ['~', { type: 'local', dir: '/home/demo-user' }],
    ['file:///abs/x', { type: 'local', dir: '/abs/x' }],
    ['local:./x', { type: 'local', dir: p('./x') }],
    ['local:/abs/x', { type: 'local', dir: '/abs/x' }],
    ['local:~/x', { type: 'local', dir: '/home/demo-user/x' }],
    ['local:x', { type: 'local', dir: p('x') }],
    ['  ./x  ', { type: 'local', dir: p('./x') }],
    ['./-name', { type: 'local', dir: p('./-name') }],
  ])('%j → %j', (input, expected) => {
    expect(parsePluginSource(input)).toEqual(expected);
  });

  it.each([['local:'], ['local:   '], ['file://'], ['file://relative-thing']])(
    'rejects %j',
    (input) => {
      expect(fail(input).message).toMatch(/directory|file:\/\//);
    }
  );

  it('expands ~ against os.homedir() at call time, not the real home', () => {
    expect(parsePluginSource('~/x')).toEqual({ type: 'local', dir: `${HOME}/x` });
    expect(parsePluginSource('local:~/x')).toEqual({ type: 'local', dir: `${HOME}/x` });
  });
});

describe('parsePluginSource: npm', () => {
  it.each([
    ['pkg', { type: 'npm', spec: 'pkg' }],
    ['@scope/pkg', { type: 'npm', spec: '@scope/pkg' }],
    ['pkg@1.2.3', { type: 'npm', spec: 'pkg@1.2.3' }],
    ['pkg@^2.0.0', { type: 'npm', spec: 'pkg@^2.0.0' }],
    ['pkg@next', { type: 'npm', spec: 'pkg@next' }],
    ['@scope/pkg@1', { type: 'npm', spec: '@scope/pkg@1' }],
    ['pkg@2', { type: 'npm', spec: 'pkg@2' }],
    ['npm:pkg@1', { type: 'npm', spec: 'pkg@1' }],
    ['npm:@scope/pkg', { type: 'npm', spec: '@scope/pkg' }],
    ['npm:pkg@1#sub/dir', { type: 'npm', spec: 'pkg@1', subdir: 'sub/dir' }],
  ])('%j → %j', (input, expected) => {
    expect(parsePluginSource(input)).toEqual(expected);
  });

  it.each([['Pkg'], ['pkg name'], ['pkg@1 || 2'], ['pkg@'], ['npm:'], ['npm:#sub']])(
    'rejects %j',
    (input) => {
      expect(fail(input).message.length).toBeGreaterThan(10);
    }
  );

  it('a bare name is an npm package even when a directory of that name is here', () => {
    // `my-plugin/` is in the current directory as far as `exists` knows.
    expect(parsePluginSource('my-plugin', { exists })).toEqual({ type: 'npm', spec: 'my-plugin' });
    // the directory is had with ./
    expect(parsePluginSource('./my-plugin', { exists })).toEqual({
      type: 'local',
      dir: p('./my-plugin'),
    });
  });

  it('a relative path with a slash that exists on this machine is a local directory', () => {
    expect(parsePluginSource('acme/old-plugin', { exists })).toEqual({
      type: 'local',
      dir: p('acme/old-plugin'),
    });
  });

  it('does not look at the file system for anything else', () => {
    const spy = vi.fn(() => true);
    parsePluginSource('pkg@1', { exists: spy });
    parsePluginSource('https://example.com/foo.tgz', { exists: spy });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('parsePluginSource: git', () => {
  const GH = 'https://github.com/acme/plugins';
  it.each([
    ['github:acme/plugins', { type: 'git', url: GH }],
    ['github:acme/plugins@v1', { type: 'git', url: GH, ref: 'v1' }],
    ['github:acme/plugins/sub/dir', { type: 'git', url: GH, subdir: 'sub/dir' }],
    [
      'github:acme/plugins/packages/foo@v1.0.0',
      { type: 'git', url: GH, subdir: 'packages/foo', ref: 'v1.0.0' },
    ],
    ['github:acme/plugins@refs/heads/main', { type: 'git', url: GH, ref: 'refs/heads/main' }],
    ['github:acme/plugins.git', { type: 'git', url: `${GH}.git` }],
    ['github.com/acme/plugins', { type: 'git', url: GH }],
    ['github.com/acme/plugins.git', { type: 'git', url: `${GH}.git` }],
    ['github.com/acme/plugins#v1', { type: 'git', url: GH, ref: 'v1' }],
    ['https://github.com/acme/plugins', { type: 'git', url: GH }],
    ['https://github.com/acme/plugins.git', { type: 'git', url: `${GH}.git` }],
    ['https://github.com/acme/plugins/tree/v1.0.0', { type: 'git', url: GH, ref: 'v1.0.0' }],
    [
      'https://github.com/acme/plugins/tree/v1.0.0/packages/foo',
      { type: 'git', url: GH, ref: 'v1.0.0', subdir: 'packages/foo' },
    ],
    ['https://github.com/acme/plugins#v1', { type: 'git', url: GH, ref: 'v1' }],
    [
      'https://github.com/acme/plugins#v1:packages/foo',
      { type: 'git', url: GH, ref: 'v1', subdir: 'packages/foo' },
    ],
    [
      'https://github.com/acme/plugins#:packages/foo',
      { type: 'git', url: GH, subdir: 'packages/foo' },
    ],
    ['https://gitlab.com/acme/plugins', { type: 'git', url: 'https://gitlab.com/acme/plugins' }],
    [
      'https://bitbucket.org/acme/plugins',
      { type: 'git', url: 'https://bitbucket.org/acme/plugins' },
    ],
    ['https://gitee.com/acme/plugins', { type: 'git', url: 'https://gitee.com/acme/plugins' }],
    [
      'https://git.example.com/acme/plugins.git',
      { type: 'git', url: 'https://git.example.com/acme/plugins.git' },
    ],
    [
      'https://git.example.com/acme/plugins.git#v2:sub',
      { type: 'git', url: 'https://git.example.com/acme/plugins.git', ref: 'v2', subdir: 'sub' },
    ],
    [
      'git+https://git.example.com/acme/plugins.git',
      { type: 'git', url: 'git+https://git.example.com/acme/plugins.git' },
    ],
    [
      'git+ssh://git.example.com/acme/plugins.git',
      { type: 'git', url: 'git+ssh://git.example.com/acme/plugins.git' },
    ],
    [
      'ssh://git.example.com/acme/plugins.git',
      { type: 'git', url: 'ssh://git.example.com/acme/plugins.git' },
    ],
    [
      'git://git.example.com/acme/plugins.git',
      { type: 'git', url: 'git://git.example.com/acme/plugins.git' },
    ],
    [
      'git@git.example.com:acme/plugins.git',
      { type: 'git', url: 'git@git.example.com:acme/plugins.git' },
    ],
    [
      'git@git.example.com:acme/plugins.git#main',
      { type: 'git', url: 'git@git.example.com:acme/plugins.git', ref: 'main' },
    ],
  ])('%j', (input, expected) => {
    expect(parsePluginSource(input)).toEqual(expected);
  });

  it.each([
    ['github:'],
    ['github:acme'],
    ['github:acme/plugins:sub'],
    ['github:acme/plu gins'],
    ['github.com/acme/plugins@v1'],
    ['https://github.com/acme/plugins/tree/'],
    ['https://github.com/acme/plugins/tree/v1#v2'],
    ['https://github.com/acme/plugins#v1:a//b'],
    ['git@'],
    ['ssh://'],
  ])('rejects %j', (input) => {
    expect(fail(input).message.length).toBeGreaterThan(10);
  });

  it.each([
    ['/abs/repo.git', '/abs/repo.git'],
    ['./repo.git', p('./repo.git')],
    ['file:///abs/repo.git', '/abs/repo.git'],
  ])('%j is a local directory, not a git remote', (input, dir) => {
    expect(parsePluginSource(input, { exists: () => false })).toEqual({ type: 'local', dir });
  });

  it('plain http with a .git suffix is not a git remote either', () => {
    const error = fail('http://git.example.com/acme/plugins.git');
    expect(error.message).toMatch(/https/);
    expect(error.message).toMatch(/insecure/);
  });
});

describe('parsePluginSource: url', () => {
  it.each([
    ['https://example.com/foo.tgz'],
    ['https://example.com/foo.tar.gz'],
    ['https://example.com/foo.tar'],
    ['https://example.com/foo.js'],
    ['https://example.com/foo.cjs'],
    ['https://example.com/foo.mjs'],
    ['https://example.com/foo.ts'],
    ['https://example.com/foo.tgz?download=1'],
    ['http://localhost:8080/foo.tgz'],
    ['http://127.0.0.1:8080/foo.tgz'],
    ['http://[::1]:8080/foo.tgz'],
    ['url:https://example.com/odd-thing'],
    ['url:https://example.com/a/b'],
  ])('%j', (input) => {
    const address = input.replace(/^url:/, '');
    expect(parsePluginSource(input)).toEqual({ type: 'url', url: address });
  });

  it.each(['https://example.com/download', 'http://example.com/odd-thing'])(
    'refuses %j: no known extension',
    (input) => {
      const message = fail(input, { exists: () => false }).message;
      expect(message).toMatch(/https/);
      expect(message).toMatch(input.startsWith('http://') ? /insecure/ : /url:/);
    }
  );

  it.each(['http://example.com/foo.tgz', 'url:http://example.com/foo.tgz'])(
    'rejects %j',
    (input) => {
      const error = fail(input);
      expect(error.message).toMatch(/https/);
      expect(error.message).toMatch(/insecure/);
    }
  );

  it.each(['url:ftp://example.com/foo.tgz', 'url:example.com/foo.tgz', 'url:https://', 'url:'])(
    'rejects %j',
    (input) => {
      expect(fail(input).message.length).toBeGreaterThan(10);
    }
  );
});

describe('parsePluginSource: an archive address on a known git host', () => {
  const ARCHIVES = [
    // the repository's archive, as its web interface offers it
    'https://github.com/acme/greet/archive/refs/tags/v1.0.0.tar.gz',
    // a file attached to a release
    'https://github.com/acme/greet/releases/download/v1.0.0/greet-1.0.0.tgz',
    // what the first one redirects to: the format sits in the middle of the path
    'https://codeload.github.com/acme/greet/tar.gz/refs/tags/v1.0.0',
    // the same on a host that is not the largest one
    'https://gitlab.com/acme/greet/-/archive/v1.0.0/greet-v1.0.0.tar.gz',
    'https://bitbucket.org/acme/greet/downloads/greet.tar',
    'https://github.com/acme/greet/archive/refs/heads/main.tar.gz?download=1',
  ];

  it.each(ARCHIVES)('%j is a url source', (input) => {
    expect(parsePluginSource(input)).toEqual({ type: 'url', url: input });
    // and unchanged with the prefix written out
    expect(parsePluginSource(`url:${input}`)).toEqual({ type: 'url', url: input });
  });

  it.each(ARCHIVES)('the git shape does not get %j', (input) => {
    expect(parsePluginSource(input)).not.toMatchObject({ type: 'git' });
  });

  it.each(['https://example.com/acme/greet/archive/v1.0.0.tar.gz'])(
    'an archive on any other host is a url source as before, %j',
    (input) => {
      expect(parsePluginSource(input)).toEqual({ type: 'url', url: input });
    }
  );

  it('the git shape still wins on a known host when the ending is a plugin file', () => {
    // `blob/<ref>/index.js` is a web page, not the file: it takes `url:` in front
    const page = 'https://github.com/acme/greet/blob/v1.0.0/index.js';
    expect(parsePluginSource(page)).toEqual({
      type: 'git',
      url: 'https://github.com/acme/greet/blob/v1.0.0/index.js',
    });
    expect(parsePluginSource(`url:${page}`)).toEqual({ type: 'url', url: page });
    const file = 'https://github.com/acme/greet/index.mjs';
    expect(parsePluginSource(file)).toEqual({
      type: 'git',
      url: 'https://github.com/acme/greet/index.mjs',
    });
    expect(parsePluginSource(`url:${file}`)).toEqual({ type: 'url', url: file });
  });

  it('a repository on a known host is a git remote as before', () => {
    expect(parsePluginSource('github:acme/greet')).toEqual({
      type: 'git',
      url: 'https://github.com/acme/greet',
    });
    expect(parsePluginSource('github.com/acme/greet#v1')).toEqual({
      type: 'git',
      url: 'https://github.com/acme/greet',
      ref: 'v1',
    });
    expect(parsePluginSource('https://github.com/acme/greet/tree/v1.0.0/packages/greet')).toEqual({
      type: 'git',
      url: 'https://github.com/acme/greet',
      ref: 'v1.0.0',
      subdir: 'packages/greet',
    });
    expect(parsePluginSource('https://github.com/acme/greet.git')).toEqual({
      type: 'git',
      url: 'https://github.com/acme/greet.git',
    });
    // a repository of a name that merely starts like an archive keyword
    expect(parsePluginSource('https://github.com/acme/archive')).toEqual({
      type: 'git',
      url: 'https://github.com/acme/archive',
    });
    expect(parsePluginSource('https://github.com/acme/greet/releases')).toEqual({
      type: 'git',
      url: 'https://github.com/acme/greet/releases',
    });
  });

  it.each([
    'https://codeload.github.com/acme/greet/zip/refs/tags/v1.0.0',
    'url:https://codeload.github.com/acme/greet/zip/refs/tags/v1.0.0',
  ])('refuses the .zip of %j and says so', (input) => {
    const error = fail(input);
    expect(error.message).toMatch(/\.zip/);
    expect(error.message).toMatch(/tar\.gz/);
    expect(error.message).not.toMatch(/not a plugin source this recognizes/);
  });

  it.each([
    // nothing after the format
    'https://codeload.github.com/acme/greet/tar.gz/',
    // the host, with something else than an archive address
    'https://codeload.github.com/acme/greet',
    'https://codeload.github.com.example.com/acme/greet/tar.gz/v1',
    'http://codeload.github.com/acme/greet/tar.gz/v1',
  ])('is still not a plugin source: %j', (input) => {
    expect(fail(input).message.length).toBeGreaterThan(10);
  });
});

describe('parsePluginSource: index and custom kinds', () => {
  it.each([
    ['index:https://example.com/plugins.json#demo', 'https://example.com/plugins.json'],
    ['index:/abs/plugins.json#demo', '/abs/plugins.json'],
    ['index:./plugins.json#demo', p('plugins.json')],
    ['index:~/plugins.json#demo', `${HOME}/plugins.json`],
  ])('%j', (input, index) => {
    expect(parsePluginSource(input)).toEqual({ type: 'index', index, name: 'demo' });
  });

  it.each([['index:'], ['index:https://example.com/plugins.json'], ['index:#demo']])(
    'rejects %j',
    (input) => {
      expect(fail(input).message).toMatch(/index/);
    }
  );

  it('a registered kind takes the rest as its value', () => {
    expect(parsePluginSource('market:demo', { customKinds: ['market'] })).toEqual({
      type: 'market',
      value: 'demo',
    });
    expect(
      parsePluginSource('market:https://example.com/x#y', { customKinds: ['market'] })
    ).toEqual({
      type: 'market',
      value: 'https://example.com/x#y',
    });
    expect(parsePluginSource('market:', { customKinds: ['market'] })).toEqual({
      type: 'market',
      value: '',
    });
  });

  it('a kind that is not registered is refused, and the message names the kinds there are', () => {
    const error = fail('storage:demo', { customKinds: ['market'] });
    expect(error.message).toContain('"storage"');
    expect(error.message).toContain('git, npm, local, url, index, market');
    expect(error.message).not.toContain('"storage" is');
    expect(error.message).toMatch(/unknown source kind "storage"/);
  });

  it.each(['storage:demo', 'D01:xyz', 'a_b:c', '1abc:x'])(
    'rejects an unregistered or malformed kind in %j',
    (input) => {
      expect(fail(input).message.length).toBeGreaterThan(10);
    }
  );
});

describe('parsePluginSource: every input', () => {
  it.each([
    [''],
    ['   '],
    ['\t\n'],
    ['pkg\n\rx'],
    ['a\u0000b'],
    ['a\u007fb'],
    ['-x'],
    ['--force'],
    [' -x'],
  ])('rejects %j', (input) => {
    expect(fail(input).message.length).toBeGreaterThan(10);
  });

  it.each([['nonsense!'], ['gibberish path'], ['ftp://example.com/foo'], ['https://']])(
    'says what is accepted for %j',
    (input) => {
      const message = fail(input, { exists: () => false }).message;
      expect(message).toContain('./dir');
      expect(message).toContain('github:owner/repo');
      expect(message).toContain('index:<url or file>#<name>');
    }
  );

  it('refuses a non-string', () => {
    expect(fail(null as unknown).message).toMatch(/string/);
  });
});

describe('parsePluginSource: order of the kinds', () => {
  it('the url: prefix wins over the git shape', () => {
    expect(parsePluginSource('url:https://example.com/repo.git')).toEqual({
      type: 'url',
      url: 'https://example.com/repo.git',
    });
  });

  it('the path shape wins over the git shape', () => {
    expect(parsePluginSource('./acme/plugins')).toEqual({
      type: 'local',
      dir: p('./acme/plugins'),
    });
  });

  it('the git shape wins over the extension', () => {
    expect(parsePluginSource('https://github.com/acme/repo.js')).toEqual({
      type: 'git',
      url: 'https://github.com/acme/repo.js',
    });
  });

  it('the local: prefix wins over everything', () => {
    expect(parsePluginSource('local:https://example.com/foo.tgz')).toEqual({
      type: 'local',
      dir: p('https:/example.com/foo.tgz'),
    });
  });
});

describe('normalizePluginSource', () => {
  it('returns a new object and leaves the argument as it was', () => {
    const git = { type: 'git' as const, url: ' https://github.com/acme/plugins ', ref: 'v1' };
    const frozen = Object.freeze(git);
    const out = normalizePluginSource(frozen);
    expect(out).not.toBe(git);
    expect(out).toEqual({
      type: 'git',
      url: 'https://github.com/acme/plugins',
      ref: 'v1',
      subdir: undefined,
      name: undefined,
    });
    expect(git).toEqual({ type: 'git', url: ' https://github.com/acme/plugins ', ref: 'v1' });

    const local = Object.freeze({ type: 'local' as const, dir: '~/x' });
    expect(normalizePluginSource(local)).toEqual({
      type: 'local',
      dir: `${HOME}/x`,
      subdir: undefined,
      name: undefined,
    });
    expect(local.dir).toBe('~/x');
  });

  it('flattens nothing: a returned object can be written to without touching the input', () => {
    const input = { type: 'local' as const, dir: './x' };
    const out = normalizePluginSource(input) as { dir: string };
    out.dir = '/elsewhere';
    expect(input.dir).toBe('./x');
  });

  it('expands ~ in a local dir', () => {
    expect(normalizePluginSource({ type: 'local', dir: '~/a/b' })).toMatchObject({
      dir: `${HOME}/a/b`,
    });
  });

  it.each([
    [null],
    ['git'],
    [{ type: '' }],
    [{ type: 42 }],
    [{ type: 'local', dir: '' }],
    [{ type: 'local', dir: '  ' }],
    [{ type: 'local', dir: 5 }],
  ])('rejects %j', (source) => {
    expect(failNormalize(source).message.length).toBeGreaterThan(5);
  });

  describe('common fields', () => {
    it('name goes through validatePluginName', () => {
      expect(
        failNormalize({ type: 'git', url: 'https://github.com/acme/p', name: '@scope/pkg' }).message
      ).toMatch(/Invalid plugin name/);
      expect(
        normalizePluginSource({ type: 'git', url: 'https://github.com/acme/p', name: 'good-name' })
      ).toMatchObject({
        name: 'good-name',
      });
    });

    it('subdir goes through validateSubdir', () => {
      for (const source of [
        { type: 'git' as const, url: 'https://github.com/acme/p', subdir: '../up' },
        { type: 'npm' as const, spec: 'pkg', subdir: '/abs' },
        { type: 'local' as const, dir: '/abs', subdir: 'a\\b' },
        { type: 'url' as const, url: 'https://example.com/a.tgz', subdir: '' },
        { type: 'npm' as const, spec: 'pkg', subdir: 4 },
      ]) {
        expect(() => normalizePluginSource(source)).toThrow(PluginSourceError);
      }
      expect(normalizePluginSource({ type: 'npm', spec: 'pkg', subdir: 'a/b/' })).toMatchObject({
        subdir: 'a/b',
      });
    });
  });

  describe('git', () => {
    const base = { type: 'git' as const, url: 'https://github.com/acme/p' };

    it('the url has to be a git remote', () => {
      for (const url of [
        'file:///abs/repo',
        'http://example.com/r',
        '/abs/repo',
        './repo',
        '-oopsy://x',
        'plain',
      ]) {
        const error = failNormalize({ ...base, url });
        expect(error.message).toContain(describeGitUrlForms());
        expect(error.message).toMatch(/local/);
      }
      expect(normalizePluginSource({ ...base, url: 'git@example.com:acme/p' })).toMatchObject({
        url: 'git@example.com:acme/p',
      });
    });

    it.each([[''], ['a\tb'], ['-x'], ['r'.repeat(257)], [7]])('rejects ref %j', (ref) => {
      expect(failNormalize({ ...base, ref }).message.length).toBeGreaterThan(5);
    });

    it('keeps a good ref', () => {
      expect(normalizePluginSource({ ...base, ref: 'refs/heads/main' })).toMatchObject({
        ref: 'refs/heads/main',
      });
    });
  });

  describe('npm', () => {
    it.each([
      [{ spec: '' }],
      [{ spec: 'a\nb' }],
      [{ spec: '-pkg' }],
      [{ spec: `a${'b'.repeat(512)}` }],
      [{ spec: 'Pkg' }],
      [{ spec: 'pkg name' }],
      [{ spec: '@scope/pkg@' }],
      [{ spec: 'pkg@1 || 2' }],
      [{ spec: 'pkg@1;2' }],
    ])('rejects %j', (patch) => {
      expect(failNormalize({ type: 'npm', ...patch }).message.length).toBeGreaterThan(5);
    });

    it.each(['pkg', '@scope/pkg', 'pkg@^1.0.0', '@scope/pkg@next', 'pkg@2'])(
      'accepts %j',
      (spec) => {
        expect(normalizePluginSource({ type: 'npm', spec })).toMatchObject({ spec });
      }
    );

    it.each([
      'https://registry.example.com/',
      'http://localhost:4873/',
      'http://127.0.0.1:4873/',
      'http://[::1]:4873/',
    ])('accepts registry %j', (registry) => {
      expect(normalizePluginSource({ type: 'npm', spec: 'pkg', registry })).toMatchObject({
        registry,
      });
    });

    it.each(['http://registry.example.com/', 'ftp://x/', 'not a url', ''])(
      'rejects registry %j',
      (registry) => {
        expect(
          failNormalize({ type: 'npm', spec: 'pkg', registry }).message.length
        ).toBeGreaterThan(5);
      }
    );

    it('a registry cannot be talked into plain http with insecure', () => {
      expect(
        failNormalize({
          type: 'npm',
          spec: 'pkg',
          registry: 'http://registry.example.com/',
          insecure: true,
        }).message
      ).toMatch(/https/);
    });
  });

  describe('url', () => {
    it.each([
      'https://example.com/a.tgz',
      'http://localhost/a.tgz',
      'http://127.0.0.1/a.tgz',
      'http://[::1]/a.tgz',
    ])('accepts %j', (url) => {
      expect(normalizePluginSource({ type: 'url', url })).toMatchObject({ url });
    });

    it('plain http away from localhost needs insecure: true', () => {
      const source = { type: 'url' as const, url: 'http://example.com/a.tgz' };
      const error = failNormalize(source);
      expect(error.message).toMatch(/https/);
      expect(error.message).toMatch(/insecure/);
      expect(normalizePluginSource({ ...source, insecure: true })).toMatchObject({
        insecure: true,
      });
    });

    it.each(['not a url', 'ftp://example.com/a.tgz', '', 'a\nb'])('rejects %j', (url) => {
      expect(failNormalize({ type: 'url', url }).message.length).toBeGreaterThan(5);
    });

    it('integrity, when given, is a non-empty string', () => {
      expect(
        normalizePluginSource({ type: 'url', url: 'https://e.com/a', integrity: 'sha512-abc' })
      ).toMatchObject({
        integrity: 'sha512-abc',
      });
      expect(failNormalize({ type: 'url', url: 'https://e.com/a', integrity: '' }).message).toMatch(
        /integrity/
      );
      expect(failNormalize({ type: 'url', url: 'https://e.com/a', integrity: 5 }).message).toMatch(
        /integrity/
      );
    });

    it('insecure, when given, is a boolean', () => {
      expect(
        failNormalize({ type: 'url', url: 'https://e.com/a', insecure: 'yes' }).message
      ).toMatch(/insecure/);
    });
  });

  describe('index and custom', () => {
    it('index: name is a non-empty string', () => {
      expect(
        failNormalize({ type: 'index', index: 'https://e.com/i.json', name: '' }).message
      ).toMatch(/name/);
      expect(
        failNormalize({ type: 'index', index: 'https://e.com/i.json', name: 3 }).message
      ).toMatch(/name/);
    });

    it('index: the index is passed on as it is', () => {
      for (const index of [
        'https://e.com/i.json',
        '/abs/i.json',
        [],
        [{ name: 'demo' }],
        { plugins: [] },
      ]) {
        expect(
          normalizePluginSource({ type: 'index', index: index as never, name: 'demo' })
        ).toEqual({
          type: 'index',
          index,
          name: 'demo',
        });
      }
    });

    it('a custom kind is passed on as it is', () => {
      const source = { type: 'market', value: 'demo', extra: { a: 1 } };
      const out = normalizePluginSource(source);
      expect(out).toEqual(source);
      expect(out).not.toBe(source);
    });
  });

  it('the result survives JSON round trips', () => {
    expect(JSON.parse(JSON.stringify(parsePluginSource('github:acme/p@v1')))).toEqual({
      type: 'git',
      url: 'https://github.com/acme/p',
      ref: 'v1',
    });
  });
});

describe('validateSubdir', () => {
  it.each([
    ['a', 'a'],
    ['a/b/c', 'a/b/c'],
    ['a/b/', 'a/b'],
    ['a/b///', 'a/b'],
    ['a.b_c-d/e', 'a.b_c-d/e'],
    [Array(16).fill('seg').join('/'), Array(16).fill('seg').join('/')],
  ])('%j → %j', (input, expected) => {
    expect(validateSubdir(input)).toBe(expected);
  });

  const reasons: [string, RegExp][] = [
    ['', /empty/],
    ['///', /absolute/],
    ['a\u0000b', /control/],
    ['/abs', /absolute/],
    ['a\\b', /"\\"/],
    ['a/'.repeat(300) + 'x', /longer/],
    [Array(17).fill('s').join('/'), /more than 16/],
    ['a/./b', /"\."/],
    ['a/../b', /"\.\."/],
    ['a//b', /""/],
    ['a b', /"a b"/],
    ['a/b;', /"b;"/],
  ];
  it.each(reasons)('rejects %j because %s', (input, reason) => {
    expect(() => validateSubdir(input)).toThrow(PluginSourceError);
    expect(() => validateSubdir(input)).toThrow(reason);
  });
});

describe('pluginNameFromPackageName and stripNpmVersion', () => {
  it.each([
    ['@acme/foo', 'foo'],
    ['foo', 'foo'],
    ['@a-b.c_d~e/foo.bar', 'foo.bar'],
  ])('pluginNameFromPackageName(%j) → %j', (input, expected) => {
    expect(pluginNameFromPackageName(input)).toBe(expected);
  });

  it.each(['@acme/foo@1', 'foo@1', 'Foo', '', '@scope', '@scope/', 'foo/bar', 'foo bar', 3])(
    'pluginNameFromPackageName rejects %j',
    (input) => {
      expect(() => pluginNameFromPackageName(input as string)).toThrow(PluginSourceError);
    }
  );

  it.each([
    ['@acme/foo@^1', '@acme/foo'],
    ['foo@1.2.3', 'foo'],
    ['pkg', 'pkg'],
    ['@scope/pkg', '@scope/pkg'],
    ['@scope/pkg@next', '@scope/pkg'],
    ['@scope/pkg@1@2', '@scope/pkg'],
  ])('stripNpmVersion(%j) → %j', (input, expected) => {
    expect(stripNpmVersion(input)).toBe(expected);
  });
});

describe('the npm patterns', () => {
  it.each(['pkg', '@scope/pkg', '@a-b.c_d~e/x-y.z_w~', 'p', '-pkg'])(
    'NPM_PACKAGE_NAME_PATTERN accepts %j',
    (name) => {
      expect(NPM_PACKAGE_NAME_PATTERN.test(name)).toBe(true);
    }
  );

  it.each(['Pkg', 'pkg@1', '@scope/pkg@1', '.pkg', 'pkg name', '@Scope/pkg', '', 'a/b/c'])(
    'NPM_PACKAGE_NAME_PATTERN rejects %j',
    (name) => {
      expect(NPM_PACKAGE_NAME_PATTERN.test(name)).toBe(false);
    }
  );

  it.each(['1.2.3', '^2.0.0', 'next', '>=1<2', '~1.1', '1.0.0-beta.1', '*'])(
    'NPM_VERSION_CHARS accepts %j',
    (version) => {
      expect(NPM_VERSION_CHARS.test(version)).toBe(true);
    }
  );

  it.each(['1 || 2', '1.2.3 beta', '', 'v1;rm'])('NPM_VERSION_CHARS rejects %j', (version) => {
    expect(NPM_VERSION_CHARS.test(version)).toBe(false);
  });
});

describe('describePluginSource', () => {
  it.each([
    [
      {
        type: 'git',
        url: 'https://github.com/acme/plugins',
        ref: 'v1.0.0',
        subdir: 'packages/foo',
      },
      'git https://github.com/acme/plugins@v1.0.0 (packages/foo)',
    ],
    [
      { type: 'git', url: 'https://github.com/acme/plugins' },
      'git https://github.com/acme/plugins',
    ],
    [
      { type: 'git', url: 'https://github.com/acme/plugins', subdir: 'packages/foo' },
      'git https://github.com/acme/plugins (packages/foo)',
    ],
    [{ type: 'npm', spec: '@acme/foo@^1' }, 'npm @acme/foo@^1'],
    [{ type: 'npm', spec: 'pkg@1', subdir: 'sub' }, 'npm pkg@1 (sub)'],
    [{ type: 'local', dir: '/abs/dir' }, 'local /abs/dir'],
    [{ type: 'url', url: 'https://example.com/foo.tgz' }, 'url https://example.com/foo.tgz'],
    [{ type: 'index', index: 'https://example.com/i.json', name: 'demo' }, 'index demo'],
    [{ type: 'market', value: 'demo' }, 'market demo'],
    [{ type: 'market' }, 'market'],
  ])('%j → %s', (source, expected) => {
    expect(describePluginSource(source as never)).toBe(expected);
  });
});

describe('built-in names in customKinds', () => {
  // The installer hands the parser every kind it knows, built-ins included.
  const kinds = ['git', 'npm', 'local', 'url', 'index', 'mirror'];

  it('a git:// address is a git remote, not a kind called "git"', () => {
    expect(
      parsePluginSource('git://git.example.com/acme/plugins.git', { customKinds: kinds })
    ).toEqual({ type: 'git', url: 'git://git.example.com/acme/plugins.git' });
  });

  it('a product\u2019s kind is still taken as such', () => {
    expect(parsePluginSource('mirror:acme/tools', { customKinds: kinds })).toEqual({
      type: 'mirror',
      value: 'acme/tools',
    });
  });
});
