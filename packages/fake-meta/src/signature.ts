// X-Hub-Signature-256 helpers for the fake server. The fake only needs these two functions,
// so it keeps its own copy instead of importing @wbsaas/meta (that would create a Turbo cycle:
// meta's tests import this package).
import { createHmac, timingSafeEqual } from 'node:crypto';

const PREFIX = 'sha256=';

/** The header value Meta sends: `sha256=` plus HMAC-SHA256 of the raw body keyed by the app secret. */
export function signPayload(appSecret: string, rawBody: string | Uint8Array): string {
  return PREFIX + createHmac('sha256', appSecret).update(rawBody).digest('hex');
}

/** Constant-time check of a signature header against the raw body bytes. */
export function verifySignature(
  appSecret: string,
  rawBody: string | Uint8Array,
  header: string | null | undefined,
): boolean {
  if (!header?.startsWith(PREFIX)) {
    return false;
  }
  const expected = Buffer.from(signPayload(appSecret, rawBody));
  const received = Buffer.from(header);
  return expected.length === received.length && timingSafeEqual(expected, received);
}
