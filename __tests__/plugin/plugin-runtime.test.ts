import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as framework from '../../src/index.js';
import { PluginLoader } from '../../src/plugin-loader.js';
import type { Core, CoreConfig } from '../../src/core.js';
import {
  FRAMEWORK_PACKAGE,
  linkPackages,
  linkPluginRuntime,
  runtimePackages,
} from '../../src/plugin/plugin-runtime.js';
import type { RuntimePackage } from '../../src/plugin/plugin-runtime.js';

const temp = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix));

/** A package directory with just a name. */
function packageDir(parent: string, name: string, extra: Record<string, string> = {}): string {
  const dir = join(parent, ...name.split('/'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
  for (const [file, content] of Object.entries(extra)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  return dir;
}

function mockCore(overrides: Partial<CoreConfig> = {}): Core {
  const storage = temp('xcli-runtime-storage-');
  return {
    config: {
      name: 'test-cli',
      version: '0.0.1',
      description: 'test',
      configDirName: '.test-cli',
      envPrefix: 'TEST_CLI',
      pluginDirs: [],
      ...overrides,
    },
    configDir: storage,
    sessionDir: storage,
    storageDir: storage,
  } as Core;
}

/** A plugin directory; `type` makes `.js` files ESM. */
function plugin(
  parent: string,
  name: string,
  files: Record<string, string>,
  pkg: Record<string, unknown> = {}
): string {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...pkg }));
  for (const [file, content] of Object.entries(files)) {
    writeFileSync(join(dir, file), content);
  }
  return dir;
}

/** What a plugin imported, as it hands it back through `globalThis`. */
function imported(key: string): Record<string, unknown> {
  const value = (globalThis as Record<string, unknown>)[key];
  delete (globalThis as Record<string, unknown>)[key];
  return value as Record<string, unknown>;
}

const HANDS_BACK = (key: string, names: string[]): string =>
  `globalThis.${key} = { ${names.map((n) => `${n}: ${n}`).join(', ')} };\n`;

