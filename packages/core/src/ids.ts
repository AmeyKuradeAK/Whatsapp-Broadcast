// Identifier helpers. Uses node:crypto only.
//
// - ULID: 26 characters, 48-bit millisecond time then 80 random bits, Crockford
//   base32. Sorts by creation time. Not monotonic within the same millisecond.
// - Tenant id: 12 random Crockford base32 characters (plan 4.2).
// - Contact key: "c_" plus the first 22 characters of base32(HMAC-SHA256(pepper,
//   E.164)), so no raw phone number ever appears in a key (plan 4.2).

import { createHmac, randomBytes } from 'node:crypto';
import { isE164 } from './phone.ts';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const MAX_ULID_TIME_MS = 2 ** 48 - 1;
const TENANT_ID_LENGTH = 12;
const CONTACT_KEY_CHARS = 22;

/**
 * Encode bytes as Crockford base32. Emits one character per complete 5-bit group,
 * then one padded character for any remaining bits. Taking a prefix of the output
 * therefore equals the first bits of the input.
 */
export function base32Crockford(bytes: Uint8Array): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD.charAt((buffer >>> bits) & 31);
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) {
    out += CROCKFORD.charAt((buffer << (5 - bits)) & 31);
  }
  return out;
}

/** A ULID. `timeMs` defaults to now; `random` must be 10 bytes. */
export function ulid(timeMs: number = Date.now(), random: Uint8Array = randomBytes(10)): string {
  if (!Number.isInteger(timeMs) || timeMs < 0 || timeMs > MAX_ULID_TIME_MS) {
    throw new RangeError('ULID time is out of range');
  }
  if (random.length !== 10) {
    throw new RangeError('ULID needs exactly 10 random bytes');
  }
  let time = timeMs;
  let timePart = '';
  for (let i = 0; i < 10; i += 1) {
    timePart = CROCKFORD.charAt(time % 32) + timePart;
    time = Math.floor(time / 32);
  }
  return timePart + base32Crockford(random);
}

/** A new random tenant id (12 characters, not derived from any tenant data). */
export function tenantId(random: Uint8Array = randomBytes(8)): string {
  return base32Crockford(random).slice(0, TENANT_ID_LENGTH);
}

/**
 * The stored key for a contact. The caller passes the E.164 number, and the pepper
 * is a per-tenant secret, so the key cannot be recomputed from a phone list alone.
 */
export function contactKey(pepper: string, e164: string): string {
  if (pepper.length === 0) {
    throw new Error('Contact key pepper is empty');
  }
  if (!isE164(e164)) {
    throw new Error('Contact key needs a strict E.164 number');
  }
  const digest = createHmac('sha256', pepper).update(e164, 'utf8').digest();
  return `c_${base32Crockford(digest).slice(0, CONTACT_KEY_CHARS)}`;
}
