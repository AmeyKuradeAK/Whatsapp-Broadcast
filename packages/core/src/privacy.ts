// Helpers that keep personal data out of logs.

/**
 * Mask a phone number (or any identifier) for logging. Keeps a leading "+" and
 * the last 4 characters: "+919876543210" becomes "+********3210". Values of 4
 * characters or fewer are fully masked. Port of app/utils/privacy.py.
 */
export function maskPhone(value: string | null | undefined): string {
  if (!value) {
    return '';
  }
  const prefix = value.startsWith('+') ? '+' : '';
  const body = Array.from(value.slice(prefix.length));
  if (body.length <= 4) {
    return prefix + '*'.repeat(body.length);
  }
  return `${prefix}${'*'.repeat(body.length - 4)}${body.slice(-4).join('')}`;
}
