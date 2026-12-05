import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  acquireGit,
  classifyGitFailure,
  gitCommand,
  gitEnv,
  planGitSteps,
} from '../../../src/plugin/installer/git.js';
import { execFileText, ProcessError } from '../../../src/plugin/installer/exec.js';
import { PluginAcquireError, PluginNotFoundError } from '../../../src/plugin/installer/errors.js';
import type { AcquireContext } from '../../../src/plugin/installer/types.js';

const TIMEOUT_MS = 60_000;
const TEST_TIMEOUT = 240_000;

let tmp: string;
let repo: string;
let head: string;
let firstCommit: string;
let tagCommit: string;

/** Create the repository every end-to-end case fetches from. */
function makeRepo(dir: string): void {
  const git = (args: string[], cwd: string = dir): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  mkdirSync(dir, { recursive: true });
  git(['init', '--quiet']);
  git(['symbolic-ref', 'HEAD', 'refs/heads/main']);
  git(['config', 'user.email', 't@example.com']);
  git(['config', 'user.name', 'T']);
  const write = (rel: string, content: string): void => {
    const file = join(dir, rel);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, content);
  };
  write('packages/a/index.js', 'module.exports = "a";\n');
  write('packages/a/package.json', JSON.stringify({ name: 'plugin-a', version: '1.0.0' }));
  write('packages/a/lib/x.js', 'module.exports = "x";\n');
  write('packages/b/index.js', 'module.exports = "b";\n');
  write('README.md', '# plugin repo\nfirst revision\n');
  git(['add', '-A']);
  git(['commit', '--quiet', '-m', 'Add packages']);
  git(['tag', 'v1.0.0']);
  write('README.md', '# plugin repo\nsecond revision\n');
  git(['add', '-A']);
  git(['commit', '--quiet', '-m', 'Update README']);
}

function listDir(path: string): string[] {
  return existsSync(path) ? readdirSync(path).sort() : [];
}

/** The context of one install: real `execFile`, scratch directories under `tmp`. */
function makeContext(): AcquireContext & { workDir: string; stagingDir: string } {
  const workDir = join(tmp, 'work');
  const stagingDir = join(tmp, 'stage', 'plugin-a');
  mkdirSync(workDir, { recursive: true });
  mkdirSync(stagingDir, { recursive: true });
  return {
    stagingDir,
    workDir,
    fetch,
    bins: { git: 'git', npm: 'npm' },
    timeoutMs: TIMEOUT_MS,
    io: { input: process.stdin, output: process.stdout },
    run: execFileText,
  };
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'core-git-source-'));
  repo = join(tmp, 'origin');
  makeRepo(repo);
  const rev = (args: string[]): string =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  head = rev(['rev-parse', 'HEAD']);
  tagCommit = rev(['rev-list', '-n', '1', 'v1.0.0']);
  firstCommit = rev(['rev-list', '--max-parents=0', 'HEAD']);
}, TEST_TIMEOUT);

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('planGitSteps', () => {
  const repoDir = '/work/repo';
  const url = 'https://example.com/acme/plugin-a.git';

  it('plans init, fetch and checkout without a ref or a subdirectory', () => {
    expect(planGitSteps({ repoDir, url })).toEqual([
      ['init', '--quiet', repoDir],
      ['-C', repoDir, 'fetch', '--quiet', '--depth', '1', '--no-tags', '--', url],
      ['-C', repoDir, 'checkout', '--detach', '--quiet', 'FETCH_HEAD'],
    ]);
  });

  it('puts a ref after the url, each one array element', () => {
    expect(planGitSteps({ repoDir, url, ref: 'v1.0.0' })).toEqual([
      ['init', '--quiet', repoDir],
      ['-C', repoDir, 'fetch', '--quiet', '--depth', '1', '--no-tags', '--', url, 'v1.0.0'],
      ['-C', repoDir, 'checkout', '--detach', '--quiet', 'FETCH_HEAD'],
    ]);
  });

  it('narrows the checkout to a subdirectory before fetching', () => {
    expect(planGitSteps({ repoDir, url, subdir: 'packages/a' })).toEqual([
      ['init', '--quiet', repoDir],
      ['-C', repoDir, 'sparse-checkout', 'init', '--cone'],
      ['-C', repoDir, 'sparse-checkout', 'set', 'packages/a'],
      ['-C', repoDir, 'fetch', '--quiet', '--depth', '1', '--no-tags', '--', url],
      ['-C', repoDir, 'checkout', '--detach', '--quiet', 'FETCH_HEAD'],
    ]);
  });

  it('plans both a subdirectory and a ref', () => {
    const steps = planGitSteps({ repoDir, url, ref: 'main', subdir: 'packages/a' });
    expect(steps).toHaveLength(5);
    expect(steps[1]).toEqual(['-C', repoDir, 'sparse-checkout', 'init', '--cone']);
    expect(steps[2]).toEqual(['-C', repoDir, 'sparse-checkout', 'set', 'packages/a']);
    expect(steps[3]).toEqual([
      '-C',
      repoDir,
      'fetch',
      '--quiet',
      '--depth',
      '1',
      '--no-tags',
      '--',
      url,
      'main',
    ]);
    expect(steps[4]).toEqual(['-C', repoDir, 'checkout', '--detach', '--quiet', 'FETCH_HEAD']);
  });
});

