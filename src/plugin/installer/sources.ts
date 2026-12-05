import type { AnySourceAcquirer, PluginSource, SourceAcquirer } from './types.js';

const KIND_PATTERN = /^[a-z][a-z0-9-]*$/;

/**
 * The source kinds an installer knows: the built-in `git`, `npm`, `local` and
 * `url`, and whatever a product registers on top.
 *
 * A kind is only responsible for bringing a plugin's files into a staging
 * directory (`SourceAcquirer`). What happens afterwards — verification, the
 * access gate, moving the directory into place, the manifest — is the same
 * for every kind and is not the kind's to change. That is what keeps a custom
 * source from becoming a second installer: a product teaches the installer
 * where to get files from, and gets the same guarantees as the built-ins.
 *
 * A product may also replace a built-in kind — the same name registers over
 * it — for example to route package downloads through a proxy of its own.
 */
export class SourceRegistry {
  private readonly acquirers = new Map<string, AnySourceAcquirer>();

  constructor(sources: Readonly<Record<string, AnySourceAcquirer>> = {}) {
    for (const [kind, acquirer] of Object.entries(sources)) this.register(kind, acquirer);
  }

  /**
   * Register how to get a plugin from sources of `kind`.
   *
   * The handler's own parameter type decides what it is given, so a handler
   * for a product's kind declares that kind's shape and gets it typed.
   */
  register<S extends PluginSource = PluginSource>(kind: string, acquirer: SourceAcquirer<S>): this {
    validateKind(kind);
    if (typeof acquirer !== 'function') {
      throw new TypeError(`Source kind "${kind}": the acquirer must be a function`);
    }
    this.acquirers.set(kind, acquirer as AnySourceAcquirer);
    return this;
  }

  /** Forget a kind, built-in or not. Installing from it then fails with a clear error. */
  unregister(kind: string): boolean {
    return this.acquirers.delete(kind);
  }

  /** The kind's acquirer, to be called with a source of that kind only. */
  get(kind: string): SourceAcquirer | undefined {
    return this.acquirers.get(kind) as SourceAcquirer | undefined;
  }

  has(kind: string): boolean {
    return this.acquirers.has(kind);
  }

  /** Every known kind, in registration order. */
  kinds(): string[] {
    return [...this.acquirers.keys()];
  }
}

function validateKind(kind: string): void {
  if (typeof kind !== 'string' || !KIND_PATTERN.test(kind)) {
    throw new TypeError(
      `Invalid source kind ${JSON.stringify(kind)}: use lower-case letters, digits and "-"`
    );
  }
}
