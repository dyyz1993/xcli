import { describe, it, expect, afterEach } from 'vitest';
import { resolve } from 'path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { PluginLoader } from '../../src/plugin-loader.js';
import type { Core, CoreConfig } from '../../src/core.js';

const HANDLER = `async () => ({ success: true, data: {}, message: '', tips: [] })`;

function createMockCore(): Core {
  const config: CoreConfig = {
    name: 'test-cli',
    version: '0.0.1',
    description: 'test',
    configDirName: '.test-cli',
    envPrefix: 'TEST_CLI',
    pluginDirs: [],
    pluginPackageName: '@dyyz1993/xcli-core',
  };
  const root = mkdtempSync(resolve(tmpdir(), 'xcli-async-setup-'));
  createdDirs.push(root);
  return {
    config,
    configDir: resolve(root, 'config'),
    sessionDir: resolve(root, 'sessions'),
    storageDir: resolve(root, 'storage'),
  } as Core;
}

/** A directory holding one plugin; its id is the directory name. */
function createTmpPlugin(name: string, code: string): string {
  const dir = resolve(mkdtempSync(resolve(tmpdir(), 'xcli-async-plugin-')), name);
  mkdirSync(dir);
  createdDirs.push(resolve(dir, '..'));
  writeFileSync(resolve(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
  writeFileSync(resolve(dir, 'index.ts'), code);
  return dir;
}

const createdDirs: string[] = [];

afterEach(async () => {
  for (const dir of createdDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
  createdDirs.length = 0;
});

async function settle(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await yieldToEventLoop();
  }
}

describe('PluginLoader: async default export', () => {
  it('waits for the default export: what it registers after an await is there when loadPlugin resolves', async () => {
    const dir = createTmpPlugin(
      'async-setup',
      `
      import { setImmediate as tick } from 'node:timers/promises';
      export default async function (cli) {
        const site = cli.createSite({ name: 'acme', url: 'https://example.com' });
        site.command('greet', { description: 'Greet', handler: ${HANDLER} });
        await tick();
        site.command('farewell', { description: 'Farewell', handler: ${HANDLER} });
      }
    `
    );
    const loader = new PluginLoader(createMockCore());

    const instance = await loader.loadPlugin(resolve(dir, 'index.ts'));

    const site = loader.getSite('acme');
    expect(site?.getCommand('greet')).not.toBeNull();
    expect(site?.getCommand('farewell')).not.toBeNull();
    expect(instance.status).toBe('loaded');
    expect(loader.getPluginStatus(instance.id)).toBe('loaded');
  });

  it('a default export that rejects after its await is a plugin that failed to load', async () => {
    const dir = createTmpPlugin(
      'async-reject',
      `
      import { setImmediate as tick } from 'node:timers/promises';
      export default async function (cli) {
        cli.createSite({ name: 'doomed', url: 'https://example.com' });
        await tick();
        throw new Error('config could not be read');
      }
    `
    );
    const loader = new PluginLoader(createMockCore());

    await expect(loader.loadPlugin(resolve(dir, 'index.ts'))).rejects.toThrow(
      'config could not be read'
    );
    expect(loader.getPluginStatus('async-reject')).toBe('error');

    const result = await loader.scanAndLoad([resolve(dir, '..')]);
    expect(result.loaded).toEqual([]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.path).toBe(resolve(dir, 'index.ts'));
    expect(result.failed[0]?.error).toBe('config could not be read');
  });

  it('that rejection does not escape as an unhandledRejection', async () => {
    const dir = createTmpPlugin(
      'async-unhandled',
      `
      import { setImmediate as tick } from 'node:timers/promises';
      export default async function () {
        await tick();
        throw new Error('late failure');
      }
    `
    );
    const loader = new PluginLoader(createMockCore());
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', listener);

    try {
      const result = await loader.scanAndLoad([resolve(dir, '..')]);
      await settle();

      expect(result.loaded).toEqual([]);
      expect(result.failed.map((f) => f.error)).toEqual(['late failure']);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  it('a synchronous default export loads as before', async () => {
    const dir = createTmpPlugin(
      'sync-setup',
      `
      export default function (cli) {
        const site = cli.createSite({ name: 'sync-site', url: 'https://example.com' });
        site.command('greet', { description: 'Greet', handler: ${HANDLER} });
      }
    `
    );
    const loader = new PluginLoader(createMockCore());

    const instance = await loader.loadPlugin(resolve(dir, 'index.ts'));

    expect(loader.getSite('sync-site')?.getCommand('greet')).not.toBeNull();
    expect(instance.status).toBe('loaded');
  });
});
