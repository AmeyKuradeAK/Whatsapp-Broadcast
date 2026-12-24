// Entity schemas (zod) for the in-scope item types. Every item carries `v` (schema version, 1)
// and `t` (item type). The repositories validate every write against the schema for its `t`, and
// keep only the declared fields.
//
// Intentionally not built: invite, flow, onboarding session, inbound message (M#), history chunk.

import { z } from 'zod';
import { ItemValidationError } from './errors.ts';

const TENANT_ID = /^[0-9A-HJKMNP-TV-Z]{12}$/;
const isoTime = z.string().min(10).max(40);
const epochSeconds = z.number().int().min(0);
const shortText = (max: number) => z.string().min(1).max(max);
const nullable = <T extends z.ZodType>(schema: T) => schema.nullable();

function entity<const T extends string, S extends z.ZodRawShape>(type: T, shape: S) {
  return z.object({
    pk: z.string().min(1).max(512),
    sk: z.string().min(1).max(512),
    v: z.literal(1),
    t: z.literal(type),
    ...shape,
  });
}

/** A value sealed by the token vault (AES-256-GCM). Only ciphertext and nonce are stored. */
const sealedValue = z.object({
  ciphertext: z.string().min(1).max(1024),
  nonce: z.string().min(1).max(64),
  keyVersion: shortText(16),
});

export const tenantEntity = entity('tenant', {
  name: shortText(120),
  status: z.enum(['active', 'suspended', 'closed']),
  country: z.string().regex(/^[A-Z]{2}$/),
  defaultCountryCode: z.string().regex(/^\+\d{1,3}$/),
  timezone: shortText(64),
  /** Per-tenant contact-key pepper, sealed with the vault. Never stored in plain text. */
  pepper: sealedValue,
  sendingEnabled: z.boolean(),
  /** Service switches. A missing key means the service default (outbound is on). */
  services: z
    .record(z.string().max(32), z.object({ enabled: z.boolean(), since: isoTime }))
    .optional(),
  /** Tenant opt-out keywords. The platform minimum ("stop") is always added when read. */
  optOutKeywords: z.array(shortText(32)).max(20).optional(),
  /** Numbers the owner may send a test template to (E.164). Empty means no test sends. */
  testRecipients: z
    .array(z.string().regex(/^\+\d{8,15}$/))
    .max(5)
    .optional(),
  createdAt: isoTime,
});

export const memberEntity = entity('member', {
  role: z.enum(['owner', 'member']),
  addedAt: isoTime,
});

export const tenantListingEntity = entity('tenant_listing', {
  name: shortText(120),
  status: z.enum(['active', 'suspended', 'closed']),
  createdAt: isoTime,
  accountCount: z.number().int().min(0),
});

export const userEntity = entity('user', {
  email: shortText(254),
  name: shortText(120),
  platformAdmin: z.boolean(),
  status: z.enum(['active', 'disabled']),
});

export const membershipEntity = entity('membership', {
  tid: z.string().regex(TENANT_ID),
  role: z.enum(['owner', 'member']),
});

export const sessionEntity = entity('session', {
  sub: shortText(128),
  tid: z.string().regex(TENANT_ID).optional(),
  createdAt: isoTime,
  lastSeen: isoTime,
  csrf: z.string().min(20).max(128),
  ttl: epochSeconds,
});

export const accountEntity = entity('account', {
  accountId: shortText(64),
  wabaId: z.string().regex(/^\d{5,20}$/),
  phoneNumberId: z.string().regex(/^\d{5,20}$/),
  status: z.enum(['connected', 'disconnected']),
  displayNumber: nullable(shortText(32)),
  verifiedName: nullable(shortText(120)),
  qualityRating: z.enum(['GREEN', 'YELLOW', 'RED', 'UNKNOWN']),
  messagingLimit: shortText(32),
  webhookSubscribed: z.boolean(),
  /** Encrypted access token (packages/security vault). Never returned to any client. */
  tokenRef: nullable(
    z.object({
      ciphertext: z.string().min(1).max(1024),
      nonce: z.string().min(1).max(64),
      keyVersion: shortText(16),
      issuedAt: isoTime,
      expiresAt: nullable(isoTime),
      status: z.enum(['active', 'revoked', 'invalid']),
    }),
  ),
  /**
   * Account circuit (one number stops, the tenant is told). Top-level fields so the open and close
   * writes can use a condition on circuitOpen. circuitBy says who opened it: a quality sync never
   * closes a circuit opened by the system or the owner.
   */
  circuitOpen: z.boolean(),
  circuitReason: nullable(shortText(200)),
  circuitCode: nullable(z.number().int()),
  circuitAt: nullable(isoTime),
  circuitBy: nullable(z.enum(['system', 'quality', 'owner'])),
  createdAt: isoTime,
});

