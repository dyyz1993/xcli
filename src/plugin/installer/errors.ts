/**
 * Errors the installer throws. Each carries a `code`, so a CLI can tell them
 * apart without matching on message text. The access gate has its own two
 * (PluginAccessDeclinedError, PluginAccessConfirmationRequiredError).
 */

/** Base class; not thrown directly. */
export class PluginInstallerError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** The source does not make sense: unknown kind, malformed URL, unusable name. */
export class PluginSourceError extends PluginInstallerError {
  constructor(message: string) {
    super('PLUGIN_SOURCE_INVALID', message);
  }
}

/** The plugin is not where the source says: nothing answers under that name or at that URL. */
export class PluginNotFoundError extends PluginInstallerError {
  constructor(message: string) {
    super('PLUGIN_NOT_FOUND', message);
  }
}

/** The files arrived but are not a plugin: no `index.ts` or `index.js` where the loader looks. */
export class PluginInvalidError extends PluginInstallerError {
  constructor(message: string) {
    super('PLUGIN_INVALID', message);
  }
}

/** A download did not match the digest it was expected to have. */
export class PluginIntegrityError extends PluginInstallerError {
  constructor(message: string) {
    super('PLUGIN_INTEGRITY_MISMATCH', message);
  }
}

/** Something went wrong while getting the files; the cause is attached. */
export class PluginAcquireError extends PluginInstallerError {
  constructor(
    message: string,
    readonly cause: unknown
  ) {
    super('PLUGIN_ACQUIRE_FAILED', message);
  }
}

/**
 * A plugin's dependencies could not be installed (`installDependencies`):
 * npm failed, a package npm accepted did not arrive, or one arrived as a
 * link. The cause is attached. Nothing of the plugin landed.
 */
export class PluginDependenciesFailedError extends PluginInstallerError {
  constructor(
    message: string,
    readonly cause: unknown
  ) {
    super('PLUGIN_DEPENDENCIES_FAILED', message);
  }
}

/** A plugin with that name is already installed; `update` or `force` is the way to replace it. */
export class PluginAlreadyInstalledError extends PluginInstallerError {
  constructor(
    readonly name: string,
    readonly path: string
  ) {
    super(
      'PLUGIN_ALREADY_INSTALLED',
      `"${name}" is already installed at ${path}. Update it or pass force to replace it.`
    );
  }
}

/** Nothing is installed under that name. */
export class PluginNotInstalledError extends PluginInstallerError {
  constructor(
    readonly name: string,
    pluginsDir: string
  ) {
    super('PLUGIN_NOT_INSTALLED', `"${name}" is not installed in ${pluginsDir}.`);
  }
}
