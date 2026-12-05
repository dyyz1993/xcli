import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { downloadToFile, parseDownloadUrl } from '../../../src/plugin/installer/download.js';
import { PluginAcquireError, PluginSourceError } from '../../../src/plugin/installer/errors.js';

const BODY = Buffer.from('the quick brown fox jumps over the lazy dog\n'.repeat(50));
const sri = (data: Buffer): string =>
  `sha512-${createHash('sha512').update(data).digest('base64')}`;

let server: Server;
let base: string;
let calls: string[];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  calls = [];
  server = createServer((request, response) => {
    calls.push(`${request.method} ${request.url}`);
    if (request.url === '/slow') {
      setTimeout(() => {
        response.writeHead(200);
        response.end(BODY);
      }, 400).unref?.();
      return;
    }
    if (request.url === '/big') {
      response.writeHead(200);
      response.end(Buffer.alloc(64 * 1024, 1));
      return;
    }
    if (request.url === '/missing') {
      response.writeHead(404);
      response.end('nope');
      return;
    }
    if (request.url === '/broken') {
      response.writeHead(500);
      response.end('boom');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/octet-stream' });
    response.end(BODY);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'xcli-download-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('parseDownloadUrl', () => {
  it('accepts https and http to localhost', () => {
    expect(parseDownloadUrl('https://example.com/a.tgz').protocol).toBe('https:');
    expect(parseDownloadUrl('http://localhost:3000/a.tgz').hostname).toBe('localhost');
    expect(parseDownloadUrl('http://127.0.0.1:3000/a.tgz').hostname).toBe('127.0.0.1');
    expect(parseDownloadUrl('http://[::1]:3000/a.tgz').hostname).toBe('[::1]');
  });

  it('refuses http elsewhere, file, ftp and garbage', () => {
    expect(() => parseDownloadUrl('http://example.com/x.tgz')).toThrow(PluginSourceError);
    expect(() => parseDownloadUrl('file:///etc/passwd')).toThrow(PluginSourceError);
    expect(() => parseDownloadUrl('ftp://example.com/a.tgz')).toThrow(PluginSourceError);
    expect(() => parseDownloadUrl('not a url')).toThrow(PluginSourceError);
    expect(() => parseDownloadUrl('')).toThrow(PluginSourceError);
  });
});

describe('downloadToFile', () => {
  it('writes the bytes and reports size and sha512 SRI', async () => {
    const dest = join(dir, 'plugin.tgz');
    const result = await downloadToFile(`${base}/plugin.tgz`, dest);
    expect(result).toEqual({ bytes: BODY.length, integrity: sri(BODY) });
    expect(result.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
  });

  it('overwrites an existing file', async () => {
    const dest = join(dir, 'plugin.tgz');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(dest, 'stale content that is longer than the new one');
    await downloadToFile(`${base}/plugin.tgz`, dest);
    expect((await import('node:fs')).readFileSync(dest)).toEqual(BODY);
  });

  it('404 is PluginNotFoundError', async () => {
    const dest = join(dir, 'missing.tgz');
    await expect(downloadToFile(`${base}/missing`, dest)).rejects.toMatchObject({
      name: 'PluginNotFoundError',
      code: 'PLUGIN_NOT_FOUND',
      message: `Not found at ${base}/missing (HTTP 404)`,
    });
    expect(existsSync(dest)).toBe(false);
  });

  it('500 is PluginAcquireError with the status', async () => {
    const dest = join(dir, 'broken.tgz');
    const error = await downloadToFile(`${base}/broken`, dest).catch((e: Error) => e);
    expect(error).toBeInstanceOf(PluginAcquireError);
    expect((error as Error).message).toContain('HTTP 500');
    expect(existsSync(dest)).toBe(false);
  });

  it('a body over maxBytes aborts, removes the partial file and names the limit', async () => {
    const dest = join(dir, 'big.tgz');
    const error = await downloadToFile(`${base}/big`, dest, { maxBytes: 1024 }).catch(
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(PluginAcquireError);
    expect((error as Error).message).toContain('1024');
    expect((error as Error).message).toContain('exceeds');
    expect(existsSync(dest)).toBe(false);
  });

  it('a timeout is PluginAcquireError, names the delay and leaves no file', async () => {
    const dest = join(dir, 'slow.tgz');
    const error = await downloadToFile(`${base}/slow`, dest, { timeoutMs: 50 }).catch(
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(PluginAcquireError);
    expect((error as Error).message).toContain('timed out after 50ms');
    expect(existsSync(dest)).toBe(false);
    await sleep(450);
    expect(existsSync(dest)).toBe(false);
  });

  it('a failing connection leaves no file', async () => {
    const dest = join(dir, 'refused.tgz');
    const error = await downloadToFile('http://127.0.0.1:1/x.tgz', dest).catch((e: Error) => e);
    expect(error).toBeInstanceOf(PluginAcquireError);
    expect(existsSync(dest)).toBe(false);
  });

  it('plain http to another host is refused before any request is made', async () => {
    const fetchMock = vi.fn(async () => new Response(BODY));
    const error = await downloadToFile('http://example.com/x.tgz', join(dir, 'x.tgz'), {
      fetch: fetchMock as unknown as typeof fetch,
    }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(PluginSourceError);
    expect((error as Error).message).toContain('http');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('https goes through the fetch it is given', async () => {
    const fetchMock = vi.fn(async () => new Response(BODY, { status: 200 }));
    const dest = join(dir, 'https.tgz');
    const result = await downloadToFile('https://example.com/a.tgz', dest, {
      fetch: fetchMock as unknown as typeof fetch,
    });
    expect(result).toEqual({ bytes: BODY.length, integrity: sri(BODY) });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://example.com/a.tgz');
  });

  it('a redirect that lands on plain http elsewhere is refused', async () => {
    const landed = new Response(BODY, { status: 200 });
    Object.defineProperty(landed, 'url', { value: 'http://example.com/x.tgz' });
    const fetchMock = vi.fn(async () => landed);
    const dest = join(dir, 'redirect.tgz');
    const error = await downloadToFile('https://example.com/a.tgz', dest, {
      fetch: fetchMock as unknown as typeof fetch,
    }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(PluginSourceError);
    expect(existsSync(dest)).toBe(false);
  });
});
