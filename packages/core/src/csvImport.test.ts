import { describe, expect, it } from 'vitest';
import { CSV_LIMITS, parseContactCsv, parseCsvRows } from './csvImport.ts';

const NOW = Date.parse('2026-12-24T03:30:00Z');
const HEADER =
  'phone,name,opt_in_source,opt_in_consent_text,opt_in_timestamp,categories,evidence_ref';

function csv(...lines: string[]): string {
  return [HEADER, ...lines].join('\n');
}

const GOOD = '+919876543210,Asha,web form,I agree to offers,2026-12-20T10:00:00Z,marketing,form-17';

describe('parseContactCsv (port of test_contacts.py import rules)', () => {
  it('accepts a row with full evidence and normalizes the phone and categories', () => {
    const result = parseContactCsv(csv(GOOD), { now: NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rejected).toEqual([]);
    expect(result.value.accepted).toEqual([
      {
        row: 2,
        phoneE164: '+919876543210',
        bsuid: null,
        name: 'Asha',
        language: null,
        consentSource: 'web form',
        consentText: 'I agree to offers',
        consentAt: '2026-12-20T10:00:00.000Z',
        categories: ['marketing'],
        evidenceRef: 'form-17',
        attributes: {},
      },
    ]);
  });

  it('rejects a row without consent evidence and keeps the rest', () => {
    const result = parseContactCsv(csv('+919876543210,,,,,marketing,', GOOD), { now: NOW });
    if (!result.ok) throw new Error('file should parse');
    expect(result.value.rejected).toEqual([{ row: 2, reason: 'MISSING_CONSENT_EVIDENCE' }]);
    expect(result.value.accepted.map((r) => r.row)).toEqual([3]);
  });

  it('gives each bad row a reason code, not the cell value', () => {
    const result = parseContactCsv(
      csv(
        'not-a-phone,A,web,text,2026-12-20T10:00:00Z,marketing,',
        '+919876543210,B,web,text,2026-13-45,marketing,',
        '+919876543211,C,web,text,2026-12-30T10:00:00Z,marketing,',
        '+919876543212,D,web,text,2026-12-20T10:00:00Z,promo,',
      ),
      { now: NOW },
    );
    if (!result.ok) throw new Error('file should parse');
    expect(result.value.rejected.map((r) => r.reason)).toEqual([
      'INVALID_PHONE',
      'INVALID_CONSENT_TIMESTAMP',
      'CONSENT_TIMESTAMP_IN_FUTURE',
      'INVALID_CATEGORIES',
    ]);
    expect(JSON.stringify(result.value.rejected)).not.toContain('promo');
  });

  it('rejects a formula cell with the column name, and leaves the phone column alone for +', () => {
    const formula = parseContactCsv(
      csv('+919876543210,=HYPERLINK("x"),web,text,2026-12-20T10:00:00Z,marketing,'),
      { now: NOW },
    );
    if (!formula.ok) throw new Error('file should parse');
    expect(formula.value.rejected).toEqual([{ row: 2, reason: 'FORMULA_CELL', column: 'name' }]);

    const plus = parseContactCsv(csv(GOOD), { now: NOW });
    expect(plus.ok && plus.value.accepted.length).toBe(1);
  });

  it('uses the default country code for national numbers', () => {
    const result = parseContactCsv(csv('98765 43210,Asha,web,text,2026-12-20T10:00:00Z,utility,'), {
      now: NOW,
      defaultCountryCode: '+91',
    });
    expect(result.ok && result.value.accepted[0]?.phoneE164).toBe('+919876543210');
  });

  it('reads unknown columns as lowercase attributes and rejects a bad attribute name', () => {
    const ok = parseContactCsv(`${HEADER},City,Plan\n${GOOD},Pune,gold`, { now: NOW });
    expect(ok.ok && ok.value.accepted[0]?.attributes).toEqual({ city: 'Pune', plan: 'gold' });

    const bad = parseContactCsv(`${HEADER},2nd-col\n${GOOD},x`, { now: NOW });
    if (!bad.ok) throw new Error('file should parse');
    expect(bad.value.rejected).toEqual([
      { row: 2, reason: 'INVALID_ATTRIBUTE_NAME', column: '2nd-col' },
    ]);

    const cols = Array.from({ length: 11 }, (_, i) => `a${i}`);
    const wide = parseContactCsv(
      `${HEADER},${cols.join(',')}\n${GOOD},${cols.map(() => 'x').join(',')}`,
      { now: NOW },
    );
    if (!wide.ok) throw new Error('file should parse');
    expect(wide.value.rejected).toEqual([{ row: 2, reason: 'TOO_MANY_ATTRIBUTES' }]);
  });

  it('reads quoted fields with commas and doubled quotes', () => {
    const rows = parseCsvRows('a,"b, ""c""",d\r\n1,2,3\n');
    expect(rows).toEqual([
      ['a', 'b, "c"', 'd'],
      ['1', '2', '3'],
    ]);
  });

  it('refuses a file without the phone or evidence headers', () => {
    expect(parseContactCsv('name,categories\nAsha,marketing', { now: NOW })).toEqual({
      ok: false,
      error: 'CSV_HEADER_MISSING',
    });
    expect(parseContactCsv('', { now: NOW })).toEqual({ ok: false, error: 'CSV_EMPTY' });
  });

  it('refuses a file over 5 MB or with more than 20,000 rows', () => {
    const big = 'x'.repeat(CSV_LIMITS.maxBytes + 1);
    expect(parseContactCsv(big, { now: NOW })).toEqual({ ok: false, error: 'CSV_TOO_LARGE' });
    const rows = Array.from({ length: CSV_LIMITS.maxRows + 1 }, () => GOOD);
    expect(parseContactCsv(csv(...rows), { now: NOW })).toEqual({
      ok: false,
      error: 'CSV_TOO_MANY_ROWS',
    });
  });
});
