/**
 * The plugin installer. `PluginInstaller` is what a product uses; everything
 * else here is what it is made of, exported for products that need a part on
 * its own — a CLI that parses a source string before asking a question about
 * it, for instance.
 */
export { PluginInstaller } from './installer.js';
export type {
  PluginInstallerOptions,
  InstallOptions,
  InstallPhase,
  InstallProgress,
  UpdateResult,
  SourceInspection,
} from './installer.js';
export { SourceRegistry } from './sources.js';
export {
  readPluginDependencies,
  dependenciesOf,
  providedPackageNames,
  uninstalledDependencies,
  uninstalledDependenciesWarning,
  missingPackageName,
  missingDependencyHint,
} from '../dependencies.js';
export {
  parsePluginSource,
  normalizePluginSource,
  describePluginSource,
  validateSubdir,
  pluginNameFromPackageName,
  stripNpmVersion,
  NPM_PACKAGE_NAME_PATTERN,
  NPM_VERSION_CHARS,
} from './source.js';
export type { ParseOptions } from './source.js';
export {
  PLUGIN_INDEX_VERSION,
  readPluginIndex,
  normalizePluginIndex,
  loadPluginIndexDocument,
  loadPluginIndex,
  findIndexEntry,
  searchPluginIndex,
  formatPluginIndex,
} from './plugin-index.js';
export type { LoadPluginIndexOptions } from './plugin-index.js';
export {
  PluginInstallerError,
  PluginSourceError,
  PluginNotFoundError,
  PluginInvalidError,
  PluginIntegrityError,
  PluginAcquireError,
  PluginAlreadyInstalledError,
  PluginNotInstalledError,
  PluginDependenciesFailedError,
} from './errors.js';
export type {
  PluginSource,
  PluginSourceType,
  BuiltinSourceType,
  GitSource,
  NpmSource,
  LocalSource,
  UrlSource,
  IndexSource,
  CustomSource,
  PluginIndexEntry,
  PluginIndexDocument,
  PluginIndexInput,
  PluginCandidate,
  PluginDependency,
  InstalledPlugin,
  InstalledDependency,
  InstallIo,
  AcquireContext,
  AcquireResult,
  SourceAcquirer,
  AnySourceAcquirer,
} from './types.js';
