import { describe, it, expect, afterEach } from 'vitest';
import { resolve } from 'path';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'fs';
import { PassThrough, Writable } from 'node:stream';
import { tmpdir } from 'os';
import { PluginLoader } from '../../src/plugin-loader.js';
import { PluginInstaller } from '../../src/plugin/installer/installer.js';
import type { Core, CoreConfig } from '../../src/core.js';
import type { InstallIo } from '../../src/plugin/installer/types.js';

const HANDLER = `async () => ({ success: true, data: {}, message: '', tips: [] })`;

/** Registers the command `greet` through a site, in a synchronous plugin. */
const GREETS = `
  const site = cli.createSite({ name: 'greeter', url: 'https://example.com' });
  site.command('greet', { description: 'Greets', handler: ${HANDLER} });
`;

const createdDirs: string[] = [];

afterEach(() => {
  for (const dir of createdDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
  createdDirs.length = 0;
});

function tempRoot(prefix: string): string {
  const dir = mkdtempSync(resolve(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

function createMockCore(root: string, pluginDirs: string[] = []): Core {
  const config: CoreConfig = {
    name: 'test-cli',
    version: '0.0.1',
    description: 'test',
    configDirName: '.test-cli',
    envPrefix: 'TEST_CLI',
    pluginDirs,
    pluginPackageName: '@dyyz1993/xcli-core',
  };
  return {
    config,
    configDir: resolve(root, 'config'),
    sessionDir: resolve(root, 'sessions'),
    storageDir: resolve(root, 'storage'),
  } as Core;
}

function writeFiles(dir: string, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(resolve(dir, name), content);
  }
}

/** A package holding one plugin, as an ES module (`index.js`). */
function esModulePlugin(name: string, entry: string): string {
  const dir = resolve(tempRoot('xcli-validity-'), name);
  writeFiles(dir, {
    'package.json': JSON.stringify({ name, version: '1.0.0', type: 'module' }),
    'index.js': entry,
  });
  return dir;
}

/** A package holding one plugin, as CommonJS (`index.js`, no `"type"`). */
function cjsPlugin(name: string, entry: string): string {
  const dir = resolve(tempRoot('xcli-validity-'), name);
  writeFiles(dir, {
    'package.json': JSON.stringify({ name, version: '1.0.0' }),
    'index.js': entry,
  });
  return dir;
}

const OBJECT_EXPORT = 'export default { add: (a, b) => a + b };';
const NO_DEFAULT_EXPORT = 'export const add = (a, b) => a + b;';
const CJS_OBJECT_EXPORT = 'module.exports = { add: (a, b) => a + b };';
const NOT_A_FUNCTION = /default export must be a function/;

describe('PluginLoader: a plugin directory', () => {
  it.each(['ts', 'js'])(
    'loads through loadPlugin(<directory>) with an index.%s, under the directory name',
    async (ext) => {
      const root = tempRoot('xcli-validity-dir-');
      const dir = resolve(root, 'greet');
      writeFiles(dir, {
        'package.json': JSON.stringify({ name: 'greet', version: '1.0.0', type: 'module' }),
        [`index.${ext}`]: `export default function (cli) {${GREETS}}`,
      });
      const loader = new PluginLoader(createMockCore(root));

      const instance = await loader.loadPlugin(dir);

      expect(instance.id).toBe('greet');
      expect(loader.getPluginStatus('greet')).toBe('loaded');
      expect(loader.getSite('greeter')?.getCommand('greet')).not.toBeNull();
    }
  );

  it('still loads an entry file given directly, by absolute and by relative path', async () => {
    const root = tempRoot('xcli-validity-file-');
    const dir = resolve(root, 'greet');
    writeFiles(dir, {
      'index.ts': `export default function (cli) {${GREETS}}`,
    });
    const loader = new PluginLoader(createMockCore(root));
    const cwd = process.cwd();
    process.chdir(root);
    try {
      const byAbsolute = await loader.loadPlugin(resolve(dir, 'index.ts'));
      expect(byAbsolute.id).toBe('greet');
      expect(loader.getSite('greeter')?.getCommand('greet')).not.toBeNull();
      await loader.unloadAll();

      const byRelative = await loader.loadPlugin('./greet/index.ts');
      expect(byRelative.id).toBe('greet');
      expect(loader.getSite('greeter')?.getCommand('greet')).not.toBeNull();
    } finally {
      process.chdir(cwd);
    }
  });

  it('fails naming the directory when it has neither index.ts nor index.js', async () => {
    const root = tempRoot('xcli-validity-empty-');
    const dir = resolve(root, 'silent');
    writeFiles(dir, { 'README.md': 'nothing to run' });
    const loader = new PluginLoader(createMockCore(root));

    const error = await loader.loadPlugin(dir).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(dir);
    expect((error as Error).message).toMatch(/index\.ts.*index\.js/);
    expect(loader.getPluginStatus('silent')).toBe('unloaded');
  });

  it('is what the documented install-then-load flow passes to loadPlugin', async () => {
    const root = tempRoot('xcli-validity-flow-');
    const pluginsDir = resolve(root, 'plugins');
    const source = resolve(root, 'src', 'greet');
    writeFiles(source, {
      'package.json': JSON.stringify({ name: 'greet', version: '1.0.0', type: 'module' }),
      'index.js': `export default function (cli) {${GREETS}}`,
    });
    const core = createMockCore(root, [pluginsDir]);
    const io: InstallIo = {
      input: new PassThrough(),
      output: new Writable({
        write(c, e, d) {
          d();
        },
      }),
    };

    const installer = new PluginInstaller({ pluginsDir, io });
    const plugin = await installer.install({ type: 'local', dir: source }, { yes: true });
    expect(plugin.path).toBe(resolve(pluginsDir, 'greet'));
    const loader = new PluginLoader(core);

    await loader.loadPlugin(plugin.path);

    expect(loader.getPluginStatus('greet')).toBe('loaded');
    expect(loader.getSite('greeter')?.getCommand('greet')).not.toBeNull();
  });
});

describe('PluginLoader: a module that does not export a function', () => {
  it.each([
    [
      'an ES module with an object as default export',
      () => esModulePlugin('greet', OBJECT_EXPORT),
      'greet',
    ],
    [
      'an ES module with no default export',
      () => esModulePlugin('quiet', NO_DEFAULT_EXPORT),
      'quiet',
    ],
    ['a CommonJS module exporting an object', () => cjsPlugin('plain', CJS_OBJECT_EXPORT), 'plain'],
  ])('%s fails to load', async (_case, make, id) => {
    const dir = make();
    const loader = new PluginLoader(createMockCore(tempRoot('xcli-validity-core-')));

    await expect(loader.loadPlugin(resolve(dir, 'index.js'))).rejects.toThrow(NOT_A_FUNCTION);

    expect(loader.getPluginStatus(id)).toBe('error');
    expect(loader.getAllCommands()).toEqual([]);
  });

  it('is listed under failed by a scan, and nowhere else', async () => {
    const root = tempRoot('xcli-validity-scan-');
    const pluginsDir = resolve(root, 'plugins');
    writeFiles(resolve(pluginsDir, 'plain'), {
      'package.json': JSON.stringify({ name: 'plain', version: '1.0.0' }),
      'index.js': CJS_OBJECT_EXPORT,
    });
    const loader = new PluginLoader(createMockCore(root, [pluginsDir]));

    const result = await loader.scanAndLoad([pluginsDir]);

    expect(result.loaded).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].path).toBe(resolve(pluginsDir, 'plain', 'index.js'));
    expect(result.failed[0].error).toMatch(NOT_A_FUNCTION);
    expect(loader.getPluginStatus('plain')).toBe('error');
  });

  it('a CommonJS module whose module.exports is the function still loads', async () => {
    const dir = cjsPlugin('greet', `module.exports = function (cli) {${GREETS}};`);
    const loader = new PluginLoader(createMockCore(tempRoot('xcli-validity-cjs-')));

    const instance = await loader.loadPlugin(resolve(dir, 'index.js'));

    expect(instance.id).toBe('greet');
    expect(loader.getPluginStatus('greet')).toBe('loaded');
    expect(loader.getSite('greeter')?.getCommand('greet')).not.toBeNull();
  });

  it('an ES module with a function default export still loads', async () => {
    const dir = esModulePlugin('greet', `export default function (cli) {${GREETS}}`);
    const loader = new PluginLoader(createMockCore(tempRoot('xcli-validity-esm-')));

    const instance = await loader.loadPlugin(resolve(dir, 'index.js'));

    expect(instance.id).toBe('greet');
    expect(loader.getPluginStatus('greet')).toBe('loaded');
    expect(loader.getSite('greeter')?.getCommand('greet')).not.toBeNull();
  });
});
