import { describe, expect, it } from 'vitest';
import { base32Crockford, contactKey, tenantId, ulid } from './ids.ts';

const CROCKFORD_RE = /^[0-9A-HJKMNP-TV-Z]+$/;

describe('base32Crockford', () => {
  it('encodes 0xff as ZW (5 bits, then 3 padded bits)', () => {
    expect(base32Crockford(new Uint8Array([0xff]))).toBe('ZW');
  });

  it('emits 16 characters for 10 bytes', () => {
    expect(base32Crockford(new Uint8Array(10))).toBe('0000000000000000');
  });
});

describe('ulid', () => {
  it('is 26 Crockford characters and starts with the time', () => {
    const id = ulid(1_700_000_000_000);
    expect(id).toHaveLength(26);
    expect(id).toMatch(CROCKFORD_RE);
    expect(ulid(0, new Uint8Array(10))).toBe(`0000000000${'0'.repeat(16)}`);
    expect(ulid(1, new Uint8Array(10))).toBe(`0000000001${'0'.repeat(16)}`);
  });

  it('sorts by time', () => {
    const earlier = ulid(1_700_000_000_000);
    const later = ulid(1_700_000_000_001);
    expect(later > earlier).toBe(true);
  });

  it('rejects a time out of range or random bytes of the wrong length', () => {
    expect(() => ulid(-1)).toThrow(RangeError);
    expect(() => ulid(2 ** 48)).toThrow(RangeError);
    expect(() => ulid(1, new Uint8Array(9))).toThrow(RangeError);
  });
});

describe('tenantId', () => {
  it('is 12 Crockford characters and changes between calls', () => {
    const first = tenantId();
    expect(first).toHaveLength(12);
    expect(first).toMatch(CROCKFORD_RE);
    expect(tenantId()).not.toBe(first);
  });
});

describe('contactKey', () => {
  const pepper = 'pilot-pepper-for-tests';

  it('is "c_" plus 22 characters and is stable for one pepper', () => {
    const key = contactKey(pepper, '+919876543210');
    expect(key).toMatch(/^c_[0-9A-HJKMNP-TV-Z]{22}$/);
    expect(contactKey(pepper, '+919876543210')).toBe(key);
  });

  it('changes with the pepper and with the number', () => {
    const key = contactKey(pepper, '+919876543210');
    expect(contactKey('another-pepper', '+919876543210')).not.toBe(key);
    expect(contactKey(pepper, '+919876543211')).not.toBe(key);
  });

  it('does not contain the phone number', () => {
    expect(contactKey(pepper, '+919876543210')).not.toContain('9876543210');
  });

  it('refuses an empty pepper or a number that is not E.164', () => {
    expect(() => contactKey('', '+919876543210')).toThrow();
    expect(() => contactKey(pepper, '919876543210')).toThrow();
  });
});
