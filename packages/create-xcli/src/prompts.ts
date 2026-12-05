export interface PromptResult {
  projectName: string;
  template: string;
  variables: Record<string, string>;
}

export interface CliArgs {
  projectName: string | undefined;
  template: string | undefined;
  force: boolean;
  help: boolean;
  extras: string[];
}

export function parseCliArgs(argv: string[]): CliArgs {
  const args = argv.slice(2);
  let projectName: string | undefined;
  let template: string | undefined;
  let force = false;
  let help = false;
  const extras: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--template' || arg === '-t') {
      template = args[++i];
    } else if (arg?.startsWith('--template=')) {
      template = arg.split('=')[1];
    } else if (arg === '--force' || arg === '-f') {
      force = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg && !arg.startsWith('-')) {
      if (!projectName) {
        projectName = arg;
      } else {
        extras.push(arg);
      }
    }
  }

  return { projectName, template, force, help, extras };
}

const COLORS = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  green: '\x1b[32m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  yellow: '\x1b[33m',
  red: '\x1b[31]',
  dim: '\x1b[2m',
};

function colorize(text: string, color: keyof typeof COLORS): string {
  return `${COLORS[color]}${text}${COLORS.reset}`;
}

export { colorize, COLORS };

export function printBanner(): void {
  console.log('');
  console.log(colorize('  ╔══════════════════════════════╗', 'cyan'));
  console.log(colorize('  ║    Create XCLI Project       ║', 'cyan'));
  console.log(colorize('  ╚══════════════════════════════╝', 'cyan'));
  console.log('');
}

function listTemplates(
  templates: Array<{ name: string; description: string }>,
  defaultName: string
): void {
  for (const t of templates) {
    const marker = t.name === defaultName ? colorize(' (default)', 'dim') : '';
    console.log(`  ${colorize(t.name, 'green')}  -  ${t.description}${marker}`);
  }
}

export function printTemplates(
  templates: Array<{ name: string; description: string }>,
  defaultName: string
): void {
  console.log(colorize('Available templates:', 'bold'));
  console.log('');
  listTemplates(templates, defaultName);
  console.log('');
}

export function printHelp(
  templates: Array<{ name: string; description: string }>,
  defaultName: string
): void {
  console.log(colorize('Usage:', 'bold'));
  console.log(`  ${colorize('npm create xcli@latest <project-name>', 'cyan')}`);
  console.log(
    `  ${colorize('npm create xcli@latest <project-name> -- --template <template>', 'cyan')}`
  );
  console.log('');
  console.log(colorize('Options:', 'bold'));
  console.log(
    `  ${colorize('--template, -t <name>', 'green')}  Which template to generate (default: ${defaultName})`
  );
  console.log(
    `  ${colorize('--force, -f', 'green')}           Generate into a directory that is not empty`
  );
  console.log(`  ${colorize('--help, -h', 'green')}            This text`);
  console.log('');
  console.log(colorize('Templates:', 'bold'));
  listTemplates(templates, defaultName);
  console.log('');
}

/** The part of a generated package.json that decides what to type next. */
export interface GeneratedPackage {
  scripts?: Record<string, string>;
  bin?: string | Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

/** What to type next, read from the package.json that was just written: only what its scripts can do. */
export function nextSteps(projectName: string, pkg: GeneratedPackage): string[] {
  const steps = [`cd ${projectName}`];
  const scripts = pkg.scripts ?? {};
  const hasDependencies =
    Object.keys(pkg.dependencies ?? {}).length > 0 ||
    Object.keys(pkg.devDependencies ?? {}).length > 0;

  if (hasDependencies) steps.push('npm install');
  if (scripts.build) steps.push('npm run build');
  if (scripts.start) steps.push('npm start');
  else if (pkg.bin) {
    steps.push(`node ${typeof pkg.bin === 'string' ? pkg.bin : Object.values(pkg.bin)[0]} --help`);
  } else if (scripts.dev) steps.push('npm run dev');
  return steps;
}

export function printSuccess(
  projectName: string,
  result: { files: string[]; skipped: string[]; overwritten: string[] },
  steps: string[]
): void {
  console.log('');
  console.log(colorize('✓ Project created successfully!', 'green'));
  console.log('');
  console.log(colorize(`  ${projectName}`, 'bold'));
  console.log(colorize(`  Generated ${result.files.length} file(s)`, 'blue'));

  if (result.overwritten.length > 0) {
    console.log(colorize(`  Replaced ${result.overwritten.length} existing file(s)`, 'yellow'));
  }
  if (result.skipped.length > 0) {
    console.log(colorize(`  Skipped ${result.skipped.length} existing file(s)`, 'yellow'));
  }

  console.log('');
  console.log(colorize('Next steps:', 'bold'));
  for (const step of steps) {
    console.log(`  ${colorize(step, 'cyan')}`);
  }
  console.log('');
}