describe('classifyGitFailure', () => {
  const url = 'https://example.com/acme/plugin-a.git';
  const failure = (init: Partial<ConstructorParameters<typeof ProcessError>[0]>): ProcessError =>
    new ProcessError({
      file: 'git',
      args: ['-C', '/work/repo', 'fetch', '--', url, 'nope'],
      exitCode: 128,
      stderr: '',
      timedOut: false,
      detail: 'something',
      message: 'git -C failed: something',
      ...init,
    });

  it.each([
    {
      what: 'an unknown ref',
      error: failure({ stderr: "fatal: couldn't find remote ref nope\n" }),
      code: 'PLUGIN_NOT_FOUND',
      message: `Branch, tag or commit "nope" does not exist in ${url}`,
    },
    {
      what: 'a directory that is not a repository',
      error: failure({ stderr: "fatal: '/tmp/nowhere' does not appear to be a git repository\n" }),
      code: 'PLUGIN_NOT_FOUND',
      message: `No repository at ${url}: fatal: '/tmp/nowhere' does not appear to be a git repository`,
    },
    {
      what: 'a private or missing GitHub-style remote',
      error: failure({ stderr: 'remote: Repository not found.\nfatal: Repository not found.\n' }),
      code: 'PLUGIN_NOT_FOUND',
      message: `No repository at ${url}: remote: Repository not found.\nfatal: Repository not found.`,
    },
    {
      what: 'a remote saying "repository not found" in lower case',
      error: failure({ stderr: 'error: repository not found\n' }),
      code: 'PLUGIN_NOT_FOUND',
      message: `No repository at ${url}: error: repository not found`,
    },
    {
      what: 'any other "not found"',
      error: failure({ stderr: 'fatal: object not found\n' }),
      code: 'PLUGIN_NOT_FOUND',
      message: `No repository at ${url}: fatal: object not found`,
    },
  ])('maps $what to PluginNotFoundError', ({ error, code, message }) => {
    const mapped = classifyGitFailure(error, { url, ref: 'nope' });
    expect(mapped).toBeInstanceOf(PluginNotFoundError);
    expect((mapped as PluginNotFoundError).code).toBe(code);
    expect(mapped?.message).toBe(message);
  });

  it('maps a timeout to PluginAcquireError that says after how long', () => {
    const error = failure({
      stderr: '',
      timedOut: true,
      exitCode: null,
      detail: '',
      message: 'git -C failed:  (timed out after 5000ms)',
    });
    const mapped = classifyGitFailure(error, { url });
    expect(mapped).toBeInstanceOf(PluginAcquireError);
    expect(mapped?.message).toBe('git fetch timed out');
    expect((mapped as PluginAcquireError).cause).toBe(error);
    expect((mapped as PluginAcquireError).cause).toBe(error);
  });

  it('returns the original error when git is not installed', () => {
    const error = failure({
      exitCode: null,
      detail: 'git is not installed or not on PATH',
      message: 'git --version failed: git is not installed or not on PATH',
    });
    expect(classifyGitFailure(error, { url })).toBe(error);
  });

  it.each([
    { what: 'an empty stderr', init: { stderr: '' } },
    {
      what: 'a message that is nothing of the above',
      init: { stderr: 'fatal: unable to access: connection refused\n' },
    },
  ])('returns null for $what', ({ init }) => {
    expect(classifyGitFailure(failure(init), { url })).toBeNull();
  });
});

describe('gitEnv', () => {
  it('never asks for credentials and inherits the environment', () => {
    const env = gitEnv();
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.GIT_ASKPASS).toBe('echo');
    expect(env.PATH).toBe(process.env.PATH);
    expect(env).toMatchObject(process.env);
  });

  it('does not touch the process environment', () => {
    gitEnv();
    expect(process.env.GIT_TERMINAL_PROMPT).toBeUndefined();
  });
});