describe('a plugin imports the framework that is already running', () => {
  let work: string;
  let loader: PluginLoader;
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    work = temp('xcli-runtime-');
  });

  afterEach(async () => {
    await loader?.unloadAll();
    for (const cleanup of cleanups.splice(0)) cleanup();
    rmSync(work, { recursive: true, force: true });
  });

  it('a TypeScript plugin imports it by name from a directory of its own', async () => {
    // Not a declared plugins directory: nothing is linked next to the plugin.
    const dir = plugin(work, 'by-name', {
      'index.ts': `import { fail, ok } from '${FRAMEWORK_PACKAGE}';
${HANDS_BACK('xcliRuntimeByName', ['fail', 'ok'])}
export default function (): void {}
`,
    });
    loader = new PluginLoader(mockCore());

    await loader.loadPlugin(join(dir, 'index.ts'));

    const handed = imported('xcliRuntimeByName');

    expect(handed).toEqual({ fail: framework.fail, ok: framework.ok });
    expect(handed.fail).toBe(framework.fail);
  });

  it('under the name the product gives with pluginPackageName', async () => {
    const dir = plugin(work, 'by-product-name', {
      'index.ts': `import { fail } from 'acme-sdk';
${HANDS_BACK('xcliRuntimeByProductName', ['fail'])}
export default function (): void {}
`,
    });
    loader = new PluginLoader(mockCore({ pluginPackageName: 'acme-sdk' }));

    await loader.loadPlugin(join(dir, 'index.ts'));

    expect(imported('xcliRuntimeByProductName').fail).toBe(framework.fail);
  });

  it('the framework\u2019s own name still works next to that', async () => {
    const dir = plugin(work, 'both-names', {
      'index.ts': `import { fail as byFramework } from '${FRAMEWORK_PACKAGE}';
import { fail as byProduct } from 'acme-sdk';
globalThis.xcliRuntimeBoth = byFramework === byProduct;
export default function (): void {}
`,
    });
    loader = new PluginLoader(mockCore({ pluginPackageName: 'acme-sdk' }));

    await loader.loadPlugin(join(dir, 'index.ts'));

    expect((globalThis as Record<string, unknown>).xcliRuntimeBoth).toBe(true);
    delete (globalThis as Record<string, unknown>).xcliRuntimeBoth;
  });

  // Vitest runs every `.js` a test imports through Vite, so a CommonJS plugin
  // with `require()` cannot be loaded faithfully here; that one is exercised
  // against the built package (scripts/artifact-smoke.mjs).
  describe('what a plugins directory can resolve', () => {
    const ESM_WITH_ZOD = {
      'index.js': `import { z } from 'zod/v4';
globalThis.xcliRuntimeEsm = typeof z.object;
export default function () {}
`,
    };
    const SCAFFOLDED = {
      'index.ts': `import type { XCLIAPI } from '${FRAMEWORK_PACKAGE}';
import { z } from 'zod/v4';

export default function (cli: XCLIAPI): void {
  cli.createSite({ name: 'scaffolded' }).command('hello', {
    description: 'Say hello',
    parameters: z.object({ name: z.string().default('World') }),
    handler: async (params) => ({ message: \`Hello, \${params.name}!\` }),
  });
}
`,
    };
    let pluginsDir: string;

    beforeEach(() => {
      pluginsDir = join(work, 'plugins');
    });

    const loadedWithoutError = async (): Promise<void> => {
      loader = new PluginLoader(mockCore({ pluginDirs: [pluginsDir] }));
      const result = await loader.scanAndLoad([pluginsDir]);
      expect(result.failed.map((f) => f.error)).toEqual([]);
      expect(result.loaded).toHaveLength(1);
    };

    it('loading adds nothing: without the installer\u2019s links a plugin that imports zod does not resolve it', async () => {
      plugin(pluginsDir, 'scaffolded', SCAFFOLDED);
      loader = new PluginLoader(mockCore({ pluginDirs: [pluginsDir] }));

      const result = await loader.scanAndLoad([pluginsDir]);

      expect(result.failed.map((f) => f.error)).toEqual([expect.stringContaining('zod/v4')]);
      expect(readdirSync(pluginsDir)).toEqual(['scaffolded']);
    });

    it('with the links there, the scaffold\u2019s shape and a JavaScript plugin load', async () => {
      linkPluginRuntime([pluginsDir]);
      plugin(pluginsDir, 'esm-one', ESM_WITH_ZOD, { type: 'module' });
      plugin(pluginsDir, 'scaffolded', SCAFFOLDED);
      loader = new PluginLoader(mockCore({ pluginDirs: [pluginsDir] }));

      const result = await loader.scanAndLoad([pluginsDir]);

      expect(result.failed.map((f) => f.error)).toEqual([]);
      expect(result.loaded).toHaveLength(2);
      expect((globalThis as Record<string, unknown>).xcliRuntimeEsm).toBe('function');
      delete (globalThis as Record<string, unknown>).xcliRuntimeEsm;
      expect(readdirSync(pluginsDir).sort()).toEqual(['esm-one', 'node_modules', 'scaffolded']);
    });

    const zodLink = (): string => join(pluginsDir, 'node_modules', 'zod');
    const whereZodIs = (): string =>
      realpathSync(join(runtimePackages().find((p) => p.name === 'zod')!.dir));

    it('a link left dangling by an upgrade is pointed at the framework\u2019s copy again', async () => {
      const gone = packageDir(join(work, 'old-install'), 'zod');
      linkPluginRuntime([pluginsDir]);
      rmSync(zodLink());
      symlinkSync(gone, zodLink(), 'dir');
      rmSync(join(work, 'old-install'), { recursive: true, force: true });
      plugin(pluginsDir, 'scaffolded', SCAFFOLDED);

      await loadedWithoutError();

      expect(realpathSync(zodLink())).toBe(whereZodIs());
    });

    it('a link that leads to another copy of the same package is moved, not trusted', async () => {
      const other = packageDir(join(work, 'another-install'), 'zod', { 'index.js': '// old\n' });
      mkdirSync(join(pluginsDir, 'node_modules'), { recursive: true });
      symlinkSync(other, zodLink(), 'dir');
      plugin(pluginsDir, 'scaffolded', SCAFFOLDED);

      await loadedWithoutError();

      expect(realpathSync(zodLink())).not.toBe(realpathSync(other));
      expect(realpathSync(zodLink())).toBe(whereZodIs());
    });

    it('a link somebody else put there is left alone, and so is a real directory', async () => {
      const foreign = packageDir(join(work, 'theirs'), 'not-zod');
      packageDir(join(pluginsDir, 'node_modules'), 'ws', { 'index.js': '// theirs\n' });
      mkdirSync(join(pluginsDir, 'node_modules'), { recursive: true });
      symlinkSync(foreign, join(pluginsDir, 'node_modules', 'jiti'), 'dir');
      plugin(pluginsDir, 'quiet', { 'index.ts': 'export default function (): void {}\n' });
      loader = new PluginLoader(mockCore({ pluginDirs: [pluginsDir] }));

      await loader.scanAndLoad([pluginsDir]);

      expect(realpathSync(join(pluginsDir, 'node_modules', 'jiti'))).toBe(realpathSync(foreign));
      expect(readFileSync(join(pluginsDir, 'node_modules', 'ws', 'index.js'), 'utf8')).toBe(
        '// theirs\n'
      );
      expect(readdirSync(join(pluginsDir, 'node_modules')).sort()).toEqual(['jiti', 'ws']);
    });

    it('loadPlugin keeps the links of the plugins directory the plugin is in', async () => {
      linkPluginRuntime([pluginsDir]);
      const gone = packageDir(join(work, 'old-install'), 'zod');
      rmSync(zodLink());
      symlinkSync(gone, zodLink(), 'dir');
      rmSync(join(work, 'old-install'), { recursive: true, force: true });
      const dir = plugin(pluginsDir, 'scaffolded', SCAFFOLDED);
      loader = new PluginLoader(mockCore({ pluginDirs: [pluginsDir] }));

      await loader.loadPlugin(join(dir, 'index.ts'));

      expect(realpathSync(zodLink())).toBe(whereZodIs());
    });

    it('through a real Core, whose plugin directories are its config\u2019s', async () => {
      linkPluginRuntime([pluginsDir]);
      const gone = packageDir(join(work, 'old-install'), 'zod');
      rmSync(zodLink());
      symlinkSync(gone, zodLink(), 'dir');
      rmSync(join(work, 'old-install'), { recursive: true, force: true });
      const dir = plugin(pluginsDir, 'scaffolded', SCAFFOLDED);
      const core = new framework.Core({
        name: 'test-cli',
        version: '0.0.1',
        description: 'test',
        configDirName: '.test-cli',
        envPrefix: 'TEST_CLI',
        pluginDirs: [pluginsDir],
      });

      await core.loader.loadPlugin(join(dir, 'index.ts'));

      expect(realpathSync(zodLink())).toBe(whereZodIs());
    });

    it('nothing is written next to a plugin that is not in a plugins directory', async () => {
      const dir = plugin(work, 'stand-alone', {
        'index.ts': `export default function (): void {}
`,
      });
      const elsewhere = join(work, 'elsewhere');
      loader = new PluginLoader(mockCore({ pluginDirs: [elsewhere] }));

      await loader.loadPlugin(join(dir, 'index.ts'));

      expect(readdirSync(work).sort()).toEqual(['stand-alone']);
      expect(readdirSync(dir).sort()).toEqual(['index.ts', 'package.json']);
      expect(existsSync(elsewhere)).toBe(false);
    });

    it('a plugins directory that is only looked at is not written to either', async () => {
      plugin(pluginsDir, 'quiet', { 'index.ts': 'export default function (): void {}\n' });
      loader = new PluginLoader(mockCore({ pluginDirs: [pluginsDir] }));

      await loader.scanAndLoad([pluginsDir]);

      expect(readdirSync(pluginsDir)).toEqual(['quiet']);
    });
  });
});

