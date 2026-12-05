import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  API_CLI_TEMPLATE,
  BASE_CLI_TEMPLATE,
  BROWSER_APP_TEMPLATE,
  CORE_VERSION,
  DATABASE_CLI_TEMPLATE,
  MINIMAL_PLUGIN_TEMPLATE,
  ScaffoldEngine,
} from '../../src/index.js';
import type { ScaffoldTemplate } from '../../src/index.js';

const TEMPLATES = [
  BASE_CLI_TEMPLATE,
  MINIMAL_PLUGIN_TEMPLATE,
  BROWSER_APP_TEMPLATE,
  DATABASE_CLI_TEMPLATE,
  API_CLI_TEMPLATE,
];

/** The range a project scaffolded by this version of the framework depends on. */
const CORE_RANGE = `^${CORE_VERSION.split('.').slice(0, 2).join('.')}.0`;

function withAll(...templates: ScaffoldTemplate[]): ScaffoldEngine {
  const engine = new ScaffoldEngine();
  for (const template of templates) engine.registerTemplate(template);
  return engine;
}

interface GeneratedPackage {
  dependencies?: Record<string, string>;
}

function readPackage(dir: string): GeneratedPackage {
  return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as GeneratedPackage;
}

const read = (...parts: string[]): string => readFileSync(path.join(...parts), 'utf8');

