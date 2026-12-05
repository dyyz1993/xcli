import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const HERE = fileURLToPath(new URL('../../.github/workflows/', import.meta.url));
const files = readdirSync(HERE).filter((file) => /\.ya?ml$/.test(file));

/**
 * A workflow that no pull request triggers is checked by nothing until the
 * event that does trigger it. `publish.yml` was once merged with a job named
 * `@dyyz1993/xcli-core` without quotes — a plain YAML scalar may not start
 * with `@` — and every push to master recorded a failed run that no pull
 * request showed. The tag would have failed the same way.
 */
describe('workflow files', () => {
  it('are found', () => {
    expect(files).toEqual(expect.arrayContaining(['ci.yml', 'publish.yml']));
  });

  it.each(files)('%s parses, and has triggers and jobs with steps', (file) => {
    const text = readFileSync(join(HERE, file), 'utf8');
    let doc: Record<string, unknown> | null;
    expect(() => {
      doc = yaml.load(text) as Record<string, unknown> | null;
    }, `${file} is not valid YAML`).not.toThrow();

    expect(doc, file).not.toBeNull();
    expect(doc, file).toHaveProperty('on');

    const jobs = (doc ?? {}).jobs as Record<string, { 'runs-on'?: unknown; steps?: unknown[] }>;
    expect(Object.keys(jobs).length, `${file}: jobs`).toBeGreaterThan(0);
    for (const [name, job] of Object.entries(jobs)) {
      expect(job, `${file}: job ${name}`).toHaveProperty('runs-on');
      expect(job.steps?.length ?? 0, `${file}: job ${name} has steps`).toBeGreaterThan(0);
    }
  });
});
