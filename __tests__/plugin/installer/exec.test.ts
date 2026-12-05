import { describe, it, expect } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  execFileText,
  validateGitUrl,
  describeGitUrlForms,
  redactUrl,
  ProcessError,
} from '../../../src/plugin/installer/exec.js';

const NODE = process.execPath;

describe('execFileText', () => {
  it('captures stdout and stderr on success', async () => {
    const result = await execFileText(NODE, [
      '-e',
      'console.log("out-line"); console.error("err-line")',
    ]);

    expect(result.stdout).toBe('out-line\n');
    expect(result.stderr).toBe('err-line\n');
  });

  it('rejects with a ProcessError carrying exitCode and stderr on non-zero exit', async () => {
    const error = await execFileText(NODE, ['-e', 'console.error("boom"); process.exit(3)']).catch(
      (e: unknown) => e as ProcessError
    );

    expect(error).toBeInstanceOf(ProcessError);
    expect(error.exitCode).toBe(3);
    expect(error.stderr).toBe('boom\n');
    expect(error.timedOut).toBe(false);
    expect(error.message).toBe(`${NODE} -e failed: boom`);
    expect(error.args).toEqual(['-e', 'console.error("boom"); process.exit(3)']);
  });

  it('uses the underlying error message when stderr is empty', async () => {
    const error = (await execFileText(NODE, ['-e', 'process.exit(2)']).catch(
      (e: unknown) => e as ProcessError
    )) as ProcessError;

    expect(error).toBeInstanceOf(ProcessError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toContain(`${NODE} -e failed: `);
  });

  it('sets timedOut and says "timed out" when timeoutMs is too short', async () => {
    const error = (await execFileText(NODE, ['-e', 'setTimeout(() => {}, 5000)'], {
      timeoutMs: 150,
    }).catch((e: unknown) => e as ProcessError)) as ProcessError;

    expect(error).toBeInstanceOf(ProcessError);
    expect(error.timedOut).toBe(true);
    expect(error.message).toContain('timed out after 150ms');
  });

  it('reports output beyond maxBuffer as that, not as a timeout', async () => {
    // execFile kills the child in both cases; only the code tells them apart.
    const error = (await execFileText(NODE, ['-e', 'process.stdout.write("x".repeat(200000))'], {
      maxBuffer: 1024,
    }).catch((e: unknown) => e as ProcessError)) as ProcessError;

    expect(error).toBeInstanceOf(ProcessError);
    expect(error.timedOut).toBe(false);
    expect(error.message).toContain('output exceeded 1024 bytes');
    expect(error.message).not.toContain('timed out');
  });

  it('says when the program cannot be found, rather than only "spawn ENOENT"', async () => {
    const missing = join(tmpdir(), 'xcli-no-such-program-xyz');
    const error = (await execFileText(missing, ['--version']).catch(
      (e: unknown) => e as ProcessError
    )) as ProcessError;

    expect(error).toBeInstanceOf(ProcessError);
    expect(error.message).toBe(
      `${missing} --version failed: ${missing} is not installed or not on PATH`
    );
    expect(error.exitCode).toBeNull();
  });

  it('tells a working directory that does not exist from a program that is not installed', async () => {
    // Node reports both as "spawn <file> ENOENT"; only the directory can be checked.
    const missingCwd = (await execFileText(NODE, ['-e', '0'], {
      cwd: join(tmpdir(), 'xcli-no-such-directory-xyz'),
    }).catch((e: unknown) => e as ProcessError)) as ProcessError;

    expect(missingCwd.detail).toBe(
      `the working directory does not exist: ${join(tmpdir(), 'xcli-no-such-directory-xyz')}`
    );
    expect(missingCwd.message).not.toContain('not on PATH');
    expect(missingCwd.detail).not.toContain('(timed out');
  });

  it('carries the reason on its own, without the command and the timeout suffix', async () => {
    const exited = (await execFileText(NODE, [
      '-e',
      'console.error("fatal: nope"); process.exit(1)',
    ]).catch((e: unknown) => e as ProcessError)) as ProcessError;
    const slow = (await execFileText(NODE, ['-e', 'setTimeout(() => {}, 5000)'], {
      timeoutMs: 150,
    }).catch((e: unknown) => e as ProcessError)) as ProcessError;

    expect(exited.detail).toBe('fatal: nope');
    expect(slow.detail).toBe(
      slow.message
        .replace(' (timed out after 150ms)', '')
        .slice(slow.message.indexOf('failed: ') + 8)
    );
  });

  it('passes arguments through without a shell', async () => {
    // Under a shell this argument would expand $HOME, run `id` and `whoami`.
    const hostile = 'a; echo $HOME `id` $(whoami)';
    const result = await execFileText(NODE, ['-e', 'console.log(process.argv[1])', hostile]);

    expect(result.stdout).toBe(`${hostile}\n`);
  });

  it('honours cwd and env', async () => {
    const result = await execFileText(
      NODE,
      ['-e', 'console.log(process.cwd(), process.env.XCLI_T)'],
      {
        cwd: '/',
        env: { XCLI_T: 'yes' },
      }
    );

    expect(result.stdout).toBe('/ yes\n');
  });

  it('rejects with a ProcessError naming a program that does not exist', async () => {
    const missing = join(tmpdir(), 'xcli-no-such-program-xyz');
    const error = (await execFileText(missing, ['--version']).catch(
      (e: unknown) => e as ProcessError
    )) as ProcessError;

    expect(error).toBeInstanceOf(ProcessError);
    expect(error.message).toContain(missing);
    expect(error.exitCode).toBeNull();
  });
});

describe('validateGitUrl', () => {
  it.each([
    'https://github.com/owner/repo.git',
    'https://user:token@github.com/owner/repo',
    'HTTPS://github.com/owner/repo',
    'git://github.com/owner/repo.git',
    'git+https://github.com/owner/repo.git',
    'git+ssh://git@github.com/owner/repo.git',
    'ssh://git@github.com/owner/repo.git',
    'git@github.com:owner/repo.git',
    'git@gitlab.example.com:group/sub/repo',
  ])('accepts %s', (url) => {
    expect(validateGitUrl(url)).toBe(true);
  });

  it.each([
    ['leading dash (git option)', '--upload-pack=evil'],
    ['leading dash on a URL', '-oProxyCommand=x https://h/x'],
    ['double quote', 'https://host/repo"a'],
    ['single quote', "https://host/repo'a"],
    ['backtick', 'https://host/repo`a`'],
    ['semicolon', 'https://host/repo;rm'],
    ['pipe', 'https://host/repo|x'],
    ['ampersand', 'https://host/repo&x'],
    ['backslash', 'https://host/repo\\a'],
    ['newline', 'https://host/repo\n--x'],
    ['carriage return', 'https://host/repo\ra'],
    ['NUL', 'https://host/repo\0a'],
    ['other control character', 'https://host/repo\x01a'],
    ['DEL', 'https://host/repo\x7fa'],
    ['http', 'http://github.com/owner/repo'],
    ['file URL — a directory on this machine is not a remote', 'file:///tmp/repo.git'],
    ['ftp', 'ftp://host/repo'],
    ['ext protocol', 'ext::sh -c evil'],
    ['plain word', 'owner'],
    ['space', 'https://host/repo a'],
    ['empty', ''],
    ['bare scheme', 'https://'],
    ['unbalanced parens', 'https://host/(a)'],
  ])('rejects %s', (_label, url) => {
    expect(validateGitUrl(url)).toBe(false);
  });

  it('rejects values that are not strings', () => {
    expect(validateGitUrl(undefined as unknown as string)).toBe(false);
    expect(validateGitUrl(null as unknown as string)).toBe(false);
  });
});

describe('describeGitUrlForms', () => {
  it('lists every accepted form', () => {
    expect(describeGitUrlForms()).toBe(
      'https://, git://, git+https://, git+ssh://, ssh://, git@host:path'
    );
  });
});

describe('redactUrl', () => {
  it('removes user and password, keeps everything else', () => {
    expect(redactUrl('https://user:token@github.com/acme/plugins.git')).toBe(
      'https://github.com/acme/plugins.git'
    );
    expect(redactUrl('https://token@registry.example.com/@acme/foo')).toBe(
      'https://registry.example.com/@acme/foo'
    );
    expect(redactUrl('ssh://git@github.com/acme/plugins.git')).toBe(
      'ssh://github.com/acme/plugins.git'
    );
    expect(redactUrl('https://github.com/acme/plugins.git')).toBe(
      'https://github.com/acme/plugins.git'
    );
    expect(redactUrl('git@github.com:acme/plugins.git')).toBe('git@github.com:acme/plugins.git');
  });
});
