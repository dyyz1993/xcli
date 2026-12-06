// The plugin installer, and the parts a product may need on their own
export * from './installer/index.js';
export { downloadToFile } from './installer/download.js';
export type { DownloadOptions, DownloadResult } from './installer/download.js';

// Helpers kept from the earlier installers
export { extractTarGz, flattenPackageRoot, safeCleanup } from './installer/archive.js';
export { verifyPlugin } from './installer/verify.js';
export type { PluginVerifyResult, VerifyPluginOptions } from './installer/verify.js';

export { analyzePlugin, formatAccessReport } from './access-report.js';
export type {
  PluginAccessReport,
  CapabilityFinding,
  CapabilityId,
  AccessRisk,
  AnalyzeOptions,
} from './access-report.js';

export {
  gateOnPluginAccess,
  PluginAccessDeclinedError,
  PluginAccessConfirmationRequiredError,
} from './access-gate.js';
export type { AccessGateIo, AccessGateOptions } from './access-gate.js';

// What a plugin declares under `dependencies`, and what of it nothing installed
export {
  readPluginDependencies,
  dependenciesOf,
  providedPackageNames,
  uninstalledDependencies,
  uninstalledDependenciesWarning,
  missingPackageName,
  missingDependencyHint,
} from './dependencies.js';
export type { PluginDependency } from './dependencies.js';
