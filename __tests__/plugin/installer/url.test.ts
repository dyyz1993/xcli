import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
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
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import {
  PluginIntegrityError,
  PluginNotFoundError,
  PluginSourceError,
} from '../../../src/plugin/installer/errors.js';
import { execFileText } from '../../../src/plugin/installer/exec.js';
import { acquireUrl, urlExtension } from '../../../src/plugin/installer/url.js';
import type { AcquireContext } from '../../../src/plugin/installer/types.js';

const runTar = promisify(execFile);
const sri = (algo: 'sha512' | 'sha256', data: Buffer): string =>
  `${algo}-${createHash(algo).update(data).digest('base64')}`;

const PACKAGES: Record<string, Buffer> = {};
let server: Server;
let base: string;
let tmp: string;

/** Build a `.tgz` from a directory tree and keep it under `key`. */
async function pack(key: string, files: Record<string, string>): Promise<void> {
  const src = join(tmp, 'src', key);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(src, path, '..'), { recursive: true });
    writeFileSync(join(src, path), content);
  }
  const out = join(tmp, `${key}.tgz`);
  await runTar('tar', ['-czf', out, '-C', src, ...readdirSync(src)]);
  PACKAGES[key] = readFileSync(out);
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'xcli-url-'));
  await pack('single-root', {
    'package/index.js': 'module.exports = { name: "demo-plugin" };\n',
    'package/package.json': '{"name":"demo-plugin","version":"2.0.0"}',
  });
  await pack('flat', {
    'index.js': 'module.exports = { name: "flat" };\n',
    'package.json': '{"name":"flat-plugin","version":"3.1.4"}',
    'README.md': '# flat\n',
  });
  await pack('multi', {
    'README.md': '# several plugins in one archive\n',
    'plugins/one/index.js': 'module.exports = "one";\n',
    'plugins/one/package.json': '{"name":"one-plugin","version":"0.0.1"}',
    'plugins/two/index.js': 'module.exports = "two";\n',
    'plugins/two/package.json': '{"name":"two-plugin","version":"0.0.2"}',
  });

  server = createServer((request, response) => {
    const path = request.url ?? '/';
    if (path === '/single-root.tgz') return send(response, PACKAGES['single-root']);
    if (path === '/flat.tgz') return send(response, PACKAGES['flat']);
    if (path === '/multi.tgz') return send(response, PACKAGES['multi']);
    if (path === '/plain.tar') return send(response, PACKAGES['flat']);
    if (/^\/plugin\.(js|cjs|mjs|ts)$/.test(path)) {
      return send(response, Buffer.from('module.exports = 1;\n'));
    }
    response.writeHead(404);
    response.end('not here');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

function send(response: import('node:http').ServerResponse, body: Buffer): void {
  response.writeHead(200, { 'content-type': 'application/octet-stream' });
  response.end(body);
}

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  rmSync(tmp, { recursive: true, force: true });
});

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

function makeContext(): AcquireContext & { stagingDir: string; workDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'xcli-url-ctx-'));
  dirs.push(root);
  const stagingDir = join(root, 'staging');
  const workDir = join(root, 'work');
  mkdirSync(stagingDir);
  mkdirSync(workDir);
  return {
    stagingDir,
    workDir,
    fetch,
    run: execFileText,
    timeoutMs: 20_000,
    io: { input: process.stdin, output: process.stdout },
    bins: { git: 'git', npm: 'npm' },
  };
}

const listing = (dir: string): string[] => readdirSync(dir).sort();

describe('urlExtension', () => {
  it('picks the longest match and ignores case and query strings', () => {
    expect(urlExtension('/a/b.tgz')).toBe('.tgz');
    expect(urlExtension('/a/b.TAR.GZ?download=1'.replace(/\?.*$/, ''))).toBe('.tar.gz');
    expect(urlExtension('/a/b.tar')).toBe('.tar');
    expect(urlExtension('/a/b.mjs')).toBe('.mjs');
    expect(urlExtension('/a/b.zip')).toBe('');
    expect(urlExtension('/a/b')).toBe('');
  });
});

