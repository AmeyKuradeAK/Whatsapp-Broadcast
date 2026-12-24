// Campaign audience: a validated, closed segment DSL. A spec is an AND of conditions over a
// contact's tags, language, opt-in categories, attributes and creation time. The spec is parsed
// from untrusted input here, so unknown fields and operators, keys that look like storage keys
// (tenantId, pk, sk, anything starting with "$") and oversized arrays are rejected.
//
// Two compiled forms come from one spec:
//   - matchesSegment: a predicate over a contact-shaped subject, used for every audience.
//   - segmentFilterClauses: the top-level conditions a DynamoDB filter can express. Conditions on
//     attributes or opt-in categories are not expressible that way, so `complete` is false and the
//     caller must still apply the predicate.

import { CONTACT_CATEGORIES, type ContactCategory } from './csvImport.ts';
import { err, ok, type Result } from './result.ts';

export const SEGMENT_MAX_CONDITIONS = 20;
export const SEGMENT_MAX_VALUES = 20;
const SEGMENT_MAX_TEXT = 64;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  'tenantId',
  'tenant_id',
  'tid',
  'pk',
  'sk',
  'ttl',
]);
const TAG = /^[A-Za-z0-9_.-]{1,32}$/;
const ATTRIBUTE_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const LANGUAGE = /^[a-z]{2,3}(_[A-Za-z]{2,4})?$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export type SegmentCondition =
  | { readonly field: 'tags'; readonly op: 'has'; readonly value: string }
  | { readonly field: 'language'; readonly op: 'equals'; readonly value: string }
  | { readonly field: 'language'; readonly op: 'in'; readonly value: readonly string[] }
  | { readonly field: 'optIn'; readonly op: 'has'; readonly value: ContactCategory }
  | {
      readonly field: 'attribute';
      readonly name: string;
      readonly op: 'equals';
      readonly value: string;
    }
  | {
      readonly field: 'attribute';
      readonly name: string;
      readonly op: 'in';
      readonly value: readonly string[];
    }
  | {
      readonly field: 'createdAt';
      readonly op: 'between';
      readonly value: readonly [string, string];
    };

export interface SegmentSpec {
  readonly all: readonly SegmentCondition[];
}

export type SegmentErrorCode =
  | 'SEGMENT_NOT_OBJECT'
  | 'SEGMENT_TOO_MANY_CONDITIONS'
  | 'SEGMENT_FORBIDDEN_KEY'
  | 'SEGMENT_UNKNOWN_FIELD'
  | 'SEGMENT_UNKNOWN_OPERATOR'
  | 'SEGMENT_BAD_VALUE';

/** The fields a contact must expose to be matched. Plain data, so core keeps no db types. */
export interface SegmentSubject {
  readonly tags: readonly string[];
  readonly language?: string | undefined;
  readonly optInCategories: readonly string[];
  readonly attributes?: Readonly<Record<string, string>> | undefined;
  readonly createdAt: string;
}

export type SegmentFilterClause =
  | { readonly attribute: 'tags'; readonly op: 'contains'; readonly value: string }
  | { readonly attribute: 'language'; readonly op: 'equals'; readonly value: string }
  | {
      readonly attribute: 'createdAt';
      readonly op: 'between';
      readonly value: readonly [string, string];
    };

export interface SegmentFilter {
  readonly clauses: readonly SegmentFilterClause[];
  /** True when every condition is in `clauses`, so a storage filter alone is exact. */
  readonly complete: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Refuses storage-key names anywhere in the raw input, however deep. */
function forbiddenKeyIn(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(forbiddenKeyIn);
  if (!isRecord(value)) return false;
  return Object.keys(value).some(
    (key) => key.startsWith('$') || FORBIDDEN_KEYS.has(key) || forbiddenKeyIn(value[key]),
  );
}

function textValue(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && value.length <= SEGMENT_MAX_TEXT && pattern.test(value)
    ? value
    : null;
}

function listValue(value: unknown, pattern: RegExp): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > SEGMENT_MAX_VALUES) {
    return null;
  }
  const items = value.map((item) => textValue(item, pattern));
  return items.every((item): item is string => item !== null) ? items : null;
}

