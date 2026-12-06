/**
 * This package's version, as its package.json states it. Two places hold it
 * because the bundle cannot read package.json at run time without dragging the
 * file along; `__tests__/unit/version.test.ts` fails when they differ, and the
 * artifact smoke reads it back from the build.
 */
export const CORE_VERSION = '0.23.0';
