import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  colorize,
  nextSteps,
  parseCliArgs,
  printBanner,
  printHelp,
  printSuccess,
  printTemplates,
} from '../src/prompts.js';
import type { GeneratedPackage, PromptResult } from '../src/prompts.js';
import { createEngine, generateProject, PROJECT_NAME } from '../src/generator.js';

const DEFAULT_TEMPLATE = 'base';

function readPackage(projectDir: string): GeneratedPackage {
  const file = path.join(projectDir, 'package.json');
  if (!fs.existsSync(file)) return {};
  return JSON.parse(fs.readFileSync(file, 'utf8')) as GeneratedPackage;
}

async function main(): Promise<void> {
  const { projectName, template, force, help } = parseCliArgs(process.argv);

  const engine = createEngine();
  const templates = engine.listTemplates();

  if (help) {
    printHelp(templates, DEFAULT_TEMPLATE);
    return;
  }

  printBanner();

  if (!projectName) {
    console.error(colorize('Error: Project name is required', 'red'));
    console.log('');
    printHelp(templates, DEFAULT_TEMPLATE);
    process.exit(1);
  }

  if (!PROJECT_NAME.test(projectName)) {
    console.error(
      colorize(
        'Error: Project name can only contain letters, numbers, hyphens, and underscores',
        'red'
      )
    );
    process.exit(1);
  }

  const templateName = template || DEFAULT_TEMPLATE;
  printTemplates(templates, DEFAULT_TEMPLATE);

  const selectedTemplate = engine.getTemplate(templateName);
  if (!selectedTemplate) {
    console.error(colorize(`Error: Template "${templateName}" not found`, 'red'));
    console.log(`Available: ${templates.map((t) => colorize(t.name, 'cyan')).join(', ')}\n`);
    process.exit(1);
  }

  const variables: Record<string, string> = {};
  for (const v of selectedTemplate.variables) {
    if (v.default !== undefined) {
      variables[v.name] = v.default;
    }
  }

  const promptResult: PromptResult = {
    projectName,
    template: templateName,
    variables,
  };

  try {
    const result = await generateProject(promptResult, undefined, { force });
    printSuccess(projectName, result, nextSteps(projectName, readPackage(result.projectDir)));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(colorize(`Error: ${message}`, 'red'));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(colorize(`Unexpected error: ${err}`, 'red'));
  process.exit(1);
});
