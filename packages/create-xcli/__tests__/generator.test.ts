import { describe, it, expect, afterAll } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ScaffoldEngine } from '@dyyz1993/xcli-core';
import { createEngine, generateProject } from '../src/generator.js';
import type { PromptResult } from '../src/prompts.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, 'fixtures');

/** The framework's own package.json, two levels above this package. */
const CORE = JSON.parse(
  readFileSync(path.join(HERE, '..', '..', '..', 'package.json'), 'utf8')
) as {
  version: string;
};

const TEMPLATES = ['base', 'minimal-plugin', 'browser', 'database', 'api'];

interface SuccessFixture {
  template: string;
  projectName: string;
  expectedFiles: string[];
  expectedVariables: Record<string, string>;
}

interface FailFixture {
  template: string;
  projectName: string;
  variables: Record<string, string>;
  expectedError: string;
}

function fixture<T>(kind: 'success' | 'fail', name: string): T {
  return JSON.parse(readFileSync(path.join(FIXTURES, `expected-${kind}`, name), 'utf8')) as T;
}

const success = (template: string): SuccessFixture =>
  fixture<SuccessFixture>('success', `${template}-structure.json`);

function prompt(from: SuccessFixture, projectName = from.projectName): PromptResult {
  return {
    projectName,
    template: from.template,
    variables: { ...from.expectedVariables, projectName },
  };
}

function readPackage(dir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as Record<
    string,
    unknown
  >;
}

// A directory of this run's own, removed when the file is done. It is made
// here and not in beforeAll: a nested describe reads it as it is declared.
// Its real path, because the working directory comes back as one.
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'create-xcli-')));

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('createEngine', () => {
  it('offers the five templates', () => {
    expect(
      createEngine()
        .listTemplates()
        .map((t) => t.name)
    ).toEqual(TEMPLATES);
  });
});

describe('generateProject', () => {
  describe.each(TEMPLATES)('template %s', (template) => {
    const from = success(template);

    /** A directory for one test: a second run into the same one is refused. */
    const room = (): string => mkdtempSync(path.join(tmp, `${template}-`));

    it('writes the files its fixture lists, and no others', async () => {
      const result = await generateProject(prompt(from), room());

      expect([...result.files].sort()).toEqual([...from.expectedFiles].sort());
      expect(result.skipped).toEqual([]);
      expect(result.overwritten).toEqual([]);
    });

    it('names the package after the project', async () => {
      const base = room();
      const result = await generateProject(prompt(from), base);

      expect(result.projectDir).toBe(path.join(base, from.projectName));
      expect(readPackage(result.projectDir).name).toBe(from.projectName);
    });

    it('leaves no template variable unresolved', async () => {
      const result = await generateProject(prompt(from), room());

      for (const file of result.files) {
        const content = readFileSync(path.join(result.projectDir, file), 'utf8');
        expect(content, file).not.toMatch(/\{\{\w+\}\}/);
      }
    });

    it('depends on the framework at the version that scaffolded it', async () => {
      const result = await generateProject(prompt(from), room());
      const dependencies = readPackage(result.projectDir).dependencies as
        Record<string, string> | undefined;
      const range = dependencies?.['@dyyz1993/xcli-core'];

      if (template === 'minimal-plugin') {
        // A plugin is loaded by a program that already has the framework.
        expect(range).toBeUndefined();
        return;
      }

      const [major, minor] = CORE.version.split('.');
      expect(range).toBe(`^${major}.${minor}.0`);
    });
  });

  describe('what it refuses', () => {
    it('refuses a template that does not exist', async () => {
      const from = fixture<FailFixture>('fail', 'invalid-template.json');

      await expect(
        generateProject(
          { projectName: from.projectName, template: from.template, variables: from.variables },
          tmp
        )
      ).rejects.toThrow(from.expectedError);
    });

    it('refuses a required variable that is missing', async () => {
      const from = fixture<FailFixture>('fail', 'missing-required-var.json');
      const base = createEngine().getTemplate('base');
      if (!base) throw new Error('the base template is not registered');

      const engine = new ScaffoldEngine();
      engine.registerTemplate({
        ...base,
        variables: [{ name: 'description', description: 'Project description', required: true }],
      });

      await expect(
        engine.generate(from.template, from.projectName, { targetDir: tmp, variables: {} })
      ).rejects.toThrow(from.expectedError);
    });

    it("refuses a variable its template's validation rejects", async () => {
      await expect(
        generateProject(
          { projectName: 'bad-db', template: 'database', variables: { dbType: 'oracle' } },
          tmp
        )
      ).rejects.toThrow('Must be one of');
    });

    it('refuses a project name that is not a directory name', async () => {
      const empty = fixture<FailFixture>('fail', 'invalid-project-name.json');

      await expect(
        generateProject(
          { projectName: empty.projectName, template: empty.template, variables: {} },
          tmp
        )
      ).rejects.toThrow(empty.expectedError);

      for (const projectName of ['../elsewhere', 'a/b', 'with space', '.']) {
        await expect(
          generateProject({ projectName, template: 'base', variables: {} }, tmp)
        ).rejects.toThrow(`Invalid project name "${projectName}"`);
      }

      expect(existsSync(path.join(tmp, 'elsewhere'))).toBe(false);
      expect(readdirSync(tmp)).not.toContain('a');
    });

    it('refuses a directory that already has something in it, and writes nothing', async () => {
      const taken = path.join(tmp, 'taken');
      mkdirSync(taken);
      writeFileSync(path.join(taken, 'keep.txt'), 'mine');

      await expect(
        generateProject({ projectName: 'taken', template: 'base', variables: {} }, tmp)
      ).rejects.toThrow('already has something in it');

      expect(readdirSync(taken)).toEqual(['keep.txt']);
      expect(readFileSync(path.join(taken, 'keep.txt'), 'utf8')).toBe('mine');
    });

    it('refuses a path that is a file', async () => {
      writeFileSync(path.join(tmp, 'a-file'), '');

      await expect(
        generateProject({ projectName: 'a-file', template: 'base', variables: {} }, tmp)
      ).rejects.toThrow('already has something in it');
    });
  });

  describe('under --force', () => {
    const taken = path.join(tmp, 'taken');

    it('generates into a directory that already has something in it, keeping what it did not name', async () => {
      const result = await generateProject(
        { projectName: 'taken', template: 'base', variables: {} },
        tmp,
        { force: true }
      );

      expect(result.projectDir).toBe(taken);
      expect(result.files).toContain('package.json');
      expect(result.overwritten).toEqual([]);
      expect(readFileSync(path.join(taken, 'keep.txt'), 'utf8')).toBe('mine');
    });

    it('names the files it replaced the second time', async () => {
      const result = await generateProject(
        { projectName: 'taken', template: 'base', variables: {} },
        tmp,
        { force: true }
      );

      expect(result.files).toEqual([]);
      expect(result.overwritten).toEqual(expect.arrayContaining(['package.json', 'README.md']));
      expect(readFileSync(path.join(taken, 'keep.txt'), 'utf8')).toBe('mine');
    });
  });

  it('generates into the working directory when no target is given', async () => {
    const cwd = process.cwd();
    const room = mkdtempSync(path.join(tmp, 'cwd-'));
    process.chdir(room);
    try {
      const result = await generateProject({
        projectName: 'here',
        template: 'base',
        variables: {},
      });

      expect(result.projectDir).toBe(path.join(room, 'here'));
    } finally {
      process.chdir(cwd);
    }
  });
});
