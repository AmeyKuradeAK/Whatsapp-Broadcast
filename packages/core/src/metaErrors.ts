// Meta error classifier. Port of app/services/meta_errors.py plus the codes added
// for the Node version (plan Task 2).
//
// Maps Cloud API error codes to the action the sender must take. `retryable` means
// the same message may be attempted again later by the campaign worker. Only
// THROTTLE is retried inside the HTTP client, and `deferSeconds` is the minimum
// wait before any later attempt.
//
// Meta docs checked 2026-12-23 (developers.facebook.com, WhatsApp error codes):
// - 131064 and 133016 are documented, but their actions are our own choice.
// - 131063 means marketing templates are disabled for the Cloud API configuration.
// - 131066 replaces 131049 for quality drops from March 2027.
// - 135000 is documented as "unknown error with your request parameters", not as
//   pacing drops. The plan's PAUSE_ALL + alert action is kept as the FEAT asks.
// - 131057 is documented as "Business Account is in maintenance mode".

export const META_ERROR_KINDS = [
  'THROTTLE',
  'DEFER_24H',
  'OPT_OUT',
  'UNDELIVERABLE',
  'PAUSE_ALL',
  'TEMPLATE_PAUSED',
  'TEMPLATE_DISABLED',
  'TEMPLATE_RESYNC',
  'BUILDER_BUG',
  'WINDOW_CLOSED',
  'AUTH',
  'TRANSIENT',
  'FATAL',
] as const;
export type MetaErrorKind = (typeof META_ERROR_KINDS)[number];

/** What to do about one Meta error. */
export interface MetaErrorClass {
  readonly kind: MetaErrorKind;
  readonly retryable: boolean;
  readonly deferSeconds: number;
  readonly suppress: boolean;
  readonly pauseAll: boolean;
  readonly alert: boolean;
  readonly resyncTemplates: boolean;
}

const DAY_SECONDS = 24 * 60 * 60;

/**
 * Send response status that is not an error. The message stays `accepted` and must
 * never be resent, because Meta may still deliver it after the quality check.
 * Not found in the Meta docs checked on 2026-12-23; kept from the plan.
 */
export const HELD_FOR_QUALITY_ASSESSMENT = 'held_for_quality_assessment';

export function isHeldForQualityAssessment(status: string | null | undefined): boolean {
  return status === HELD_FOR_QUALITY_ASSESSMENT;
}

type ClassOptions = Partial<Omit<MetaErrorClass, 'kind'>>;

const DEFAULTS: Omit<MetaErrorClass, 'kind'> = {
  retryable: false,
  deferSeconds: 0,
  suppress: false,
  pauseAll: false,
  alert: false,
  resyncTemplates: false,
};

function classOf(kind: MetaErrorKind, options: ClassOptions = {}): MetaErrorClass {
  return Object.freeze({ ...DEFAULTS, ...options, kind });
}

const BY_CODE: ReadonlyMap<number, MetaErrorClass> = new Map<number, MetaErrorClass>([
  // Throughput, WABA and pair rate limits: slow down and retry.
  [130429, classOf('THROTTLE', { retryable: true, deferSeconds: 2 })],
  [80007, classOf('THROTTLE', { retryable: true, deferSeconds: 60 })],
  [131056, classOf('THROTTLE', { retryable: true, deferSeconds: 6 })],
  // Outside the 24h window: needs a template.
  [131047, classOf('WINDOW_CLOSED')],
  // Per-user marketing limit: wait at least 24h, never fail forever.
  [131049, classOf('DEFER_24H', { retryable: true, deferSeconds: DAY_SECONDS })],
  // Recipient opted out of marketing: never retry, suppress.
  [131050, classOf('OPT_OUT', { suppress: true })],
  // Spam rate limit on this number: pause campaigns.
  [131048, classOf('PAUSE_ALL', { pauseAll: true, alert: true })],
  // Not a WhatsApp number, ToS not accepted, or old client.
  [131026, classOf('UNDELIVERABLE')],
  // Payment method problem: pause all sending.
  [131042, classOf('PAUSE_ALL', { pauseAll: true, alert: true })],
  // Template parameter problems: bugs in the payload builder.
  [132000, classOf('BUILDER_BUG', { alert: true })],
  [132012, classOf('BUILDER_BUG', { alert: true })],
  // Template missing in that language or not approved: resync.
  [132001, classOf('TEMPLATE_RESYNC', { resyncTemplates: true })],
  // Template content violates policy: disable it locally.
  [132007, classOf('TEMPLATE_DISABLED', { alert: true, resyncTemplates: true })],
  // Template paused for low quality.
  [132015, classOf('TEMPLATE_PAUSED', { alert: true, resyncTemplates: true })],
  // Template permanently disabled.
  [132016, classOf('TEMPLATE_DISABLED', { alert: true, resyncTemplates: true })],
  // Token expired or invalid: page an operator, stop all sending.
  [190, classOf('AUTH', { pauseAll: true, alert: true })],
  // WABA restricted for a policy violation.
  [368, classOf('PAUSE_ALL', { pauseAll: true, alert: true })],
  // Added for Node. Marketing templates are switched off for the Cloud API config.
  // Retrying does not help, so block the template and alert.
  [131063, classOf('TEMPLATE_DISABLED', { alert: true })],
  // Added for Node. Account messaging limit from template classification violations.
  // It applies to every send from the number, so pause all sending.
  [131064, classOf('PAUSE_ALL', { pauseAll: true, alert: true })],
  // Added for Node. Business account in maintenance mode: retry later, the worker
  // does not retry this inline.
  [131057, classOf('TRANSIENT', { retryable: true, deferSeconds: 60 })],
  // Added for Node. Phone registration attempts blocked: not a send problem, but an
  // operator must look at it.
  [133016, classOf('FATAL', { alert: true })],
  // Added for Node. Dropped by pacing: pause all and alert (plan decision, see the
  // note at the top of this file).
  [135000, classOf('PAUSE_ALL', { pauseAll: true, alert: true })],
  // Added for Node. From 2027-03 the marketing quality drop uses this code instead
  // of 131049. Same 24h wait.
  [131066, classOf('DEFER_24H', { retryable: true, deferSeconds: DAY_SECONDS })],
]);

const THROTTLE_HTTP = classOf('THROTTLE', { retryable: true, deferSeconds: 2 });
const AUTH_HTTP = BY_CODE.get(190) ?? classOf('AUTH');
const TRANSIENT = classOf('TRANSIENT', { retryable: true });
const FATAL = classOf('FATAL');

function parseCode(code: number | string | null | undefined): number | null {
  if (typeof code === 'number') {
    return Number.isInteger(code) ? code : null;
  }
  if (typeof code === 'string' && /^\s*[+-]?\d+\s*$/.test(code)) {
    return Number(code);
  }
  return null;
}

/**
 * Classify a Meta error by its `code`, falling back to the HTTP status. `subcode`
 * is accepted for callers that have it; no current rule depends on it (all 190
 * subcodes mean the token cannot be used).
 */
export function classifyMetaError(
  code: number | string | null | undefined,
  httpStatus?: number | null,
  _subcode?: number | null,
): MetaErrorClass {
  const known = parseCode(code);
  const byCode = known === null ? undefined : BY_CODE.get(known);
  if (byCode !== undefined) {
    return byCode;
  }
  if (httpStatus === 429) {
    return THROTTLE_HTTP;
  }
  if (httpStatus === 401) {
    return AUTH_HTTP;
  }
  if (httpStatus !== undefined && httpStatus !== null && httpStatus >= 500) {
    return TRANSIENT;
  }
  return FATAL;
}
