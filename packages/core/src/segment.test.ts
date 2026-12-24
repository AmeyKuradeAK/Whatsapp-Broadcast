// Segment DSL: validation of untrusted input (injection cases) and matching. The DSL replaces the
// Python audience queries; no raw query object is ever accepted.
import { describe, expect, it } from 'vitest';
import {
  matchesSegment,
  parseSegmentSpec,
  type SegmentSpec,
  type SegmentSubject,
  segmentFilter,
} from './segment.ts';

function codeOf(input: unknown): string | null {
  const result = parseSegmentSpec(input);
  return result.ok ? null : result.error;
}

const subject: SegmentSubject = {
  tags: ['vip', 'pune'],
  language: 'en',
  optInCategories: ['marketing'],
  attributes: { city: 'pune', plan: 'gold' },
  createdAt: '2026-06-10T08:00:00Z',
};

describe('parseSegmentSpec: valid shapes', () => {
  it('accepts every supported condition', () => {
    const spec = {
      all: [
        { field: 'tags', op: 'has', value: 'vip' },
        { field: 'language', op: 'equals', value: 'en' },
        { field: 'language', op: 'in', value: ['en', 'hi'] },
        { field: 'optIn', op: 'has', value: 'marketing' },
        { field: 'attribute', name: 'city', op: 'equals', value: 'pune' },
        { field: 'attribute', name: 'plan', op: 'in', value: ['gold', 'silver'] },
        {
          field: 'createdAt',
          op: 'between',
          value: ['2026-01-01T00:00:00Z', '2026-12-31T00:00:00Z'],
        },
      ],
    };
    expect(codeOf(spec)).toBeNull();
  });
});

describe('parseSegmentSpec: injection and bad input', () => {
  it('refuses anything that is not a plain object with only "all"', () => {
    expect(codeOf('all')).toBe('SEGMENT_NOT_OBJECT');
    expect(codeOf([])).toBe('SEGMENT_NOT_OBJECT');
    expect(codeOf({ all: [], extra: 1 })).toBe('SEGMENT_UNKNOWN_FIELD');
    expect(codeOf({ all: [] })).toBe('SEGMENT_BAD_VALUE');
  });

  it('refuses tenant and key fields anywhere, including deep inside', () => {
    expect(codeOf({ all: [{ field: 'tags', op: 'has', value: 'vip' }], tenantId: 'X' })).toBe(
      'SEGMENT_FORBIDDEN_KEY',
    );
    expect(codeOf({ all: [{ field: 'tags', op: 'has', value: 'vip', pk: 'T#other' }] })).toBe(
      'SEGMENT_FORBIDDEN_KEY',
    );
    expect(
      codeOf({ all: [{ field: 'attribute', name: 'city', op: 'equals', value: { $ne: 'x' } }] }),
    ).toBe('SEGMENT_FORBIDDEN_KEY');
  });

  it('refuses Mongo-style operators and unknown fields', () => {
    expect(codeOf({ all: [{ field: 'tags', op: '$regex', value: '.*' }] })).toBe(
      'SEGMENT_UNKNOWN_OPERATOR',
    );
    expect(codeOf({ all: [{ field: 'phone', op: 'equals', value: '+9198' }] })).toBe(
      'SEGMENT_UNKNOWN_FIELD',
    );
    expect(
      codeOf({ all: [{ field: 'attribute', name: 'x', op: 'between', value: ['a', 'b'] }] }),
    ).toBe('SEGMENT_UNKNOWN_OPERATOR');
  });

  it('refuses huge arrays and too many conditions', () => {
    const many = Array.from({ length: 21 }, () => ({ field: 'tags', op: 'has', value: 'vip' }));
    expect(codeOf({ all: many })).toBe('SEGMENT_TOO_MANY_CONDITIONS');
    const wide = Array.from({ length: 21 }, (_, i) => `hi${i}`);
    expect(codeOf({ all: [{ field: 'language', op: 'in', value: wide }] })).toBe(
      'SEGMENT_BAD_VALUE',
    );
  });

  it('refuses a bad tag, a bad attribute name and a reversed date range', () => {
    expect(codeOf({ all: [{ field: 'tags', op: 'has', value: "x' OR 1=1" }] })).toBe(
      'SEGMENT_BAD_VALUE',
    );
    expect(
      codeOf({ all: [{ field: 'attribute', name: 'City Name', op: 'equals', value: 'x' }] }),
    ).toBe('SEGMENT_BAD_VALUE');
    expect(
      codeOf({
        all: [
          {
            field: 'createdAt',
            op: 'between',
            value: ['2026-12-31T00:00:00Z', '2026-01-01T00:00:00Z'],
          },
        ],
      }),
    ).toBe('SEGMENT_BAD_VALUE');
  });

  it('never echoes the input in an error code', () => {
    const result = parseSegmentSpec({
      all: [{ field: 'tags', op: 'has', value: 'SECRET-VALUE!' }],
    });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('SECRET-VALUE');
  });
});

describe('matchesSegment and segmentFilter', () => {
  function parse(input: unknown): SegmentSpec {
    const result = parseSegmentSpec(input);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  }

  it('matches an AND of conditions', () => {
    const spec = parse({
      all: [
        { field: 'tags', op: 'has', value: 'vip' },
        { field: 'attribute', name: 'city', op: 'in', value: ['pune', 'delhi'] },
        { field: 'optIn', op: 'has', value: 'marketing' },
      ],
    });
    expect(matchesSegment(spec, subject)).toBe(true);
    expect(matchesSegment(spec, { ...subject, tags: ['pune'] })).toBe(false);
    expect(matchesSegment(spec, { ...subject, optInCategories: ['utility'] })).toBe(false);
  });

  it('treats a missing attribute as no match', () => {
    const spec = parse({
      all: [{ field: 'attribute', name: 'plan', op: 'equals', value: 'gold' }],
    });
    expect(matchesSegment(spec, { ...subject, attributes: undefined })).toBe(false);
  });

  it('matches the created range inclusively', () => {
    const spec = parse({
      all: [
        {
          field: 'createdAt',
          op: 'between',
          value: ['2026-06-10T08:00:00Z', '2026-06-10T09:00:00Z'],
        },
      ],
    });
    expect(matchesSegment(spec, subject)).toBe(true);
    expect(matchesSegment(spec, { ...subject, createdAt: '2026-06-10T09:00:01Z' })).toBe(false);
  });

  it('gives a storage filter only for top-level conditions and says when it is incomplete', () => {
    const exact = parse({
      all: [
        { field: 'tags', op: 'has', value: 'vip' },
        { field: 'language', op: 'equals', value: 'en' },
      ],
    });
    expect(segmentFilter(exact)).toEqual({
      complete: true,
      clauses: [
        { attribute: 'tags', op: 'contains', value: 'vip' },
        { attribute: 'language', op: 'equals', value: 'en' },
      ],
    });
    const partial = parse({ all: [{ field: 'optIn', op: 'has', value: 'marketing' }] });
    expect(segmentFilter(partial)).toEqual({ complete: false, clauses: [] });
  });
});