function conditionOf(raw: unknown): Result<SegmentCondition, SegmentErrorCode> {
  if (!isRecord(raw)) return err('SEGMENT_BAD_VALUE');
  const field = raw['field'];
  const op = raw['op'];
  const value = raw['value'];
  if (field === 'tags' && op === 'has') {
    const tag = textValue(value, TAG);
    return tag === null ? err('SEGMENT_BAD_VALUE') : ok({ field, op, value: tag });
  }
  if (field === 'language' && op === 'equals') {
    const language = textValue(value, LANGUAGE);
    return language === null ? err('SEGMENT_BAD_VALUE') : ok({ field, op, value: language });
  }
  if (field === 'language' && op === 'in') {
    const list = listValue(value, LANGUAGE);
    return list === null ? err('SEGMENT_BAD_VALUE') : ok({ field, op, value: list });
  }
  if (field === 'optIn' && op === 'has') {
    const category = CONTACT_CATEGORIES.find((item) => item === value);
    return category === undefined ? err('SEGMENT_BAD_VALUE') : ok({ field, op, value: category });
  }
  if (field === 'attribute') {
    const name = textValue(raw['name'], ATTRIBUTE_NAME);
    if (name === null) return err('SEGMENT_BAD_VALUE');
    if (op === 'equals') {
      const text = plainText(value, 200);
      return text === null ? err('SEGMENT_BAD_VALUE') : ok({ field, name, op, value: text });
    }
    if (op === 'in') {
      const list = plainList(value, 200);
      return list === null ? err('SEGMENT_BAD_VALUE') : ok({ field, name, op, value: list });
    }
    return err('SEGMENT_UNKNOWN_OPERATOR');
  }
  if (field === 'createdAt') {
    if (op !== 'between') return err('SEGMENT_UNKNOWN_OPERATOR');
    if (!Array.isArray(value) || value.length !== 2) return err('SEGMENT_BAD_VALUE');
    const from = textValue(value[0], DATE_TIME);
    const to = textValue(value[1], DATE_TIME);
    if (from === null || to === null || from > to) return err('SEGMENT_BAD_VALUE');
    return ok({ field, op, value: [from, to] as const });
  }
  if (field === 'tags' || field === 'language' || field === 'optIn') {
    return err('SEGMENT_UNKNOWN_OPERATOR');
  }
  return err('SEGMENT_UNKNOWN_FIELD');
}

/** Validates an untrusted segment. Errors carry a code only, never the input value. */
export function parseSegmentSpec(input: unknown): Result<SegmentSpec, SegmentErrorCode> {
  if (!isRecord(input)) return err('SEGMENT_NOT_OBJECT');
  if (forbiddenKeyIn(input)) return err('SEGMENT_FORBIDDEN_KEY');
  const keys = Object.keys(input);
  if (keys.length !== 1 || keys[0] !== 'all') return err('SEGMENT_UNKNOWN_FIELD');
  const list = input['all'];
  if (!Array.isArray(list) || list.length === 0) return err('SEGMENT_BAD_VALUE');
  if (list.length > SEGMENT_MAX_CONDITIONS) return err('SEGMENT_TOO_MANY_CONDITIONS');
  const conditions: SegmentCondition[] = [];
  for (const raw of list) {
    const parsed = conditionOf(raw);
    if (!parsed.ok) return parsed;
    conditions.push(parsed.value);
  }
  return ok({ all: conditions });
}

function plainText(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length <= max && !/\p{Cc}/u.test(value) ? value : null;
}

function plainList(value: unknown, max: number): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > SEGMENT_MAX_VALUES) return null;
  const items = value.map((item) => plainText(item, max));
  return items.every((item): item is string => item !== null) ? items : null;
}

function conditionMatches(condition: SegmentCondition, subject: SegmentSubject): boolean {
  switch (condition.field) {
    case 'tags':
      return subject.tags.includes(condition.value);
    case 'language':
      return condition.op === 'equals'
        ? subject.language === condition.value
        : condition.value.includes(subject.language ?? '');
    case 'optIn':
      return subject.optInCategories.includes(condition.value);
    case 'attribute': {
      const current = subject.attributes?.[condition.name];
      if (current === undefined) return false;
      return condition.op === 'equals'
        ? current === condition.value
        : condition.value.includes(current);
    }
    case 'createdAt':
      return subject.createdAt >= condition.value[0] && subject.createdAt <= condition.value[1];
  }
}

/** True when the subject satisfies every condition. */
export function matchesSegment(spec: SegmentSpec, subject: SegmentSubject): boolean {
  return spec.all.every((condition) => conditionMatches(condition, subject));
}

/** The conditions a DynamoDB filter can express on top-level attributes. */
export function segmentFilter(spec: SegmentSpec): SegmentFilter {
  const clauses: SegmentFilterClause[] = [];
  let complete = true;
  for (const condition of spec.all) {
    if (condition.field === 'tags') {
      clauses.push({ attribute: 'tags', op: 'contains', value: condition.value });
    } else if (condition.field === 'language' && condition.op === 'equals') {
      clauses.push({ attribute: 'language', op: 'equals', value: condition.value });
    } else if (condition.field === 'createdAt') {
      clauses.push({ attribute: 'createdAt', op: 'between', value: condition.value });
    } else {
      complete = false;
    }
  }
  return { clauses, complete };
}
