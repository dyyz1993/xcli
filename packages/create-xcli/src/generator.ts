import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  API_CLI_TEMPLATE,
  BASE_CLI_TEMPLATE,
  BROWSER_APP_TEMPLATE,
  DATABASE_CLI_TEMPLATE,
  MINIMAL_PLUGIN_TEMPLATE,
  ScaffoldEngine,
} from '@dyyz1993/xcli-core';
import type { PromptResult } from './prompts.js';

/** An engine with the five templates this scaffolder offers. */
export function createEngine(): ScaffoldEngine {
  const engine = new ScaffoldEngine();
  engine.registerTemplate(BASE_CLI_TEMPLATE);
  engine.registerTemplate(MINIMAL_PLUGIN_TEMPLATE);
  engine.registerTemplate(BROWSER_APP_TEMPLATE);
  engine.registerTemplate(DATABASE_CLI_TEMPLATE);
  engine.registerTemplate(API_CLI_TEMPLATE);
  return engine;
}

export interface GeneratedProject {
  projectDir: string;
  files: string[];
  skipped: string[];
  overwritten: string[];
}

export interface GenerateOptions {
  /** Generate into a directory that already has something in it. */
  force?: boolean;
}

/**
 * The project name is a directory name: these characters only, so that it
 * cannot climb out of the directory it is generated into.
 */
export const PROJECT_NAME = /^[a-zA-Z0-9_-]+$/;

export async function generateProject(
  promptResult: PromptResult,
  targetBase?: string,
  options: GenerateOptions = {}
): Promise<GeneratedProject> {
  if (!PROJECT_NAME.test(promptResult.projectName)) {
    throw new Error(
      `Invalid project name "${promptResult.projectName}": letters, numbers, hyphens and underscores only`
    );
  }

  const engine = createEngine();
  const projectDir = path.join(targetBase ?? process.cwd(), promptResult.projectName);

  // Every template replaces each file it names — package.json, README,
  // .gitignore — so a run into a directory that is already somebody's project
  // would gut it. That takes --force.
  if (!options.force && isTaken(projectDir)) {
    throw new Error(
      `${projectDir} already has something in it. Nothing was written; pass --force to generate into it anyway.`
    );
  }

  const result = await engine.generate(promptResult.template, promptResult.projectName, {
    targetDir: projectDir,
    variables: promptResult.variables,
    force: options.force,
  });

  return {
    projectDir: result.projectDir,
    files: result.files,
    skipped: result.skipped,
    overwritten: result.overwritten,
  };
}

function isTaken(dir: string): boolean {
  if (!fs.existsSync(dir)) return false;
  return !fs.statSync(dir).isDirectory() || fs.readdirSync(dir).length > 0;
}
