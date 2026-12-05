import { describe, it, expect } from 'vitest';
import { nextSteps, parseCliArgs } from '../src/prompts.js';

describe('parseCliArgs', () => {
  const parse = (...args: string[]) => parseCliArgs(['node', 'create-xcli', ...args]);

  it('takes the first bare word as the project name and keeps the rest', () => {
    expect(parse('my-cli', 'extra', 'more')).toEqual({
      projectName: 'my-cli',
      template: undefined,
      force: false,
      help: false,
      extras: ['extra', 'more'],
    });
  });

  it('reads the template after --template, -t or --template=', () => {
    expect(parse('my-cli', '--template', 'api').template).toBe('api');
    expect(parse('my-cli', '-t', 'api').template).toBe('api');
    expect(parse('my-cli', '--template=api').template).toBe('api');
  });

  it('reads --force and --help in their long and short forms', () => {
    expect(parse('my-cli', '--force').force).toBe(true);
    expect(parse('my-cli', '-f').force).toBe(true);
    expect(parse('--help').help).toBe(true);
    expect(parse('-h').help).toBe(true);
  });

  it('leaves the name and the template unset when they are not given', () => {
    expect(parse()).toEqual({
      projectName: undefined,
      template: undefined,
      force: false,
      help: false,
      extras: [],
    });
  });

  it('does not take a word that starts with a dash as the project name', () => {
    expect(parse('--template', 'api')).toMatchObject({ projectName: undefined, template: 'api' });
    expect(parse('--unknown-flag', 'my-cli').projectName).toBe('my-cli');
  });
});

describe('nextSteps', () => {
  it('installs, builds and then runs the start script the package has', () => {
    expect(
      nextSteps('acme', {
        scripts: { build: 'tsup', start: 'node dist/cli.js' },
        dependencies: { zod: '^3' },
      })
    ).toEqual(['cd acme', 'npm install', 'npm run build', 'npm start']);
  });

  it('runs the executable by hand when there is no start script but there is one', () => {
    expect(
      nextSteps('acme', {
        scripts: { build: 'tsup', dev: 'tsup --watch' },
        bin: { acme: 'dist/cli.js' },
        devDependencies: { tsup: '^8' },
      })
    ).toEqual(['cd acme', 'npm install', 'npm run build', 'node dist/cli.js --help']);
    expect(nextSteps('acme', { scripts: { build: 'tsup' }, bin: 'dist/main.js' })).toEqual([
      'cd acme',
      'npm run build',
      'node dist/main.js --help',
    ]);
  });

  it('points at the watch script when there is nothing to run', () => {
    expect(nextSteps('acme', { scripts: { dev: 'tsup --watch' } })).toEqual([
      'cd acme',
      'npm run dev',
    ]);
  });

  it('has nothing to install, build or run for a plugin', () => {
    expect(nextSteps('acme', {})).toEqual(['cd acme']);
  });
});