// A directory of this run's own, removed when the file is done. It is made
// here and not in beforeAll: a nested describe reads it as it is declared.
// Its real path, because the working directory comes back as one.
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'xcli-scaffold-')));

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('ScaffoldEngine', () => {
  it('lists what was registered, in that order', () => {
    const engine = withAll(BASE_CLI_TEMPLATE, MINIMAL_PLUGIN_TEMPLATE);

    expect(engine.listTemplates()).toEqual([
      { name: 'base', description: BASE_CLI_TEMPLATE.description },
      { name: 'minimal-plugin', description: MINIMAL_PLUGIN_TEMPLATE.description },
    ]);
    expect(engine.getTemplate('base')).toBe(BASE_CLI_TEMPLATE);
    expect(engine.getTemplate('nope')).toBeUndefined();
  });

  it('refuses a template that was not registered, and says which ones there are', async () => {
    await expect(
      withAll(BASE_CLI_TEMPLATE).generate('nope', 'acme', { targetDir: tmp })
    ).rejects.toThrow('Template not found: nope. Available: base');
  });

  it('fills in the variables every template gets', async () => {
    const engine = withAll({
      name: 'probe',
      description: '',
      variables: [],
      files: [
        {
          path: 'probe.txt',
          content:
            '{{projectName}}\n{{ProjectName}}\n{{project-name}}\n{{year}}\n{{date}}\n{{coreRange}}',
        },
      ],
    });
    const result = await engine.generate('probe', 'my_cli', { targetDir: tmp });
    const [projectName, ProjectName, kebab, year, date, coreRange] = read(
      result.projectDir,
      'probe.txt'
    ).split('\n');

    expect([projectName, ProjectName, kebab]).toEqual(['my_cli', 'MyCli', 'my-cli']);
    expect(year).toMatch(/^\d{4}$/);
    expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(coreRange).toBe(CORE_RANGE);
  });

  it('takes a variable from the caller over the template default', async () => {
    const engine = withAll({
      name: 'who',
      description: '',
      variables: [{ name: 'who', description: '', default: 'world' }],
      files: [{ path: 'who.txt', content: '{{who}}' }],
    });

    expect(
      read((await engine.generate('who', 'acme', { targetDir: tmp })).projectDir, 'who.txt')
    ).toBe('world');
    expect(
      read(
        (
          await engine.generate('who', 'acme', {
            targetDir: tmp,
            force: true,
            variables: { who: 'Ada' },
          })
        ).projectDir,
        'who.txt'
      )
    ).toBe('Ada');
  });

  it('refuses a required variable that is missing, and one its validation rejects', async () => {
    const engine = withAll({
      name: 'pick',
      description: '',
      variables: [
        {
          name: 'color',
          description: '',
          required: true,
          validate: (value) => ['red', 'blue'].includes(value) || 'Must be one of red, blue',
        },
      ],
      files: [],
    });

    await expect(
      engine.generate('pick', 'acme', { targetDir: tmp, variables: {} })
    ).rejects.toThrow("Required variable 'color' is missing");
    await expect(
      engine.generate('pick', 'acme', { targetDir: tmp, variables: { color: 'green' } })
    ).rejects.toThrow("Validation failed for 'color': Must be one of red, blue");
  });

  it.each(TEMPLATES.map((template) => [template.name, template] as const))(
    'makes the %s template depend on the framework at the version that scaffolded it',
    async (_name, template) => {
      const result = await withAll(template).generate(template.name, `acme-${template.name}`, {
        targetDir: tmp,
      });
      const range = readPackage(result.projectDir).dependencies?.['@dyyz1993/xcli-core'];

      if (template.name === 'minimal-plugin') {
        // A plugin is loaded by a program that already has the framework.
        expect(range).toBeUndefined();
      } else {
        expect(range).toBe(CORE_RANGE);
      }
    }
  );

  it('generates into the working directory when no target is given', async () => {
    const cwd = process.cwd();
    process.chdir(tmp);
    try {
      const result = await withAll(BASE_CLI_TEMPLATE).generate('base', 'here');

      expect(result.projectDir).toBe(path.join(tmp, 'here'));
    } finally {
      process.chdir(cwd);
    }
  });

  describe('a file that is already there', () => {
    const dir = path.join(tmp, 'existing');
    const mine: ScaffoldTemplate = {
      name: 'mine',
      description: '',
      variables: [],
      files: [
        { path: 'keep.txt', content: 'theirs', skipIfExists: true },
        { path: 'replace.txt', content: 'theirs' },
      ],
    };

    beforeAll(() => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'keep.txt'), 'mine');
      writeFileSync(path.join(dir, 'replace.txt'), 'mine');
    });

    it('is left alone when the template says so, and replaced otherwise', async () => {
      const result = await withAll(mine).generate('mine', 'acme', { targetDir: dir });

      expect(result.skipped).toEqual(['keep.txt']);
      expect(result.overwritten).toEqual(['replace.txt']);
      expect(read(dir, 'keep.txt')).toBe('mine');
      expect(read(dir, 'replace.txt')).toBe('theirs');
    });

    it('is replaced under force, all the same', async () => {
      const result = await withAll(mine).generate('mine', 'acme', { targetDir: dir, force: true });

      expect(result.skipped).toEqual([]);
      expect([...result.overwritten].sort()).toEqual(['keep.txt', 'replace.txt']);
      expect(read(dir, 'keep.txt')).toBe('theirs');
    });
  });

  it('sets the mode a file names', async () => {
    const result = await withAll({
      name: 'hook',
      description: '',
      variables: [],
      files: [{ path: 'run.sh', content: 'echo hi', mode: 0o755 }],
    }).generate('hook', 'acme', { targetDir: tmp });

    expect(statSync(path.join(result.projectDir, 'run.sh')).mode & 0o777).toBe(0o755);
  });

  it('runs the postGenerate step, unless told not to', async () => {
    const ran: string[] = [];
    const template: ScaffoldTemplate = {
      name: 'after',
      description: '',
      variables: [],
      files: [{ path: 'a.txt', content: 'a' }],
      postGenerate: (projectDir, variables) => {
        ran.push(`${projectDir === tmp}:${variables.projectName}`);
        return Promise.resolve();
      },
    };
    const engine = withAll(template);

    await engine.generate('after', 'acme', { targetDir: tmp, skipPostGenerate: true });
    expect(ran).toEqual([]);

    await engine.generate('after', 'acme', { targetDir: tmp, force: true });
    // It gets the directory that was written to, and the resolved variables.
    expect(ran).toEqual(['true:acme']);
  });
});
