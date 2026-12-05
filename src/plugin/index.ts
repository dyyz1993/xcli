export type {
  PluginInstallerType,
  InstallOptions,
  PluginInstance as InstalledPluginInstance,
  PluginInstaller,
} from './plugin-installer.js';

export { LocalInstaller } from './installers/local-installer.js';
export { NpmInstaller } from './installers/npm-installer.js';
export { GitInstaller } from './installers/git-installer.js';
export { UrlInstaller } from './installers/url-installer.js';
export { BuiltinInstaller } from './installers/builtin-installer.js';

export { PluginInstallerRegistry } from './plugin-installer-registry.js';
export type { InstallerRegistryConfig } from './plugin-installer-registry.js';

// Utility functions for plugin installation
export {
  downloadToFile,
  extractTarGz,
  flattenPackageRoot,
  verifyPlugin,
  safeCleanup,
} from './installers/index.js';
export type { PluginVerifyResult, VerifyPluginOptions } from './installers/index.js';

export { detectSourceType, deriveName } from './installers/detect-source.js';
export type { SourceType } from './installers/detect-source.js';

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