describe('runtimePackages', () => {
  it('is the framework first, then what it runs with', () => {
    const packages = runtimePackages();

    expect(packages[0]).toEqual({
      name: FRAMEWORK_PACKAGE,
      // the framework is where this test's own source is, whatever the checkout is called
      dir: realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..')),
    });
    const manifest = JSON.parse(readFileSync(join(packages[0].dir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(packages.map((p) => p.name)).toEqual([
      FRAMEWORK_PACKAGE,
      ...Object.keys(manifest.dependencies),
    ]);
    expect(packages.map((p) => p.name)).toContain('zod');
  });

  it('each is a directory whose package carries that name', () => {
    for (const pkg of runtimePackages()) {
      expect(existsSync(pkg.dir), pkg.name).toBe(true);
      expect(JSON.parse(readFileSync(join(pkg.dir, 'package.json'), 'utf8')).name).toBe(pkg.name);
    }
  });
});

describe('linkPackages', () => {
  let work: string;
  let store: string;
  let pluginsDir: string;
  let zod: RuntimePackage;

  beforeEach(() => {
    work = temp('xcli-links-');
    store = join(work, 'store');
    pluginsDir = join(work, 'plugins');
    zod = { name: 'zod', dir: packageDir(store, 'zod', { 'index.js': '// 3.25.0\n' }) };
  });

  afterEach(() => {
    chmodSync(work, 0o700);
    rmSync(work, { recursive: true, force: true });
  });

  const target = (dir: string, name = 'zod'): string | null => {
    const link = join(dir, 'node_modules', ...name.split('/'));
    return lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() ? realpathSync(link) : null;
  };

  it('links each package into <dir>/node_modules, a scoped one under its scope', () => {
    const scoped = { name: '@acme/tools', dir: packageDir(store, '@acme/tools') };

    const result = linkPackages([pluginsDir], [zod, scoped]);

    expect(result).toEqual({ linked: ['zod', '@acme/tools'], kept: [], warnings: [] });
    expect(target(pluginsDir)).toBe(realpathSync(zod.dir));
    expect(target(pluginsDir, '@acme/tools')).toBe(realpathSync(scoped.dir));
    expect(readdirSync(pluginsDir)).toEqual(['node_modules']);
  });

  it('is a no-op when the links are right, and is safe to run on every load', () => {
    linkPackages([pluginsDir], [zod]);
    const before = lstatSync(join(pluginsDir, 'node_modules', 'zod'));

    const again = linkPackages([pluginsDir], [zod]);

    expect(again).toEqual({ linked: [], kept: [], warnings: [] });
    expect(lstatSync(join(pluginsDir, 'node_modules', 'zod')).ino).toBe(before.ino);
  });

  it('replaces a link whose target is gone', () => {
    packageDir(join(work, 'old-node'), 'zod');
    const old = join(work, 'old-node', 'zod');
    mkdirSync(join(pluginsDir, 'node_modules'), { recursive: true });
    symlinkSync(old, join(pluginsDir, 'node_modules', 'zod'), 'dir');
    rmSync(join(work, 'old-node'), { recursive: true, force: true });

    const result = linkPackages([pluginsDir], [zod]);

    expect(result.linked).toEqual(['zod']);
    expect(target(pluginsDir)).toBe(realpathSync(zod.dir));
  });

  it('moves a link that still points at another copy of the same package', () => {
    // What a product upgrade leaves behind: the old install of the framework's zod.
    const previous = packageDir(join(work, 'previous-install'), 'zod');
    mkdirSync(join(pluginsDir, 'node_modules'), { recursive: true });
    symlinkSync(previous, join(pluginsDir, 'node_modules', 'zod'), 'dir');

    const result = linkPackages([pluginsDir], [zod]);

    expect(result.linked).toEqual(['zod']);
    expect(target(pluginsDir)).toBe(realpathSync(zod.dir));
  });

  it('leaves a link that leads somewhere else, and says so', () => {
    const other = packageDir(store, 'someone-elses-zod', { 'index.js': '// not zod\n' });
    mkdirSync(join(pluginsDir, 'node_modules'), { recursive: true });
    symlinkSync(other, join(pluginsDir, 'node_modules', 'zod'), 'dir');

    const result = linkPackages([pluginsDir], [zod]);

    expect(result).toEqual({ linked: [], kept: ['zod'], warnings: [] });
    expect(readlinkSync(join(pluginsDir, 'node_modules', 'zod'))).toBe(other);
  });

  it('never touches a real directory of that name, such as one npm installed there', () => {
    packageDir(join(pluginsDir, 'node_modules'), 'zod', { 'index.js': '// installed\n' });

    const result = linkPackages([pluginsDir], [zod]);

    expect(result).toEqual({ linked: [], kept: ['zod'], warnings: [] });
    expect(readFileSync(join(pluginsDir, 'node_modules', 'zod', 'index.js'), 'utf8')).toBe(
      '// installed\n'
    );
    expect(lstatSync(join(pluginsDir, 'node_modules', 'zod')).isSymbolicLink()).toBe(false);
  });

  it('a package with no directory to point at is a warning, not a failure', () => {
    const result = linkPackages([pluginsDir], [zod, { name: 'ghost', dir: join(store, 'gone') }]);

    expect(result.linked).toEqual(['zod']);
    expect(result.warnings).toEqual([
      'Could not link ghost into ' + join(pluginsDir, 'node_modules') + ': nothing to link to.',
    ]);
    expect(existsSync(join(pluginsDir, 'node_modules', 'ghost'))).toBe(false);
  });

  // root writes wherever it likes: permissions would not stop it
  it.skipIf(process.getuid?.() === 0)(
    'a directory it may not write to is a warning, not a failure',
    () => {
      mkdirSync(pluginsDir, { recursive: true });
      chmodSync(pluginsDir, 0o500);

      const result = linkPackages([pluginsDir], [zod]);

      expect(result.linked).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain('Could not link zod into');
    }
  );

  it('creates a plugins directory that is not there yet, for every directory given', () => {
    const second = join(work, 'second');

    const result = linkPackages([pluginsDir, second], [zod]);

    expect(result.linked).toEqual(['zod', 'zod']);
    expect(target(second)).toBe(realpathSync(zod.dir));
  });
});

describe('linkPluginRuntime', () => {
  let pluginsDir: string;

  beforeEach(() => {
    pluginsDir = join(temp('xcli-plugin-runtime-'), 'plugins');
  });

  afterEach(() => {
    rmSync(dirname(pluginsDir), { recursive: true, force: true });
  });

  it('links what this process runs with: the framework and zod among it', () => {
    const result = linkPluginRuntime([pluginsDir]);

    expect(result.warnings).toEqual([]);
    expect(result.linked).toContain(FRAMEWORK_PACKAGE);
    expect(result.linked).toContain('zod');
    const manifest = JSON.parse(
      readFileSync(join(pluginsDir, 'node_modules', FRAMEWORK_PACKAGE, 'package.json'), 'utf8')
    ) as { name: string };
    expect(manifest.name).toBe(FRAMEWORK_PACKAGE);
  });

  it('the second call, as on every load, has nothing left to do', () => {
    linkPluginRuntime([pluginsDir]);

    expect(linkPluginRuntime([pluginsDir])).toEqual({ linked: [], kept: [], warnings: [] });
  });
});

describe('package.json', () => {
  const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as {
    exports: Record<string, Record<string, string>>;
  };

  it('lets a CommonJS plugin require the framework, and names a default', () => {
    // `require()` of the ESM build works where Node can require ESM (20.19+, 22.12+)
    // and says ERR_REQUIRE_ESM where it cannot — better than "cannot find module".
    expect(pkg.exports['.']).toEqual({
      types: './dist/index.d.ts',
      import: './dist/index.js',
      require: './dist/index.js',
      default: './dist/index.js',
    });
  });
});
