import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

export interface ExecResult {
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  maxBuffer?: number;
  env?: NodeJS.ProcessEnv;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;

/**
 * Error thrown by `execFileText`. Carries enough context to explain what was
 * run and why it failed without re-running anything.
 */
export class ProcessError extends Error {
  readonly file: string;
  readonly args: readonly string[];
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly timedOut: boolean;
  /** why it failed, on its own: the trimmed stderr, or a line saying what is missing */
  readonly detail: string;

  constructor(init: {
    file: string;
    args: readonly string[];
    exitCode: number | null;
    stderr: string;
    timedOut: boolean;
    /** defaults to `message` */
    detail?: string;
    message: string;
  }) {
    super(init.message);
    this.name = 'ProcessError';
    this.file = init.file;
    this.args = init.args;
    this.exitCode = init.exitCode;
    this.stderr = init.stderr;
    this.timedOut = init.timedOut;
    this.detail = init.detail ?? init.message;
  }
}

/**
 * Run a program with an argument array, never through a shell.
 *
 * On failure rejects with a `ProcessError` whose `detail` says why: the
 * trimmed stderr, or — when stderr is empty — what is missing. A program that
 * cannot be found says so, and so does a working directory that does not
 * exist (Node reports both as the same ENOENT). A timeout is flagged with
 * `timedOut`; exceeding `maxBuffer` is reported as that, not as a timeout.
 *
 * The message is `<file> <first arg> failed: <detail>`, with
 * ` (timed out after <timeoutMs>ms)` appended for a timeout.
 */
export function execFileText(
  file: string,
  args: string[],
  options: ExecOptions = {}
): Promise<ExecResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;

  return new Promise<ExecResult>((resolve, reject) => {
    execFile(
      file,
      args,
      {
        cwd: options.cwd,
        encoding: 'utf8',
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer,
        env: options.env,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout, stderr });
          return;
        }

        const code = (error as { code?: unknown }).code;
        const exitCode = typeof code === 'number' ? code : null;
        // execFile kills the child both when the timeout passes and when the
        // output limit is exceeded (killed: true, signal: SIGTERM in both
        // cases, measured on Node 22); only the first is a timeout.
        const outputLimitHit = code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
        const timedOut = !outputLimitHit && error.killed === true && error.signal === 'SIGTERM';
        const detail =
          code === 'ENOENT'
            ? options.cwd && !existsSync(options.cwd)
              ? `the working directory does not exist: ${options.cwd}`
              : `${file} is not installed or not on PATH`
            : outputLimitHit && !stderr.trim()
              ? `output exceeded ${maxBuffer} bytes`
              : stderr.trim() || error.message;
        const suffix = timedOut ? ` (timed out after ${timeoutMs}ms)` : '';
        reject(
          new ProcessError({
            file,
            args,
            exitCode,
            stderr,
            timedOut,
            detail,
            message: `${file} ${args[0] ?? ''} failed: ${detail}${suffix}`,
          })
        );
      }
    );
  });
}

const URL_PATTERN = /^(?:https|git|git\+https|git\+ssh|ssh):\/\/[^\s"'`\\;<>()&|]+$/i;
const SCP_PATTERN = /^git@[\w.-]+:[\w./~+-]+$/;
function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Defence-in-depth check for a git remote URL.
 *
 * This sits on top of the argument array: it rejects git-option injection (a
 * leading `-`), shell metacharacters and protocols outside the allowlist.
 * `file://`, `http://` and plain paths are not remotes: a directory on this
 * machine goes through the `local` source instead.
 * Returns `false` for anything that is not a string.
 */
export function validateGitUrl(url: string): boolean {
  if (typeof url !== 'string' || url.length === 0) return false;
  if (url.startsWith('-')) return false;
  if (hasControlChars(url)) return false;
  return URL_PATTERN.test(url) || SCP_PATTERN.test(url);
}

/** Human-readable list of the accepted remote forms, for error messages. */
export function describeGitUrlForms(): string {
  return 'https://, git://, git+https://, git+ssh://, ssh://, git@host:path';
}

/**
 * The URL as it may be shown: without a `user:password@` part. A remote or a
 * registry URL often carries a token; error messages, prompts and the
 * manifest are no place for it.
 */
export function redactUrl(value: string): string {
  return value.replace(/\/\/[^/\s@]+@/g, '//');
}
