import { describe, expect, it } from 'vitest';
import { maskPhone } from './privacy.ts';

describe('maskPhone (port of test_privacy.py)', () => {
  it('keeps the plus and the last four characters', () => {
    expect(maskPhone('+919876543210')).toBe('+********3210');
  });

  it('masks a value without a plus the same way', () => {
    expect(maskPhone('919876543210')).toBe('********3210');
  });

  it('fully masks short and empty values', () => {
    expect(maskPhone('1234')).toBe('****');
    expect(maskPhone('+12')).toBe('+**');
    expect(maskPhone('')).toBe('');
    expect(maskPhone(null)).toBe('');
    expect(maskPhone(undefined)).toBe('');
  });

  it('hides the number', () => {
    expect(maskPhone('+919876543210')).not.toContain('98765');
  });
});
