import { describe, it, expect, afterEach } from 'vitest';
import { resolve } from 'path';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { PluginLoader } from '../../src/plugin-loader.js';
import type { Core, CoreConfig } from '../../src/core.js';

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

function mockCore(root: string): Core {
  const config: CoreConfig = {
    name: 'test-cli',
    version: '0.0.1',
    description: 'test',
    configDirName: '.test-cli',
    envPrefix: 'TEST_CLI',
    pluginDirs: [],
    pluginPackageName: '@dyyz1993/xcli-core',
  };
  return {
    config,
    configDir: resolve(root, 'config'),
    sessionDir: resolve(root, 'sessions'),
    storageDir: resolve(root, 'storage'),
  } as Core;
}

/** A plugin directory with the entry file, and a package.json when `pkg` is given. */
function writePlugin(dir: string, files: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(resolve(dir, name), content, 'utf8');
  }
  return dir;
}

const packageJson = (dependencies: Record<string, string> | undefined, type?: string) =>
  JSON.stringify({
    name: 'needy',
    version: '1.0.0',
    ...(type ? { type } : {}),
    ...(dependencies ? { dependencies } : {}),
  });

/** `import leftPad from 'left-pad'` — for a file the native loader takes, and for one jiti takes. */
const IMPORTS_LEFT_PAD_JS =
  "import leftPad from 'left-pad';\nexport default () => leftPad('x', 5);\n";
const IMPORTS_LEFT_PAD_TS =
  "import leftPad from 'left-pad';\nexport default function (cli: unknown) { return leftPad('x', 5); }\n";

const HINT =
  " left-pad is declared in this plugin's dependencies, but nothing installed it. Install the " +
  'plugin again with installDependencies: true, have the plugin bring the package itself, or ' +
  'let the product provide it.';

/** What the error of a plugin that imports a missing package looks like; which loader took it decides the code. */
const MISSING = {
  js: "Cannot find package 'left-pad' imported from ",
  ts: "Cannot find module 'left-pad'",
};

describe.each(['js', 'ts'] as const)(
  'PluginLoader — a .%s plugin importing a declared, missing package',
  (ext) => {
    const entry = ext === 'js' ? IMPORTS_LEFT_PAD_JS : IMPORTS_LEFT_PAD_TS;

    function needy(dependencies?: Record<string, string>): string {
      const root = tempRoot(`xcli-loader-deps-${ext}-`);
      return writePlugin(resolve(root, 'plugins', 'needy'), {
        'package.json': packageJson(dependencies, ext === 'js' ? 'module' : undefined),
        [`index.${ext}`]: entry,
      });
    }

    it('fails with the package named and said that nothing installed it', async () => {
      const dir = needy({ 'left-pad': '^1.3.0' });
      const loader = new PluginLoader(mockCore(resolve(dir, '..', '..')));

      const error = await loader.loadPlugin(dir).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message.startsWith(MISSING[ext])).toBe(true);
      expect(message.endsWith(HINT)).toBe(true);
      expect(message.split(HINT)).toHaveLength(2);
    });

    it('is the same error object: code and stack are kept', async () => {
      const dir = needy({ 'left-pad': '^1.3.0' });
      const loader = new PluginLoader(mockCore(resolve(dir, '..', '..')));

      const error = (await loader.loadPlugin(dir).catch((e: unknown) => e)) as Error & {
        code?: string;
      };

      expect(error.name).toBe('Error');
      expect(error.code).toBe(ext === 'js' ? 'ERR_MODULE_NOT_FOUND' : 'MODULE_NOT_FOUND');
      // the frames are kept — the error is the one that was thrown, not a new one.
      // (Node composes `stack` lazily from `message`, so its first line carries the hint.)
      expect(error.stack).toContain(ext === 'js' ? 'reviveInvokeError' : 'jitiResolve');
      expect(error.stack).toContain('PluginLoader.loadPlugin');
      // the instance holds that same error
      expect(loader.getPlugin('needy')?.error).toBe(error);
      expect(loader.getPluginStatus('needy')).toBe('error');
    });

    it('no hint for a package the plugin does not declare', async () => {
      const dir = needy({ 'other-pkg': '^1.0.0' });
      const loader = new PluginLoader(mockCore(resolve(dir, '..', '..')));

      const error = await loader.loadPlugin(dir).catch((e: unknown) => e);

      expect((error as Error).message.startsWith(MISSING[ext])).toBe(true);
      expect((error as Error).message).not.toContain('declared in this plugin');
    });

    it('no hint without a package.json', async () => {
      const root = tempRoot(`xcli-loader-deps-none-${ext}-`);
      const dir = writePlugin(resolve(root, 'plugins', 'needy'), { [`index.${ext}`]: entry });
      const loader = new PluginLoader(mockCore(root));

      const error = await loader.loadPlugin(dir).catch((e: unknown) => e);

      expect((error as Error).message.startsWith(MISSING[ext])).toBe(true);
      expect((error as Error).message).not.toContain('declared in this plugin');
    });

    it('no hint for a failure of another kind: the message is as it was', async () => {
      const root = tempRoot(`xcli-loader-deps-other-${ext}-`);
      const dir = writePlugin(resolve(root, 'plugins', 'needy'), {
        'package.json': packageJson({ 'left-pad': '^1.3.0' }, ext === 'js' ? 'module' : undefined),
        [`index.${ext}`]: 'export default { not: "a function" };',
      });
      const loader = new PluginLoader(mockCore(root));

      const error = await loader.loadPlugin(dir).catch((e: unknown) => e);

      expect((error as Error).message).toMatch(
        /^Plugin "needy" did not load: a plugin's default export must be a function/
      );
      expect((error as Error).message).not.toContain('left-pad');
    });

    it('scanAndLoad lists the failure with the hint', async () => {
      const dir = needy({ 'left-pad': '^1.3.0' });
      const pluginsDir = resolve(dir, '..');
      const loader = new PluginLoader(mockCore(resolve(dir, '..', '..')));

      const result = await loader.scanAndLoad([pluginsDir]);

      expect(result.loaded).toEqual([]);
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0].path).toBe(resolve(dir, `index.${ext}`));
      expect(result.failed[0].error.startsWith(MISSING[ext])).toBe(true);
      expect(result.failed[0].error.endsWith(HINT)).toBe(true);
    });
  }
);
