import { describe, expect, it } from 'vitest';
import {
  constantTimeEqual,
  csrfMatches,
  isWellFormedSessionId,
  newCsrfToken,
  newSessionId,
  signMetaPayload,
  signSessionCookie,
  verifyMetaSignature,
  verifySessionCookie,
} from '../src/index.ts';

const APP_SECRET = 'test-app-secret-0123456789';
const BODY = new TextEncoder().encode(
  '{"entry":[{"id":"1"}],"object":"whatsapp_business_account"}',
);

describe('constantTimeEqual', () => {
  it('is true only for equal values', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
  });

  it('is false for different lengths without throwing', () => {
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
    expect(constantTimeEqual(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });

  it('compares bytes as well as strings', () => {
    expect(constantTimeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
  });
});

describe('Meta webhook signature', () => {
  it('accepts a signature computed over the same raw bytes', () => {
    const header = signMetaPayload(APP_SECRET, BODY);
    expect(header.startsWith('sha256=')).toBe(true);
    expect(verifyMetaSignature(APP_SECRET, BODY, header)).toBe(true);
  });

  it('rejects a body with one byte changed', () => {
    const header = signMetaPayload(APP_SECRET, BODY);
    const changed = new Uint8Array(BODY);
    changed[10] = (changed[10] ?? 0) ^ 0x20;
    expect(verifyMetaSignature(APP_SECRET, changed, header)).toBe(false);
  });

  it('rejects the same JSON re-serialised with different whitespace', () => {
    const header = signMetaPayload(APP_SECRET, BODY);
    const reserialised = new TextEncoder().encode(
      JSON.stringify(JSON.parse(new TextDecoder().decode(BODY)), null, 2),
    );
    expect(verifyMetaSignature(APP_SECRET, reserialised, header)).toBe(false);
  });

  it('rejects a wrong secret, a missing header and a malformed header', () => {
    const header = signMetaPayload(APP_SECRET, BODY);
    expect(verifyMetaSignature('another-secret', BODY, header)).toBe(false);
    expect(verifyMetaSignature(APP_SECRET, BODY, undefined)).toBe(false);
    expect(verifyMetaSignature(APP_SECRET, BODY, header.replace('sha256=', 'sha1='))).toBe(false);
    expect(verifyMetaSignature(APP_SECRET, BODY, 'sha256=not-hex')).toBe(false);
    expect(verifyMetaSignature(APP_SECRET, BODY, 'sha256=')).toBe(false);
  });
});

describe('session ids, cookies and CSRF', () => {
  it('makes 256-bit random ids of 43 characters, all different', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newSessionId()));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id).toHaveLength(43);
      expect(isWellFormedSessionId(id)).toBe(true);
    }
    expect(isWellFormedSessionId('short')).toBe(false);
  });

  it('signs a cookie and verifies it with the same key only', () => {
    const key = new Uint8Array(32).fill(3);
    const id = newSessionId();
    const cookie = signSessionCookie(id, key);
    expect(verifySessionCookie(cookie, key)).toBe(id);
    expect(verifySessionCookie(cookie, new Uint8Array(32).fill(4))).toBeUndefined();
  });

  it('rejects a cookie whose id was swapped or whose signature was edited', () => {
    const key = new Uint8Array(32).fill(3);
    const cookie = signSessionCookie(newSessionId(), key);
    const [, sig] = cookie.split('.');
    const otherId = newSessionId();
    expect(verifySessionCookie(`${otherId}.${sig}`, key)).toBeUndefined();
    const lastChar = cookie.slice(-1);
    const edited = cookie.slice(0, -1) + (lastChar === '0' ? '1' : '0');
    expect(verifySessionCookie(edited, key)).toBeUndefined();
    expect(verifySessionCookie('garbage', key)).toBeUndefined();
  });

  it('refuses to sign a malformed id', () => {
    expect(() => signSessionCookie('bad id', new Uint8Array(32))).toThrow(/malformed/);
  });

  it('matches the CSRF token only when present and equal', () => {
    const token = newCsrfToken();
    expect(token).toHaveLength(43);
    expect(csrfMatches(token, token)).toBe(true);
    expect(csrfMatches(token, undefined)).toBe(false);
    expect(csrfMatches(token, '')).toBe(false);
    expect(csrfMatches(token, newCsrfToken())).toBe(false);
    expect(csrfMatches('', '')).toBe(false);
  });
});
