/**
 * Access gate — the install-time use of the access report.
 *
 * A plugin whose report is not `low` risk is not loaded until someone has seen
 * the report and agreed:
 *
 *   - a terminal: the report is printed and the person is asked
 *   - no terminal (a script, an agent, a command chain): the install fails with
 *     the report in the error; re-running with `--yes` is the explicit consent
 *   - a local directory is code the user has in front of them: disclosed, not asked
 *   - a reviewed listing that is merely medium risk: disclosed, not asked
 *
 * The gate runs inside the installer, after the files are downloaded and
 * verified and before they are moved into the plugins directory, so every
 * source kind passes through it and a declined plugin never lands.
 */
import { createInterface } from 'node:readline/promises';
import { analyzePlugin, formatAccessReport, type PluginAccessReport } from './access-report.js';

/** The report was shown and the person said no */
export class PluginAccessDeclinedError extends Error {
  readonly code = 'PLUGIN_ACCESS_DECLINED';
  constructor(name: string) {
    super(`Installation of "${name}" cancelled: the access report was declined.`);
    this.name = 'PluginAccessDeclinedError';
  }
}

/** Nobody can answer a prompt here; the caller has to pass `--yes` after reading the report */
export class PluginAccessConfirmationRequiredError extends Error {
  readonly code = 'PLUGIN_ACCESS_CONFIRMATION_REQUIRED';
  constructor(
    name: string,
    readonly report: PluginAccessReport,
    productName?: string
  ) {
    super(
      `"${name}" is not installed yet — its access risk is ${report.risk} and nobody confirmed it.\n` +
        `${formatAccessReport(report, { indent: '  ' })}\n` +
        `Read the report above. To accept it, re-run the install with --yes.` +
        (productName ? ` To only look, use ${productName} plugin inspect.` : '')
    );
    this.name = 'PluginAccessConfirmationRequiredError';
  }
}

export interface AccessGateIo {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream & { isTTY?: boolean };
}

export interface AccessGateOptions {
  /** directory of the plugin as installed */
  dir: string;
  /** where the files came from (`local`, `npm`, `git`, `url`, an index…); `local` is never prompted */
  source: string;
  /**
   * The listing this came from was reviewed (for example a plugin index entry
   * flagged as reviewed by a maintainer). Medium risk is then disclosed without
   * a prompt; high risk is never waived.
   */
  reviewed?: boolean;
  /** the caller read the report and accepts it */
  yes?: boolean;
  /** defaults to the process streams; tests pass their own */
  io?: AccessGateIo;
  /** the package.json key that holds the plugin metadata; passed to `analyzePlugin` */
  metadataField?: string;
  /** extra hosts that are package infrastructure rather than user sites; passed to `analyzePlugin` */
  infrastructureHosts?: string[];
  /** declared permissions from outside the plugin (an index entry); passed to `analyzePlugin` */
  declaredPermissions?: string[];
  /** the CLI's name, only used to word the `plugin inspect` hints; no hint is given without it */
  productName?: string;
}

function summary(report: PluginAccessReport): string {
  const parts = [
    report.usesLoginState ? 'your logged-in sessions' : '',
    ...report.capabilities.map((c) => c.id),
  ].filter(Boolean);
  return parts.length ? `it gets ${parts.join(', ')}` : 'it needs no special access';
}

function isYes(answer: string): boolean {
  return /^(?:y|yes)$/i.test(answer.trim());
}

/**
 * Throw unless a plugin with medium or high access risk has been accepted.
 * Returns the report so callers can print or persist it.
 */
export async function gateOnPluginAccess(opts: AccessGateOptions): Promise<PluginAccessReport> {
  const report = analyzePlugin(opts.dir, {
    metadataField: opts.metadataField,
    infrastructureHosts: opts.infrastructureHosts,
    declaredPermissions: opts.declaredPermissions,
  });
  if (report.risk === 'low') return report;

  const io = opts.io ?? { input: process.stdin, output: process.stderr };
  const interactive = io.input.isTTY === true && io.output.isTTY === true;

  if (opts.source === 'local') {
    if (report.risk === 'high' && opts.yes !== true) {
      const why = opts.productName ? ` ${opts.productName} plugin inspect <dir> shows why.` : '';
      io.output.write(`Note: "${report.name}" has high access risk (${summary(report)}).${why}\n`);
    }
    return report;
  }

  // Reviewed and merely medium (the usual shape of a site plugin: login state,
  // a download folder): say what it gets and go on.
  if (report.risk === 'medium' && opts.reviewed === true) {
    io.output.write(`"${report.name}" is reviewed; ${summary(report)}.\n`);
    return report;
  }

  if (opts.yes === true) {
    io.output.write(
      `Installing "${report.name}" — access risk ${report.risk}, accepted with --yes (${summary(report)}).\n`
    );
    return report;
  }

  if (!interactive) {
    throw new PluginAccessConfirmationRequiredError(report.name, report, opts.productName);
  }

  io.output.write(`\n${formatAccessReport(report)}\n\n`);
  const rl = createInterface({ input: io.input, output: io.output });
  let answer: string;
  try {
    answer = await rl.question(`Install "${report.name}" anyway? [y/N] `);
  } finally {
    rl.close();
  }
  if (!isYes(answer)) throw new PluginAccessDeclinedError(report.name);
  return report;
}
