// X-Hub-Signature-256 check for webhook bodies. Meta signs the raw bytes with the app secret, so
// verify before parsing. This package imports only @wbsaas/core, so it keeps its own copy of the
// check instead of importing @wbsaas/security.
import { createHmac, timingSafeEqual } from 'node:crypto';

const PREFIX = 'sha256=';
const HEX_DIGEST = /^sha256=[0-9a-f]{64}$/;

export function verifyMetaSignature(
  appSecret: string,
  rawBody: string | Uint8Array,
  header: string | null | undefined,
): boolean {
  if (header === null || header === undefined || !HEX_DIGEST.test(header)) {
    return false;
  }
  const expected = Buffer.from(
    PREFIX + createHmac('sha256', appSecret).update(rawBody).digest('hex'),
  );
  const received = Buffer.from(header);
  return expected.length === received.length && timingSafeEqual(expected, received);
}
