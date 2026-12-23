// Contact CSV import rules (port of the row checks in legacy-python/app/services/contacts.py).
// Pure: it parses and validates, and returns accepted rows and rejected rows with reason codes.
// Writing the contacts is the services layer's job.
//
// Rules:
// - The file is at most 5 MB and at most 20,000 data rows. Row 1 is the header.
// - Header: a phone column (phone, phone_e164 or phone_number) plus the consent evidence columns
//   opt_in_source, opt_in_consent_text, opt_in_timestamp and categories. Other columns become
//   attributes (lowercase names, at most 10 non-empty attributes per row).
// - A row without consent evidence is rejected. So is a row with a bad phone, timestamp (or a
//   timestamp more than a day ahead) or category.
// - A cell that starts with = @ or - is a formula, and any cell that starts with + is one except
//   the phone column. Such a row is rejected. Reasons name a column, never a cell value.
// - The parser is single pass over a string the caller already capped at 5 MB, not a byte stream.

import { normalizeE164 } from './phone.ts';
import { err, ok, type Result } from './result.ts';

export const CSV_LIMITS = {
  maxBytes: 5 * 1024 * 1024,
  maxRows: 20_000,
  maxAttributesPerRow: 10,
} as const;

export const CONTACT_CATEGORIES = ['marketing', 'utility', 'authentication'] as const;
export type ContactCategory = (typeof CONTACT_CATEGORIES)[number];

const PHONE_COLUMNS = ['phone', 'phone_e164', 'phone_number'] as const;
const REQUIRED_EVIDENCE = [
  'opt_in_source',
  'opt_in_consent_text',
  'opt_in_timestamp',
  'categories',
] as const;
const KNOWN_COLUMNS = new Set<string>([
  ...PHONE_COLUMNS,
  ...REQUIRED_EVIDENCE,
  'bsuid',
  'name',
  'language',
  'country',
  'timezone',
  'evidence_ref',
]);
const ATTRIBUTE_NAME_RE = /^[a-z][a-z0-9_]{0,31}$/;
const FORMULA_START = /^[=@+-]/;
const MAX_FUTURE_MS = 24 * 60 * 60 * 1000;
const ISO_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export type CsvFileError =
  'CSV_TOO_LARGE' | 'CSV_TOO_MANY_ROWS' | 'CSV_EMPTY' | 'CSV_HEADER_MISSING';

export type CsvRowReason =
  | 'MISSING_CONSENT_EVIDENCE'
  | 'INVALID_PHONE'
  | 'INVALID_CONSENT_TIMESTAMP'
  | 'CONSENT_TIMESTAMP_IN_FUTURE'
  | 'INVALID_CATEGORIES'
  | 'FORMULA_CELL'
  | 'TOO_MANY_ATTRIBUTES'
  | 'INVALID_ATTRIBUTE_NAME'
  | 'ROW_WIDTH_MISMATCH';

export interface AcceptedContactRow {
  /** 1-based line number in the file (header is line 1). */
  readonly row: number;
  readonly phoneE164: string;
  readonly bsuid: string | null;
  readonly name: string | null;
  readonly language: string | null;
  readonly consentSource: string;
  readonly consentText: string;
  /** ISO 8601 UTC. A timestamp with no zone is read as UTC. */
  readonly consentAt: string;
  readonly categories: readonly ContactCategory[];
  readonly evidenceRef: string | null;
  readonly attributes: Readonly<Record<string, string>>;
}

export interface RejectedContactRow {
  readonly row: number;
  readonly reason: CsvRowReason;
  /** Only set for FORMULA_CELL and INVALID_ATTRIBUTE_NAME. Names the column, never the value. */
  readonly column?: string;
}

export interface ContactCsvResult {
  readonly accepted: readonly AcceptedContactRow[];
  readonly rejected: readonly RejectedContactRow[];
}

export interface ParseContactCsvOptions {
  /** Used for phone numbers without a leading "+" (for example "+91" for India). */
  defaultCountryCode?: string;
  /** Epoch milliseconds, injected for tests. */
  now?: number;
}

