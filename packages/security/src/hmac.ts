// HMAC helpers: constant-time comparison and webhook signature checks over the raw bytes.
// The signature is verified before the body is parsed, so parsing can never change what is
// checked.

import { createHmac, timingSafeEqual } from 'node:crypto';

const SIGNATURE_PREFIX = 'sha256=';
const HEX_SHA256 = /^[0-9a-f]{64}$/;

/** Compare two strings or byte arrays without leaking the position of the first difference. */
export function constantTimeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
  const left = typeof a === 'string' ? Buffer.from(a, 'utf8') : Buffer.from(a);
  const right = typeof b === 'string' ? Buffer.from(b, 'utf8') : Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** HMAC-SHA256 as lowercase hex. */
export function hmacSha256Hex(key: string | Uint8Array, data: string | Uint8Array): string {
  return createHmac('sha256', key).update(data).digest('hex');
}

/** The value Meta sends in X-Hub-Signature-256 for a body: "sha256=" plus the hex digest. */
export function signMetaPayload(appSecret: string, rawBody: Uint8Array): string {
  return `${SIGNATURE_PREFIX}${hmacSha256Hex(appSecret, rawBody)}`;
}

/**
 * Check an X-Hub-Signature-256 header against the raw request body. Returns false for a missing
 * or malformed header, never throws.
 */
export function verifyMetaSignature(
  appSecret: string,
  rawBody: Uint8Array,
  header: string | undefined,
): boolean {
  if (!header?.startsWith(SIGNATURE_PREFIX)) return false;
  const given = header.slice(SIGNATURE_PREFIX.length).trim();
  if (!HEX_SHA256.test(given)) return false;
  return constantTimeEqual(given, hmacSha256Hex(appSecret, rawBody));
}