export const routeEntity = entity('route', {
  tid: z.string().regex(TENANT_ID),
  accId: shortText(64),
});

export const templateEntity = entity('template', {
  accId: shortText(64),
  name: z.string().regex(/^[a-z0-9_]{1,512}$/),
  language: z.string().regex(/^[a-z]{2,3}(_[A-Za-z]{2,4})?$/),
  /** Meta's status value as read from the list call (APPROVED, PAUSED, DELETED, ...). */
  status: shortText(32),
  category: shortText(32),
  parameterFormat: z.enum(['POSITIONAL', 'NAMED']),
  /** Meta-format components as submitted or as listed. Used to build sends. */
  components: z.array(z.unknown()).max(10),
  metaId: nullable(shortText(64)),
  lastSyncAt: isoTime,
});

export const contactEntity = entity('contact', {
  phoneE164: z.string().regex(/^\+\d{8,15}$/),
  bsuid: z.string().max(128).optional(),
  name: z.string().max(80).optional(),
  language: z.string().max(16).optional(),
  tags: z.array(shortText(32)).max(10),
  attributes: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,31}$/), z.string().max(200)).optional(),
  optIn: z.object({
    status: z.enum(['opted_in', 'opted_out', 'none']),
    source: shortText(64),
    consentText: z.string().max(500).optional(),
    evidenceRef: z.string().max(200).optional(),
    at: isoTime,
    categories: z.array(shortText(32)).max(4),
  }),
  /** Set by a STOP keyword or a user_preferences stop. `scope` says what is blocked. */
  optOut: nullable(
    z.object({
      at: isoTime,
      reason: shortText(64),
      scope: z.enum(['all', 'marketing']),
      source: shortText(32),
      hadMarketingOptIn: z.boolean().optional(),
    }),
  ),
  /** Marks that the one opt-out confirmation was claimed (set once, removed if the send fails). */
  optOutConfirmedAt: isoTime.optional(),
  marketingPreferenceAt: isoTime.optional(),
  marketingBlockedUntil: isoTime.optional(),
  /** Undeliverable (131026) count. Two or more suppress the contact (plan 6.6). */
  undeliverableCount: z.number().int().min(0).optional(),
  lastOutboundAt: isoTime.optional(),
  lastCampaign: z
    .object({
      cid: shortText(64),
      seq: z.number().int().min(0),
      wamid: shortText(128),
      at: isoTime,
    })
    .optional(),
  createdAt: isoTime,
});

export const bsuidAliasEntity = entity('bsuid_alias', {
  contactKey: z.string().regex(/^c_[A-Za-z0-9]{22}$/),
});

export const campaignEntity = entity('campaign', {
  name: shortText(120),
  accId: shortText(64),
  template: z.object({ name: shortText(512), language: shortText(16) }),
  /** The segment DSL as JSON (validated by core parseSegmentSpec before it is stored). */
  segment: z.string().max(3000),
  status: z.enum(['draft', 'scheduled', 'running', 'paused', 'cancelled', 'completed']),
  /** Per-state counters at the top level, so one ADD per batch can update them (plan 4.5). */
  accepted: z.number().int().min(0),
  sent: z.number().int().min(0),
  delivered: z.number().int().min(0),
  read: z.number().int().min(0),
  failed: z.number().int().min(0),
  skipped: z.number().int().min(0),
  /** Report cache (60 seconds), stored as a JSON string. */
  reportCacheAt: epochSeconds.optional(),
  reportCache: z.string().max(3000).optional(),
  cursor: z.number().int().min(0),
  total: z.number().int().min(0),
  createdBy: shortText(128),
  startedAt: isoTime.optional(),
  createdAt: isoTime,
});

