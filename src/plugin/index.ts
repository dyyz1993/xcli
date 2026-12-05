// Helpers shared by plugin installers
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
