import { describe, expect, it } from 'vitest';
import { isE164, normalizeE164, toWaId } from './phone.ts';

function okValue(result: ReturnType<typeof normalizeE164>): string | null {
  return result.ok ? result.value : null;
}

describe('normalizeE164 (port of test_phone.py)', () => {
  it.each([
    ['+919876543210', '+919876543210'],
    ['+91 98765-43210', '+919876543210'],
    ['+1 (415) 555-2671', '+14155552671'],
    ['00919876543210', '+919876543210'],
    ['  +447911123456 ', '+447911123456'],
  ])('accepts %j as %s', (raw, expected) => {
    expect(okValue(normalizeE164(raw))).toBe(expected);
  });

  it.each([
    '',
    '   ',
    '919876543210',
    '9876543210',
    '+',
    '+0123456789',
    '+12',
    '+1234567',
    '+1234567890123456',
    '+91abc6543210',
    '++919876543210',
    null,
    undefined,
  ])('rejects %j', (raw) => {
    expect(normalizeE164(raw).ok).toBe(false);
  });

  it('reports an empty value differently from a malformed one', () => {
    expect(normalizeE164('')).toEqual({ ok: false, error: 'PHONE_EMPTY' });
    expect(normalizeE164('9876543210')).toEqual({ ok: false, error: 'PHONE_NOT_E164' });
  });

  it('applies the default country code to national numbers', () => {
    expect(okValue(normalizeE164('09876543210', '91'))).toBe('+919876543210');
    expect(okValue(normalizeE164('9876543210', '+91'))).toBe('+919876543210');
    expect(okValue(normalizeE164('+14155552671', '91'))).toBe('+14155552671');
  });

  it('requires the default country code to be digits', () => {
    expect(normalizeE164('9876543210', 'IN')).toEqual({ ok: false, error: 'INVALID_COUNTRY_CODE' });
  });

  it('never puts the number in the error', () => {
    const result = normalizeE164('+91abc6543210');
    expect(JSON.stringify(result)).not.toContain('6543210');
  });
});

describe('toWaId', () => {
  it('strips the plus', () => {
    expect(toWaId('+919876543210')).toEqual({ ok: true, value: '919876543210' });
  });

  it.each(['919876543210', '+abc', '', '+0123456789'])('rejects %j', (raw) => {
    expect(toWaId(raw).ok).toBe(false);
  });
});

describe('isE164', () => {
  it('is true only for strict E.164 strings', () => {
    expect(isE164('+14155552671')).toBe(true);
    expect(isE164('14155552671')).toBe(false);
    expect(isE164(14155552671)).toBe(false);
  });
});
