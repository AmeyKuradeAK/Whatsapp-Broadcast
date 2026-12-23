// Session ids, signed cookie values and CSRF tokens. The session record itself lives in
// DynamoDB (packages/db); this module only makes and checks the opaque values.

import { randomBytes } from 'node:crypto';
import { constantTimeEqual, hmacSha256Hex } from './hmac.ts';

const SESSION_ID_BYTES = 32; // 256 bits
const CSRF_BYTES = 32;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SIGNED_PATTERN = /^([A-Za-z0-9_-]{43})\.([0-9a-f]{64})$/;

/** A new 256-bit random session id, base64url without padding (43 characters). */
export function newSessionId(random: (bytes: number) => Buffer = randomBytes): string {
  return random(SESSION_ID_BYTES).toString('base64url');
}

/** A new per-session CSRF token. The API checks it on every state-changing request. */
export function newCsrfToken(random: (bytes: number) => Buffer = randomBytes): string {
  return random(CSRF_BYTES).toString('base64url');
}

export function isWellFormedSessionId(value: string): boolean {
  return SESSION_ID_PATTERN.test(value);
}

/** Sign a session id for the cookie: "<id>.<hmac-hex>". The HMAC key is a server secret. */
export function signSessionCookie(sessionId: string, key: Uint8Array): string {
  if (!isWellFormedSessionId(sessionId)) {
    throw new Error('Session id is malformed');
  }
  return `${sessionId}.${hmacSha256Hex(key, sessionId)}`;
}

/** Return the session id when the cookie signature is valid, otherwise undefined. */
export function verifySessionCookie(value: string, key: Uint8Array): string | undefined {
  const match = SIGNED_PATTERN.exec(value);
  if (!match) return undefined;
  const sessionId = match[1];
  const given = match[2];
  if (!sessionId || !given) return undefined;
  const expected = hmacSha256Hex(key, sessionId);
  return constantTimeEqual(given, expected) ? sessionId : undefined;
}

/** Compare a stored CSRF token with the one a request sent. Empty values never match. */
export function csrfMatches(expected: string, given: string | undefined): boolean {
  if (!given || expected.length === 0) return false;
  return constantTimeEqual(expected, given);
}
