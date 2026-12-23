import { describe, expect, it } from 'vitest';
import {
  classifyMetaError,
  HELD_FOR_QUALITY_ASSESSMENT,
  isHeldForQualityAssessment,
  META_ERROR_KINDS,
} from './metaErrors.ts';

const DAY = 24 * 60 * 60;

describe('classifyMetaError audit table (port of test_meta_errors.py)', () => {
  it.each([
    [130429, 'THROTTLE', true, false, false, false, false],
    [80007, 'THROTTLE', true, false, false, false, false],
    [131056, 'THROTTLE', true, false, false, false, false],
    [131047, 'WINDOW_CLOSED', false, false, false, false, false],
    [131049, 'DEFER_24H', true, false, false, false, false],
    [131050, 'OPT_OUT', false, true, false, false, false],
    [131048, 'PAUSE_ALL', false, false, true, true, false],
    [131026, 'UNDELIVERABLE', false, false, false, false, false],
    [131042, 'PAUSE_ALL', false, false, true, true, false],
    [132000, 'BUILDER_BUG', false, false, false, true, false],
    [132001, 'TEMPLATE_RESYNC', false, false, false, false, true],
    [132007, 'TEMPLATE_DISABLED', false, false, false, true, true],
    [132012, 'BUILDER_BUG', false, false, false, true, false],
    [132015, 'TEMPLATE_PAUSED', false, false, false, true, true],
    [132016, 'TEMPLATE_DISABLED', false, false, false, true, true],
    [190, 'AUTH', false, false, true, true, false],
    [368, 'PAUSE_ALL', false, false, true, true, false],
  ] as const)(
    'code %i is %s (retryable %s, suppress %s, pauseAll %s, alert %s, resync %s)',
    (code, kind, retryable, suppress, pauseAll, alert, resync) => {
      const result = classifyMetaError(code);
      expect(result.kind).toBe(kind);
      expect(result.retryable).toBe(retryable);
      expect(result.suppress).toBe(suppress);
      expect(result.pauseAll).toBe(pauseAll);
      expect(result.alert).toBe(alert);
      expect(result.resyncTemplates).toBe(resync);
    },
  );

  it('waits at least 24 hours for the marketing limit', () => {
    expect(classifyMetaError(131049).deferSeconds).toBeGreaterThanOrEqual(DAY);
  });

  it.each([130429, 80007, 131056])('gives throttle code %i a backoff hint', (code) => {
    expect(classifyMetaError(code).deferSeconds).toBeGreaterThan(0);
  });

  it('lets the code win over the HTTP status', () => {
    expect(classifyMetaError(131050, 400).kind).toBe('OPT_OUT');
    expect(classifyMetaError(131056, 500).kind).toBe('THROTTLE');
  });

  it('accepts a numeric string code', () => {
    expect(classifyMetaError('131050').kind).toBe('OPT_OUT');
  });

  it.each([undefined, 463, 467])('ignores subcode %s for auth errors', (subcode) => {
    expect(classifyMetaError(190, 401, subcode).kind).toBe('AUTH');
  });

  it('treats HTTP 429 without a code as throttle', () => {
    const result = classifyMetaError(null, 429);
    expect(result.kind).toBe('THROTTLE');
    expect(result.retryable).toBe(true);
  });

  it('treats HTTP 401 without a code as auth and pauses all', () => {
    const result = classifyMetaError(null, 401);
    expect(result.kind).toBe('AUTH');
    expect(result.pauseAll).toBe(true);
  });

  it.each([500, 502, 503, 504])('treats HTTP %i without a code as transient', (status) => {
    const result = classifyMetaError(null, status);
    expect(result.kind).toBe('TRANSIENT');
    expect(result.retryable).toBe(true);
    expect(result.pauseAll).toBe(false);
  });

  it('treats an unknown code on a 4xx as fatal', () => {
    const result = classifyMetaError(999999, 400);
    expect(result.kind).toBe('FATAL');
    expect(result.retryable).toBe(false);
  });

  it('treats an unknown code on a 5xx as transient', () => {
    expect(classifyMetaError(999999, 503).kind).toBe('TRANSIENT');
  });

  it('treats a missing code as fatal', () => {
    expect(classifyMetaError(null).kind).toBe('FATAL');
    expect(classifyMetaError(undefined, undefined, undefined).retryable).toBe(false);
  });

  it('treats a garbage code as fatal', () => {
    expect(classifyMetaError('abc', 400).kind).toBe('FATAL');
  });

  it('returns a frozen result', () => {
    const result = classifyMetaError(131050);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('only returns declared kinds', () => {
    for (const code of [
      130429, 131047, 131049, 131050, 131048, 131026, 132000, 132001, 132015, 132007, 190, 368,
    ]) {
      expect(META_ERROR_KINDS).toContain(classifyMetaError(code).kind);
    }
  });
});

describe('classifyMetaError codes added for Node (plan Task 2)', () => {
  it('retries 131057 (maintenance) after 60 s, not inline', () => {
    const result = classifyMetaError(131057);
    expect(result.kind).toBe('TRANSIENT');
    expect(result.retryable).toBe(true);
    expect(result.deferSeconds).toBe(60);
  });

  it('pauses all sending with an alert for 135000 (dropped by pacing)', () => {
    const result = classifyMetaError(135000);
    expect(result.kind).toBe('PAUSE_ALL');
    expect(result.pauseAll).toBe(true);
    expect(result.alert).toBe(true);
  });

  it('waits 24 hours for 131066, the 2027 quality drop code', () => {
    const result = classifyMetaError(131066);
    expect(result.kind).toBe('DEFER_24H');
    expect(result.retryable).toBe(true);
    expect(result.deferSeconds).toBe(DAY);
  });

  it('blocks the template and alerts for 131063 (marketing disabled on Cloud API)', () => {
    const result = classifyMetaError(131063);
    expect(result.kind).toBe('TEMPLATE_DISABLED');
    expect(result.alert).toBe(true);
    expect(result.retryable).toBe(false);
  });

  it('pauses all sending for 131064 (classification violations)', () => {
    expect(classifyMetaError(131064).pauseAll).toBe(true);
  });

  it('alerts without retrying for 133016 (registration attempts)', () => {
    const result = classifyMetaError(133016);
    expect(result.kind).toBe('FATAL');
    expect(result.alert).toBe(true);
    expect(result.retryable).toBe(false);
  });

  it('keeps held_for_quality_assessment as a non-error status', () => {
    expect(isHeldForQualityAssessment(HELD_FOR_QUALITY_ASSESSMENT)).toBe(true);
    expect(isHeldForQualityAssessment('accepted')).toBe(false);
    expect(isHeldForQualityAssessment(null)).toBe(false);
  });
});
