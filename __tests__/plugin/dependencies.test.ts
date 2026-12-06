import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  dependenciesOf,
  missingDependencyHint,
  missingPackageName,
  providedPackageNames,
  readPluginDependencies,
  uninstalledDependencies,
  uninstalledDependenciesWarning,
} from '../../src/plugin/dependencies.js';
import { FRAMEWORK_PACKAGE, runtimePackages } from '../../src/plugin/plugin-runtime.js';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'xcli-deps-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writePackage(dir: string, text: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), text, 'utf8');
  return dir;
}

const pkg = (extra: Record<string, unknown> = {}) => JSON.stringify({ name: 'sample', ...extra });

describe('readPluginDependencies', () => {
  it('reads `dependencies`, sorted by name', () => {
    const dir = writePackage(
      join(root, 'a'),
      pkg({
        dependencies: { zod: '^3.22.0', 'left-pad': '^1.3.0', '@scope/tools': 'file:../tools' },
      })
    );
    expect(readPluginDependencies(dir)).toEqual([
      { name: '@scope/tools', spec: 'file:../tools' },
      { name: 'left-pad', spec: '^1.3.0' },
      { name: 'zod', spec: '^3.22.0' },
    ]);
  });

  it('is empty without a package.json, with one that does not parse, and with one that is not an object', () => {
    expect(readPluginDependencies(join(root, 'missing'))).toEqual([]);
    expect(readPluginDependencies(writePackage(join(root, 'broken'), '{ "name": '))).toEqual([]);
    expect(readPluginDependencies(writePackage(join(root, 'array'), '[1, 2]'))).toEqual([]);
    expect(readPluginDependencies(writePackage(join(root, 'null'), 'null'))).toEqual([]);
    expect(readPluginDependencies(writePackage(join(root, 'bare'), '"a string"'))).toEqual([]);
  });

  it('is empty when the field is missing or not an object, and skips values that are not non-empty strings', () => {
    expect(readPluginDependencies(writePackage(join(root, 'none'), pkg()))).toEqual([]);
    expect(
      readPluginDependencies(writePackage(join(root, 'str'), pkg({ dependencies: 'zod' })))
    ).toEqual([]);
    expect(
      readPluginDependencies(writePackage(join(root, 'arr'), pkg({ dependencies: ['zod'] })))
    ).toEqual([]);
    expect(
      readPluginDependencies(writePackage(join(root, 'null'), pkg({ dependencies: null })))
    ).toEqual([]);
    const odd = JSON.stringify({
      dependencies: { number: 1, empty: '', object: {}, nil: null, ok: '^1.0.0' },
    });
    expect(readPluginDependencies(writePackage(join(root, 'odd'), odd))).toEqual([
      { name: 'ok', spec: '^1.0.0' },
    ]);
  });

  it('reads only `dependencies`: dev, peer and optional entries are not declared dependencies', () => {
    expect(
      readPluginDependencies(
        writePackage(
          join(root, 'kinds'),
          pkg({
            dependencies: { zod: '^3.22.0' },
            devDependencies: { typescript: '^5.0.0' },
            peerDependencies: { react: '^18.0.0' },
            optionalDependencies: { fsevents: '^2.3.0' },
          })
        )
      )
    ).toEqual([{ name: 'zod', spec: '^3.22.0' }]);
  });

  it('dependenciesOf takes a parsed package.json: none when there is none or it is not an object', () => {
    expect(dependenciesOf(undefined)).toEqual([]);
    expect(dependenciesOf([1])).toEqual([]);
    expect(dependenciesOf({ dependencies: 'zod' })).toEqual([]);
    expect(dependenciesOf({ dependencies: { b: '1', a: '2' } })).toEqual([
      { name: 'a', spec: '2' },
      { name: 'b', spec: '1' },
    ]);
  });
});

describe('providedPackageNames', () => {
  it('is what the host runs with: the framework first', () => {
    const names = providedPackageNames();
    expect(names[0]).toBe(FRAMEWORK_PACKAGE);
    expect(names).toEqual(runtimePackages().map((p) => p.name));
    // a package a plugin imports through the links in `<pluginsDir>/node_modules`
    expect(names).toContain('zod');
  });
});