export const recipientEntity = entity('recipient', {
  contactKey: z.string().regex(/^c_[A-Za-z0-9]{22}$/),
  state: z.enum(['queued', 'sending', 'accepted', 'unknown', 'deferred', 'failed', 'skipped']),
  attempts: z.number().int().min(0),
  nextAttemptAt: epochSeconds.optional(),
  leaseUntil: epochSeconds.optional(),
  wamid: shortText(128).optional(),
  status: z.enum(['accepted', 'sent', 'delivered', 'read', 'failed']).optional(),
  rank: z.number().int().min(0).max(3).optional(),
  /** Why the recipient was skipped or deferred (a short code, never a value). */
  reason: shortText(64).optional(),
  /** From the status webhook; billable and category as Meta reports them. */
  pricing: z.object({ category: shortText(32), billable: z.boolean() }).optional(),
  /** At most three errors, each with a code and a title capped at 200 characters. */
  errors: z.array(z.object({ code: z.number().int(), title: z.string().max(200) })).max(3),
});

export const retryEntity = entity('retry', {
  seq: z.number().int().min(0),
});

export const activeEntity = entity('active', {
  tid: z.string().regex(TENANT_ID),
  since: isoTime,
});

export const leaseEntity = entity('lease', {
  owner: shortText(128),
  leaseUntil: epochSeconds,
});

export const budgetHourEntity = entity('budget_hour', {
  newUnique: z.number().int().min(0),
  ttl: epochSeconds,
});

export const budgetUniqueEntity = entity('budget_unique', {
  lastAt: epochSeconds,
  ttl: epochSeconds,
});

export const dedupeEntity = entity('dedupe', {
  ttl: epochSeconds,
});

export const suppressionEntity = entity('suppression', {
  reason: shortText(64),
  source: shortText(64),
  category: shortText(32),
  actor: shortText(128),
  at: isoTime,
});

export const notificationEntity = entity('notification', {
  kind: shortText(32),
  text: shortText(500),
  readAt: nullable(isoTime),
  ttl: epochSeconds,
});

export const auditEntity = entity('audit', {
  actor: shortText(128),
  action: shortText(64),
  target: shortText(128),
  requestId: shortText(64),
  details: z.record(z.string().max(64), z.union([z.string().max(200), z.number(), z.boolean()])),
  ttl: epochSeconds,
});

export const unroutedEntity = entity('unrouted', {
  reason: shortText(64),
  summary: z.record(z.string().max(64), z.string().max(128)),
  ttl: epochSeconds,
});

/** Every in-scope entity, keyed by its `t` value. */
export const ENTITY_SCHEMAS = {
  tenant: tenantEntity,
  tenant_listing: tenantListingEntity,
  user: userEntity,
  membership: membershipEntity,
  member: memberEntity,
  session: sessionEntity,
  account: accountEntity,
  route: routeEntity,
  template: templateEntity,
  contact: contactEntity,
  bsuid_alias: bsuidAliasEntity,
  campaign: campaignEntity,
  recipient: recipientEntity,
  retry: retryEntity,
  active: activeEntity,
  lease: leaseEntity,
  budget_hour: budgetHourEntity,
  budget_unique: budgetUniqueEntity,
  dedupe: dedupeEntity,
  suppression: suppressionEntity,
  notification: notificationEntity,
  audit: auditEntity,
  unrouted: unroutedEntity,
} as const;

export type EntityType = keyof typeof ENTITY_SCHEMAS;
export type EntityItem<T extends EntityType> = z.infer<(typeof ENTITY_SCHEMAS)[T]>;

/**
 * Validate an item against the schema for its `t`. Returns the parsed item (unknown fields
 * removed). Throws ItemValidationError whose `names` are field paths, never values.
 */
export function parseEntity(
  item: Record<string, unknown> & { t?: unknown },
): Record<string, unknown> {
  const type = typeof item.t === 'string' ? item.t : '';
  const schema = (ENTITY_SCHEMAS as Record<string, z.ZodType | undefined>)[type];
  if (!schema) throw new ItemValidationError([]);
  const parsed = schema.safeParse(item);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || 'item'))];
    throw new ItemValidationError(names);
  }
  return parsed.data as Record<string, unknown>;
}