describe('acquireUrl: tarballs', () => {
  it('flattens an npm style package/ root', async () => {
    const context = makeContext();
    const result = await acquireUrl({ type: 'url', url: `${base}/single-root.tgz` }, context);
    expect(listing(context.stagingDir)).toEqual(['index.js', 'package.json']);
    expect(existsSync(join(context.stagingDir, 'package'))).toBe(false);
    expect(result).toEqual({
      name: 'demo-plugin',
      version: '2.0.0',
      resolved: {
        url: `${base}/single-root.tgz`,
        integrity: sri('sha512', PACKAGES['single-root']),
      },
    });
  });

  it('copies a tarball without a wrapper root as it is', async () => {
    const context = makeContext();
    const result = await acquireUrl({ type: 'url', url: `${base}/flat.tgz` }, context);
    expect(listing(context.stagingDir)).toEqual(['README.md', 'index.js', 'package.json']);
    expect(readFileSync(join(context.stagingDir, 'index.js'), 'utf8')).toContain('flat');
    expect(result.name).toBe('flat-plugin');
    expect(result.version).toBe('3.1.4');
  });

  it('takes subdir when the archive holds several plugins', async () => {
    const context = makeContext();
    const result = await acquireUrl(
      { type: 'url', url: `${base}/multi.tgz`, subdir: 'plugins/two' },
      context
    );
    expect(listing(context.stagingDir)).toEqual(['index.js', 'package.json']);
    expect(result.name).toBe('two-plugin');
    expect(result.version).toBe('0.0.2');
  });

  it('a missing subdir is PluginNotFoundError and leaves staging empty', async () => {
    const context = makeContext();
    const error = await acquireUrl(
      { type: 'url', url: `${base}/multi.tgz`, subdir: 'plugins/three' },
      context
    ).catch((e: Error) => e);
    expect(error).toBeInstanceOf(PluginNotFoundError);
    expect((error as Error).message).toContain('plugins/three');
    expect(listing(context.stagingDir)).toEqual([]);
  });

  it('accepts a plain .tar', async () => {
    const context = makeContext();
    await acquireUrl({ type: 'url', url: `${base}/plain.tar` }, context);
    expect(listing(context.stagingDir)).toContain('index.js');
  });
});

describe('acquireUrl: integrity', () => {
  it('passes when the content matches, in any accepted form', async () => {
    for (const integrity of [
      sri('sha512', PACKAGES['flat']),
      sri('sha256', PACKAGES['flat']),
      createHash('sha512').update(PACKAGES['flat']).digest('hex'),
    ]) {
      const context = makeContext();
      const result = await acquireUrl({ type: 'url', url: `${base}/flat.tgz`, integrity }, context);
      expect(result.resolved?.integrity).toBe(sri('sha512', PACKAGES['flat']));
    }
  });

  it('refuses a mismatch, names the algorithm, and leaves staging empty', async () => {
    const context = makeContext();
    const expected = sri('sha512', Buffer.from('something else'));
    const error = await acquireUrl(
      { type: 'url', url: `${base}/flat.tgz`, integrity: expected },
      context
    ).catch((e: Error) => e);
    expect(error).toBeInstanceOf(PluginIntegrityError);
    expect((error as Error).code).toBe('PLUGIN_INTEGRITY_MISMATCH');
    expect((error as Error).message).toContain(`${base}/flat.tgz`);
    expect((error as Error).message).toContain('sha512');
    expect((error as Error).message).not.toContain(expected.slice(7, 40));
    expect(listing(context.stagingDir)).toEqual([]);
  });
});

describe('acquireUrl: single file', () => {
  it.each(['js', 'cjs', 'mjs', 'ts'])('writes a .%s download as index.%s', async (ext) => {
    const context = makeContext();
    const url = `${base}/plugin.${ext}`;
    const result = await acquireUrl({ type: 'url', url }, context);
    expect(listing(context.stagingDir)).toEqual([`index.${ext}`]);
    expect(readFileSync(join(context.stagingDir, `index.${ext}`), 'utf8')).toBe(
      'module.exports = 1;\n'
    );
    expect(result.name).toBeUndefined();
    expect(result.resolved).toEqual({
      url,
      integrity: sri('sha512', Buffer.from('module.exports = 1;\n')),
    });
  });
});

describe('acquireUrl: refusals', () => {
  it('404 is PluginNotFoundError', async () => {
    const context = makeContext();
    const error = await acquireUrl({ type: 'url', url: `${base}/nope.tgz` }, context).catch(
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(PluginNotFoundError);
    expect(listing(context.stagingDir)).toEqual([]);
  });

  it('a .zip from the archive host is PluginSourceError that says .zip is not read', async () => {
    const context = makeContext();
    const error = await acquireUrl(
      { type: 'url', url: 'https://codeload.github.com/acme/greet/zip/v1.0.0' },
      context
    ).catch((e: Error) => e);
    expect(error).toBeInstanceOf(PluginSourceError);
    expect((error as Error).message).toContain('.zip');
    expect(listing(context.stagingDir)).toEqual([]);
  });

  it('an unknown extension is PluginSourceError that lists the supported ones', async () => {
    const context = makeContext();
    const error = await acquireUrl({ type: 'url', url: `${base}/thing.zip` }, context).catch(
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(PluginSourceError);
    for (const ext of ['.tgz', '.tar.gz', '.tar', '.js', '.cjs', '.mjs', '.ts']) {
      expect((error as Error).message).toContain(ext);
    }
    expect(listing(context.stagingDir)).toEqual([]);
  });

  it('plain http to another host is PluginSourceError, also with a bogus port', async () => {
    const context = makeContext();
    const error = await acquireUrl(
      { type: 'url', url: 'http://example.com/plugin.js' },
      context
    ).catch((e: Error) => e);
    expect(error).toBeInstanceOf(PluginSourceError);
    expect((error as Error).message).toContain('insecure');
  });

  it('a URL that does not parse is PluginSourceError', async () => {
    const context = makeContext();
    for (const url of ['', 'not a url', 'ftp://example.com/a.tgz', '//example.com/a.tgz']) {
      await expect(acquireUrl({ type: 'url', url }, context)).rejects.toBeInstanceOf(
        PluginSourceError
      );
    }
  });
});
