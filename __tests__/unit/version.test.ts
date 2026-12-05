import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CORE_VERSION } from '../../src/version.js';

describe('CORE_VERSION', () => {
  it('is the version package.json states', () => {
    const file = fileURLToPath(new URL('../../package.json', import.meta.url));
    const { version } = JSON.parse(readFileSync(file, 'utf8')) as { version: string };

    // The bundle cannot read package.json at run time, so the number is
    // written into the source; a release that bumps one and not the other
    // stops here. So does a scaffolded project's dependency on the framework.
    expect(CORE_VERSION).toBe(version);
  });
});
