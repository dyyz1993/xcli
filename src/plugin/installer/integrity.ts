import { createHash, timingSafeEqual } from 'node:crypto';

/** Lowercase hex SHA-256 of `data`. */
export function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Digest sizes of the algorithms an integrity value may name. */
const ALGO_BYTES = new Map<string, number>([
  ['sha1', 20],
  ['sha256', 32],
  ['sha384', 48],
  ['sha512', 64],
]);

function digestEquals(expected: Buffer, actual: Buffer): boolean {
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

function hexOfLength(value: string, bytes: number): Buffer | undefined {
  return /^[0-9a-fA-F]+$/.test(value) && value.length === bytes * 2
    ? Buffer.from(value, 'hex')
    : undefined;
}

function base64OfLength(value: string, bytes: number): Buffer | undefined {
  const decoded = Buffer.from(value, 'base64');
  const unpadded = (s: string): string => s.replace(/=+$/, '');
  return decoded.length === bytes && unpadded(decoded.toString('base64')) === unpadded(value)
    ? decoded
    : undefined;
}

function checkToken(data: Buffer, token: string): boolean {
  const dash = token.indexOf('-');
  // Without a dash the token is a bare hex digest and its length picks the algorithm.
  const algo = dash === -1 ? bareHexAlgo(token) : token.slice(0, dash).toLowerCase();
  const bytes = algo === undefined ? undefined : ALGO_BYTES.get(algo);
  if (algo === undefined || bytes === undefined) return false;

  const encoded = dash === -1 ? token : token.slice(dash + 1);
  // SRI spells its digest in base64; a hex digest of the right length is accepted too.
  const expected =
    dash === -1
      ? hexOfLength(encoded, bytes)
      : (base64OfLength(encoded, bytes) ?? hexOfLength(encoded, bytes));
  return expected !== undefined && digestEquals(expected, createHash(algo).update(data).digest());
}

function bareHexAlgo(token: string): string | undefined {
  if (!/^[0-9a-fA-F]+$/.test(token)) return undefined;
  return [...ALGO_BYTES].find(([, bytes]) => bytes * 2 === token.length)?.[0];
}

/**
 * An integrity value as it may be shown in a message: its algorithm and the
 * first characters of its digest — not all of it, and never a bare secret.
 */
export function describeIntegrity(integrity: string): string {
  const token = integrity.trim().split(/\s+/)[0] ?? '';
  const dash = token.indexOf('-');
  const algo = dash === -1 ? 'hex digest' : token.slice(0, dash);
  return `${algo} ${token.slice(0, 16)}…`;
}

/**
 * Check `data` against an integrity value.
 *
 * Accepts any number of space-separated alternatives and returns true when at
 * least one matches. Forms: SRI `<algo>-<base64>` and `<algo>-<hex>` with
 * `algo` one of sha1 | sha256 | sha384 | sha512, or a bare hex digest whose
 * length selects the algorithm. Never throws; anything unrecognised is false.
 */
export function verifyIntegrity(data: Buffer, integrity: string): boolean {
  if (typeof integrity !== 'string') return false;
  try {
    return integrity
      .split(/\s+/)
      .filter((token) => token.length > 0)
      .some((token) => checkToken(data, token));
  } catch {
    return false;
  }
}