describe('acquireGit', () => {
  it(
    'checks out the repository root, without .git, at the current commit',
    async () => {
      const context = makeContext();
      const result = await acquireGit({ type: 'git', url: repo }, context);

      expect(listDir(context.stagingDir)).toEqual(['README.md', 'packages']);
      expect(existsSync(join(context.stagingDir, '.git'))).toBe(false);
      expect(listDir(join(context.stagingDir, 'packages'))).toEqual(['a', 'b']);
      expect(result.resolved).toEqual({ commit: head });
      expect(result.name).toBeUndefined();
      expect(result.version).toBeUndefined();
    },
    TEST_TIMEOUT
  );

  it(
    'copies only the subdirectory and reads its package.json',
    async () => {
      const context = makeContext();
      const result = await acquireGit({ type: 'git', url: repo, subdir: 'packages/a' }, context);

      expect(listDir(context.stagingDir)).toEqual(['index.js', 'lib', 'package.json']);
      expect(listDir(join(context.stagingDir, 'lib'))).toEqual(['x.js']);
      expect(readFileSync(join(context.stagingDir, 'package.json'), 'utf8')).toContain('plugin-a');
      expect(existsSync(join(context.stagingDir, 'README.md'))).toBe(false);
      expect(existsSync(join(context.stagingDir, 'packages'))).toBe(false);
      expect(existsSync(join(context.stagingDir, '.git'))).toBe(false);
      expect(result.resolved).toEqual({ commit: head });
      expect(result.name).toBe('plugin-a');
      expect(result.version).toBe('1.0.0');
    },
    TEST_TIMEOUT
  );

  it(
    'checks out a tag',
    async () => {
      const context = makeContext();
      const result = await acquireGit({ type: 'git', url: repo, ref: 'v1.0.0' }, context);

      expect(result.resolved).toEqual({ commit: tagCommit, ref: 'v1.0.0' });
      expect(tagCommit).not.toBe(head);
      expect(readFileSync(join(context.stagingDir, 'README.md'), 'utf8')).toContain(
        'first revision'
      );
    },
    TEST_TIMEOUT
  );

  it(
    'checks out a full commit id',
    async () => {
      const context = makeContext();
      const result = await acquireGit({ type: 'git', url: repo, ref: firstCommit }, context);

      expect(result.resolved).toEqual({ commit: firstCommit, ref: firstCommit });
      expect(readFileSync(join(context.stagingDir, 'README.md'), 'utf8')).toContain(
        'first revision'
      );
    },
    TEST_TIMEOUT
  );

  it(
    'fails with PluginNotFoundError for a ref that does not exist',
    async () => {
      const context = makeContext();
      const error = (await acquireGit(
        { type: 'git', url: repo, ref: 'no-such-ref' },
        context
      ).catch((e: unknown) => e)) as PluginNotFoundError;

      expect(error).toBeInstanceOf(PluginNotFoundError);
      expect(error.code).toBe('PLUGIN_NOT_FOUND');
      expect(error.message).toBe(`Branch, tag or commit "no-such-ref" does not exist in ${repo}`);
      expect(listDir(context.stagingDir)).toEqual([]);
    },
    TEST_TIMEOUT
  );

  it(
    'fails with PluginNotFoundError for a url that is not a repository',
    async () => {
      const context = makeContext();
      const url = join(tmp, 'nowhere');
      const error = (await acquireGit({ type: 'git', url }, context).catch(
        (e: unknown) => e
      )) as PluginNotFoundError;

      expect(error).toBeInstanceOf(PluginNotFoundError);
      expect(error.code).toBe('PLUGIN_NOT_FOUND');
      expect(error.message).toContain(`No repository at ${url}`);
      expect(listDir(context.stagingDir)).toEqual([]);
    },
    TEST_TIMEOUT
  );

  it(
    'fails with PluginNotFoundError for a subdirectory that does not exist',
    async () => {
      const context = makeContext();
      const error = (await acquireGit(
        { type: 'git', url: repo, ref: 'v1.0.0', subdir: 'packages/zzz' },
        context
      ).catch((e: unknown) => e)) as PluginNotFoundError;

      expect(error).toBeInstanceOf(PluginNotFoundError);
      expect(error.code).toBe('PLUGIN_NOT_FOUND');
      expect(error.message).toBe(`"packages/zzz" does not exist in ${repo}@v1.0.0`);
      expect(listDir(context.stagingDir)).toEqual([]);
    },
    TEST_TIMEOUT
  );

  it(
    'fails with PluginAcquireError when the commit id does not read back',
    async () => {
      const context = makeContext();
      const realRun = context.run;
      context.run = async (file, args, options) => {
        if (args.includes('rev-parse')) return { stdout: 'not-a-commit\n', stderr: '' };
        return realRun(file, args, options);
      };
      const error = (await acquireGit({ type: 'git', url: repo }, context).catch(
        (e: unknown) => e
      )) as PluginAcquireError;

      expect(error).toBeInstanceOf(PluginAcquireError);
      expect(error.code).toBe('PLUGIN_ACQUIRE_FAILED');
      expect(error.message).toContain('not a commit id');
      expect(listDir(context.stagingDir)).toEqual([]);
    },
    TEST_TIMEOUT
  );

  it(
    'wraps any other git failure in PluginAcquireError',
    async () => {
      const context = makeContext();
      const realRun = context.run;
      context.run = async (file, args, options) => {
        if (args.includes('rev-parse')) {
          throw new ProcessError({
            file,
            args,
            exitCode: 128,
            stderr: 'fatal: bad object HEAD\n',
            timedOut: false,
            detail: 'fatal: bad object HEAD',
            message: 'git -C failed: fatal: bad object HEAD',
          });
        }
        return realRun(file, args, options);
      };
      const error = (await acquireGit({ type: 'git', url: repo }, context).catch(
        (e: unknown) => e
      )) as PluginAcquireError;

      expect(error).toBeInstanceOf(PluginAcquireError);
      expect(error.message).toBe('git rev-parse failed: fatal: bad object HEAD');
      expect(listDir(context.stagingDir)).toEqual([]);
    },
    TEST_TIMEOUT
  );

  it(
    'runs every call without prompts, with a timeout, and the url after "--"',
    async () => {
      const context = makeContext();
      context.timeoutMs = 5_000;
      // The recorded runner does not clone; put the plugin where the steps would have.
      cpSync(repo, join(context.workDir, 'repo'), { recursive: true });
      const calls: Parameters<AcquireContext['run']>[] = [];
      context.run = async (...call) => {
        calls.push(call);
        return { stdout: call[1].includes('rev-parse') ? `${head}\n` : '', stderr: '' };
      };

      const repoDir = join(context.workDir, 'repo');
      const result = await acquireGit(
        { type: 'git', url: repo, ref: 'v1.0.0', subdir: 'packages/a' },
        context
      );

      expect(result.resolved).toEqual({ commit: head, ref: 'v1.0.0' });
      // init, sparse-checkout init, sparse-checkout set, fetch, checkout, rev-parse
      expect(calls.map(([file, args]) => [file, ...args])).toEqual([
        ...planGitSteps({ repoDir, url: repo, ref: 'v1.0.0', subdir: 'packages/a' }).map((args) => [
          'git',
          ...args,
        ]),
        ['git', '-C', repoDir, 'rev-parse', 'HEAD'],
      ]);
      for (const call of calls) {
        const options = call[2];
        expect(options?.env?.GIT_TERMINAL_PROMPT).toBe('0');
        expect(options?.env?.GIT_ASKPASS).toBe('echo');
        expect(options?.timeoutMs).toBe(5_000);
        expect(options?.cwd).toBe(call === calls[0] ? context.workDir : repoDir);
      }
      const fetch = calls[3][1];
      const separator = fetch.indexOf('--');
      expect(separator).toBe(7);
      expect(fetch[separator + 1]).toBe(repo);
      expect(fetch[separator + 2]).toBe('v1.0.0');
      expect(fetch.filter((arg) => arg === repo)).toHaveLength(1);
    },
    TEST_TIMEOUT
  );
});