describe('uninstalledDependencies', () => {
  function declares(dir: string, dependencies: Record<string, string>): string {
    return writePackage(join(root, dir), pkg({ dependencies }));
  }

  it('lists what is neither provided nor carried by the plugin', () => {
    const dir = declares('a', { 'left-pad': '^1.3.0', '@scope/nope': '^1.0.0' });
    expect(uninstalledDependencies(dir, ['zod'])).toEqual([
      { name: '@scope/nope', spec: '^1.0.0' },
      { name: 'left-pad', spec: '^1.3.0' },
    ]);
  });

  it('does not count a package the host provides', () => {
    const dir = declares('b', { zod: '^3.22.0', 'left-pad': '^1.3.0' });
    expect(uninstalledDependencies(dir, providedPackageNames())).toEqual([
      { name: 'left-pad', spec: '^1.3.0' },
    ]);
    expect(uninstalledDependencies(dir, ['left-pad'])).toEqual([{ name: 'zod', spec: '^3.22.0' }]);
  });

  it('does not count a package the plugin carries under its own node_modules, scoped ones included', () => {
    const dir = declares('c', {
      'left-pad': '^1.3.0',
      '@scope/tools': '^1.0.0',
      'still-gone': '1',
    });
    writePackage(join(dir, 'node_modules', 'left-pad'), pkg({ name: 'left-pad' }));
    writePackage(join(dir, 'node_modules', '@scope', 'tools'), pkg({ name: '@scope/tools' }));
    expect(uninstalledDependencies(dir, [])).toEqual([{ name: 'still-gone', spec: '1' }]);
  });

  it('a directory of the package name without a package.json in it does not count', () => {
    const dir = declares('d', { 'left-pad': '^1.3.0' });
    mkdirSync(join(dir, 'node_modules', 'left-pad'), { recursive: true });
    expect(uninstalledDependencies(dir, [])).toEqual([{ name: 'left-pad', spec: '^1.3.0' }]);
  });

  it('is empty for a plugin without a package.json', () => {
    expect(uninstalledDependencies(join(root, 'no-pkg'), [])).toEqual([]);
  });
});

describe('uninstalledDependenciesWarning', () => {
  it('names each package and says why, in the singular and in the plural', () => {
    expect(uninstalledDependenciesWarning('greet', [{ name: 'left-pad', spec: '^1.3.0' }])).toBe(
      '"greet" declares 1 dependency that nothing installed: left-pad ^1.3.0. The installer ' +
        'downloads no dependencies: a plugin that imports one of them fails to load unless the ' +
        'plugin brings the package itself or the product provides it.'
    );
    expect(
      uninstalledDependenciesWarning('greet', [
        { name: '@scope/nope', spec: '^1.0.0' },
        { name: 'left-pad', spec: '^1.3.0' },
      ])
    ).toBe(
      '"greet" declares 2 dependencies that nothing installed: @scope/nope ^1.0.0, left-pad ^1.3.0. ' +
        'The installer downloads no dependencies: a plugin that imports one of them fails to load ' +
        'unless the plugin brings the package itself or the product provides it.'
    );
  });
});

describe('missingPackageName and missingDependencyHint', () => {
  const declared = () =>
    writePackage(
      join(root, 'p'),
      pkg({ dependencies: { 'left-pad': '^1.3.0', '@scope/tools': '1' } })
    );

  it('reads the package out of both of the messages measured on this Node', () => {
    // native `import()` of a .js plugin
    expect(
      missingPackageName(
        new Error("Cannot find package 'left-pad' imported from /plugins/p/index.js")
      )
    ).toBe('left-pad');
    // jiti, for a .ts plugin
    expect(
      missingPackageName(
        new Error("Cannot find module '@scope/tools'\nRequire stack:\n- /plugins/p/index.ts")
      )
    ).toBe('@scope/tools');
    // only the first line, and only that wording
    expect(missingPackageName(new Error("boom\nCannot find module 'x'"))).toBeUndefined();
    expect(missingPackageName(new Error("Cannot find module 'left-pad' something else"))).toBe(
      'left-pad'
    );
    expect(missingPackageName('a string')).toBeUndefined();
    expect(missingPackageName(null)).toBeUndefined();
  });

  it('is the hint for a package the plugin declares', () => {
    const dir = declared();
    expect(
      missingDependencyHint(new Error("Cannot find package 'left-pad' imported from a"), dir)
    ).toBe(
      " left-pad is declared in this plugin's dependencies, but nothing installed it: the installer " +
        'downloads no dependencies. Have the plugin bring the package itself, or let the product provide it.'
    );
    expect(missingDependencyHint(new Error("Cannot find module '@scope/tools'"), dir)).toContain(
      ' @scope/tools is declared'
    );
  });

  it('is nothing for another failure, a package it does not declare, or a plugin without package.json', () => {
    const dir = declared();
    const other = new Error(
      'Plugin "p" did not load: a plugin\'s default export must be a function'
    );
    expect(missingDependencyHint(other, dir)).toBeUndefined();
    expect(
      missingDependencyHint(new Error("Cannot find package 'lodash' imported from a"), dir)
    ).toBeUndefined();
    expect(
      missingDependencyHint(
        new Error("Cannot find package 'left-pad' imported from a"),
        join(root, 'none')
      )
    ).toBeUndefined();
  });
});
