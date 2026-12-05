import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { sha256Hex, verifyIntegrity } from '../../../src/plugin/installer/integrity.js';

const DATA = Buffer.from('the quick brown fox\n', 'utf8');
const UNKNOWN = Buffer.from('something else', 'utf8');

function digest(algo: string, data: Buffer = DATA, encoding: 'hex' | 'base64' = 'hex'): string {
  return createHash(algo).update(data).digest(encoding);
}

describe('sha256Hex', () => {
  it('matches node:crypto', () => {
    expect(sha256Hex(DATA)).toBe(digest('sha256'));
    expect(sha256Hex(DATA)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('verifyIntegrity', () => {
  it('accepts an SRI sha512 base64 value', () => {
    expect(verifyIntegrity(DATA, `sha512-${digest('sha512', DATA, 'base64')}`)).toBe(true);
  });

  it('accepts an SRI sha256 base64 value', () => {
    expect(verifyIntegrity(DATA, `sha256-${digest('sha256', DATA, 'base64')}`)).toBe(true);
  });

  it('accepts sha256-<hex>', () => {
    expect(verifyIntegrity(DATA, `sha256-${digest('sha256')}`)).toBe(true);
  });

  it('accepts bare hex for sha1, sha256, sha384 and sha512 (length picks the algorithm)', () => {
    expect(verifyIntegrity(DATA, digest('sha1'))).toBe(true);
    expect(verifyIntegrity(DATA, digest('sha256'))).toBe(true);
    expect(verifyIntegrity(DATA, digest('sha384'))).toBe(true);
    expect(verifyIntegrity(DATA, digest('sha512'))).toBe(true);
  });

  it('rejects a bare digest of a length that maps to no algorithm', () => {
    const odd = digest('sha256').slice(0, 62);

    expect(verifyIntegrity(DATA, odd)).toBe(false);
  });

  it('rejects a hex value paired with the wrong algorithm name', () => {
    expect(verifyIntegrity(DATA, `sha512-${digest('sha256')}`)).toBe(false);
  });

  it('accepts several alternatives when at least one matches', () => {
    const ok1 = `sha1-${digest('sha1', DATA, 'base64')}`;
    const ok2 = `sha256-${digest('sha256')}`;
    const bad = `sha256-${digest('sha256', UNKNOWN)}`;

    expect(verifyIntegrity(DATA, `${bad} ${ok1}`)).toBe(true);
    expect(verifyIntegrity(DATA, `${bad}   ${bad}\t${ok2}`)).toBe(true);
    expect(verifyIntegrity(DATA, ok1)).toBe(true);
  });

  it('rejects when every alternative is wrong', () => {
    const bad1 = `sha512-${digest('sha512', UNKNOWN, 'base64')}`;
    const bad2 = digest('sha256', UNKNOWN);

    expect(verifyIntegrity(DATA, `${bad1} ${bad2}`)).toBe(false);
  });

  it('rejects a wrong value', () => {
    expect(verifyIntegrity(DATA, `sha512-${digest('sha512', UNKNOWN, 'base64')}`)).toBe(false);
    expect(verifyIntegrity(DATA, digest('sha256', UNKNOWN))).toBe(false);
  });

  it('returns false for empty, garbage and unknown algorithms instead of throwing', () => {
    for (const value of [
      '',
      '   ',
      'garbage',
      'deadbeef',
      `md5-${digest('md5', DATA, 'base64')}`,
      'sha3-abc',
      'sha256',
      'sha256-',
      `sha256-${'z'.repeat(44)}`,
      `sha512-${digest('sha256')}`,
      'not-an-integrity',
    ]) {
      expect(verifyIntegrity(DATA, value)).toBe(false);
    }
  });

  it('returns false for values that are not strings', () => {
    expect(verifyIntegrity(DATA, undefined as unknown as string)).toBe(false);
    expect(verifyIntegrity(DATA, null as unknown as string)).toBe(false);
  });

  it('treats object property names in the algorithm position as unknown algorithms', () => {
    for (const algo of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(verifyIntegrity(DATA, `${algo}-${digest('sha256', DATA, 'base64')}`)).toBe(false);
    }
  });

  it('reads a 64-character value after sha384- as base64, the way SRI spells it', () => {
    // sha384 base64 is 64 characters, the same length as a sha256 hex digest.
    const base64 = digest('sha384', DATA, 'base64');
    expect(base64).toHaveLength(64);
    expect(verifyIntegrity(DATA, `sha384-${base64}`)).toBe(true);
    expect(verifyIntegrity(DATA, `sha384-${digest('sha256', DATA)}`)).toBe(false);
  });
});