/** RFC 4180 style parser: quoted fields, doubled quotes, CRLF or LF line ends. */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (quoted) {
      if (ch === '"') {
        if (text.charAt(i + 1) === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text.charAt(i + 1) === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((line) => !(line.length === 1 && line[0] === ''));
}

function parseConsentAt(raw: string, nowMs: number): { iso: string } | { reason: CsvRowReason } {
  if (!ISO_RE.test(raw)) return { reason: 'INVALID_CONSENT_TIMESTAMP' };
  const withZone = /(Z|[+-]\d{2}:?\d{2})$/.test(raw) || !raw.includes('T') ? raw : `${raw}Z`;
  const ms = Date.parse(withZone.length === 10 ? `${withZone}T00:00:00Z` : withZone);
  if (Number.isNaN(ms)) return { reason: 'INVALID_CONSENT_TIMESTAMP' };
  if (ms > nowMs + MAX_FUTURE_MS) return { reason: 'CONSENT_TIMESTAMP_IN_FUTURE' };
  return { iso: new Date(ms).toISOString() };
}

function parseCategories(raw: string): ContactCategory[] | null {
  const parts = raw
    .split(/[|;,]/)
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part !== '');
  if (parts.length === 0) return null;
  const known = new Set<string>(CONTACT_CATEGORIES);
  if (!parts.every((part) => known.has(part))) return null;
  return [...new Set(parts)] as ContactCategory[];
}

type RowOutcome = { accepted: AcceptedContactRow } | { rejected: RejectedContactRow };

function checkRow(
  line: number,
  headers: readonly string[],
  cells: readonly string[],
  options: { defaultCountryCode: string; nowMs: number },
): RowOutcome {
  const reject = (reason: CsvRowReason, column?: string): RowOutcome => ({
    rejected: column === undefined ? { row: line, reason } : { row: line, reason, column },
  });
  if (cells.length !== headers.length) return reject('ROW_WIDTH_MISMATCH');

  const values = new Map<string, string>();
  for (const [index, header] of headers.entries()) {
    values.set(header, (cells[index] ?? '').trim());
  }
  for (const header of headers) {
    const raw = values.get(header) ?? '';
    const isPhone = (PHONE_COLUMNS as readonly string[]).includes(header);
    if (raw.startsWith('=') || raw.startsWith('@') || raw.startsWith('-')) {
      return reject('FORMULA_CELL', header);
    }
    if (!isPhone && FORMULA_START.test(raw)) return reject('FORMULA_CELL', header);
  }

  for (const column of REQUIRED_EVIDENCE) {
    if ((values.get(column) ?? '') === '') return reject('MISSING_CONSENT_EVIDENCE');
  }
  const phoneColumn = PHONE_COLUMNS.find((column) => (values.get(column) ?? '') !== '');
  const phone = normalizeE164(
    phoneColumn ? values.get(phoneColumn) : '',
    options.defaultCountryCode,
  );
  if (!phone.ok) return reject('INVALID_PHONE');

  const consent = parseConsentAt(values.get('opt_in_timestamp') ?? '', options.nowMs);
  if ('reason' in consent) return reject(consent.reason);
  const categories = parseCategories(values.get('categories') ?? '');
  if (categories === null) return reject('INVALID_CATEGORIES');

  const attributes: Record<string, string> = {};
  for (const header of headers) {
    if (KNOWN_COLUMNS.has(header)) continue;
    const raw = values.get(header) ?? '';
    if (raw === '') continue;
    if (!ATTRIBUTE_NAME_RE.test(header)) return reject('INVALID_ATTRIBUTE_NAME', header);
    attributes[header] = raw;
  }
  if (Object.keys(attributes).length > CSV_LIMITS.maxAttributesPerRow) {
    return reject('TOO_MANY_ATTRIBUTES');
  }

  const text = (column: string): string | null => {
    const value = values.get(column) ?? '';
    return value === '' ? null : value;
  };
  return {
    accepted: {
      row: line,
      phoneE164: phone.value,
      bsuid: text('bsuid'),
      name: text('name'),
      language: text('language'),
      consentSource: values.get('opt_in_source') ?? '',
      consentText: values.get('opt_in_consent_text') ?? '',
      consentAt: consent.iso,
      categories,
      evidenceRef: text('evidence_ref'),
      attributes,
    },
  };
}

/**
 * Parses and validates a contact CSV. A file-level problem (too large, too many rows, no header,
 * no phone column) returns an error. A bad row is reported in `rejected` and the rest still import.
 */
export function parseContactCsv(
  text: string,
  options: ParseContactCsvOptions = {},
): Result<ContactCsvResult, CsvFileError> {
  if (Buffer.byteLength(text, 'utf8') > CSV_LIMITS.maxBytes) return err('CSV_TOO_LARGE');
  const clean = text.replace(/^\uFEFF/, '');
  const table = parseCsvRows(clean);
  const header = table[0];
  if (!header) return err('CSV_EMPTY');
  if (table.length - 1 > CSV_LIMITS.maxRows) return err('CSV_TOO_MANY_ROWS');

  const headers = header.map((name) => name.trim().toLowerCase());
  if (!PHONE_COLUMNS.some((column) => headers.includes(column))) return err('CSV_HEADER_MISSING');
  for (const column of REQUIRED_EVIDENCE) {
    if (!headers.includes(column)) return err('CSV_HEADER_MISSING');
  }

  const accepted: AcceptedContactRow[] = [];
  const rejected: RejectedContactRow[] = [];
  const nowMs = options.now ?? Date.now();
  const defaultCountryCode = options.defaultCountryCode ?? '';
  for (let index = 1; index < table.length; index += 1) {
    const cells = table[index] ?? [];
    const outcome = checkRow(index + 1, headers, cells, { defaultCountryCode, nowMs });
    if ('accepted' in outcome) accepted.push(outcome.accepted);
    else rejected.push(outcome.rejected);
  }
  return ok({ accepted, rejected });
}