describe('gitCommand', () => {
  it('names the sub-command, past -C and its directory', () => {
    expect(gitCommand(['-C', '/work/repo', 'fetch', '--quiet', '--', 'url'])).toBe('fetch');
    expect(gitCommand(['init', '--quiet', '/work/repo'])).toBe('init');
    expect(gitCommand(['-C', '/work/repo', 'sparse-checkout', 'set', 'packages/a'])).toBe(
      'sparse-checkout'
    );
    expect(gitCommand([])).toBe('');
  });
});

describe('messages and credentials', () => {
  it('never repeats a user and password that the remote URL carries', () => {
    const secret = 'https://ada:hunter2@git.example.com/acme/plugins.git';
    const notFound = classifyGitFailure(
      new ProcessError({
        file: 'git',
        args: ['-C', '/work/repo', 'fetch', '--', secret],
        exitCode: 128,
        stderr:
          "fatal: repository 'https://ada:hunter2@git.example.com/acme/plugins.git/' not found\n",
        timedOut: false,
        detail: '',
        message: 'x',
      }),
      { url: secret }
    ) as PluginNotFoundError;

    expect(notFound.message).toBe(
      'No repository at https://git.example.com/acme/plugins.git: ' +
        "fatal: repository 'https://git.example.com/acme/plugins.git/' not found"
    );
    expect(notFound.message).not.toContain('hunter2');
  });

  it('names the ref without it either', () => {
    const noRef = classifyGitFailure(
      new ProcessError({
        file: 'git',
        args: [],
        exitCode: 128,
        stderr: "fatal: couldn't find remote ref v9\n",
        timedOut: false,
        detail: '',
        message: 'x',
      }),
      { url: 'https://ada:s3cret@git.example.com/acme/plugins.git', ref: 'v9' }
    );

    expect(noRef?.message).toBe(
      'Branch, tag or commit "v9" does not exist in https://git.example.com/acme/plugins.git'
    );
  });
});
