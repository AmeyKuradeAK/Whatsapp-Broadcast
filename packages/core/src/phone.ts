// Phone number helpers (strict E.164). Port of app/utils/phone.py.

import { err, ok, type Result } from './result.ts';

export type PhoneError = 'PHONE_EMPTY' | 'PHONE_NOT_E164' | 'INVALID_COUNTRY_CODE';

const E164_RE = /^\+[1-9]\d{7,14}$/;
const SEPARATORS_RE = /[\s\-().]/g;

/** True when the value is a strict E.164 number ("+" then 8 to 15 digits). */
export function isE164(value: unknown): value is string {
  return typeof value === 'string' && E164_RE.test(value);
}

/**
 * Normalize a phone number to strict E.164. Numbers without a leading "+" or
 * "00" need a default country code (digits, "+" optional). They are then read
 * as national numbers and a leading trunk zero is dropped.
 * Errors never include the number itself.
 */
export function normalizeE164(
  raw: string | null | undefined,
  defaultCountryCode = '',
): Result<string, PhoneError> {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return err('PHONE_EMPTY');
  }
  const cleaned = raw.replace(SEPARATORS_RE, '');
  let candidate: string;
  if (cleaned.startsWith('+')) {
    candidate = cleaned;
  } else if (cleaned.startsWith('00')) {
    candidate = `+${cleaned.slice(2)}`;
  } else if (defaultCountryCode !== '') {
    const country = defaultCountryCode.replace(/^\++/, '');
    if (!/^\d+$/.test(country)) {
      return err('INVALID_COUNTRY_CODE');
    }
    candidate = `+${country}${cleaned.replace(/^0+/, '')}`;
  } else {
    return err('PHONE_NOT_E164');
  }
  if (!E164_RE.test(candidate)) {
    return err('PHONE_NOT_E164');
  }
  return ok(candidate);
}

/** Convert an E.164 number to the digits-only form used by the Cloud API. */
export function toWaId(e164: string): Result<string, PhoneError> {
  if (!isE164(e164)) {
    return err('PHONE_NOT_E164');
  }
  return ok(e164.slice(1));
}
