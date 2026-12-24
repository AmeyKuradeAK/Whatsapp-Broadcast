// Send path for one recipient. Port of outbound.py: eligibility (the consent gate), the claim that
// writes the intent before the Graph call, the call itself, and the classifier actions for each
// Meta error. The write order is what makes a crash safe:
//   1. claim: recipient queued -> sending with a lease (the intent, written first)
//   2. Graph call
//   3a. success: recipient accepted with the wamid, contact stamped (3 writes in all)
//   3b. Meta error: the classifier decides defer, skip, fail, circuit or template action
//   3c. no answer (network, timeout, bad body): unknown. The message is never resent blindly.
import {
  buildComponents,
  canTransition,
  classifyMetaError,
  inSendWindow,
  nextWindowStart,
  normalizeLanguage,
  type PayloadTemplate,
  type RecipientState,
  recipientWaitSeconds,
  type SendComponent,
  TemplateParamError,
  type TemplateParams,
  toWaId,
} from '@wbsaas/core';
import {
  type AccountItem,
  ConditionFailedError,
  type ContactItem,
  type CounterField,
  campaignCountersWrite,
  expr,
  getContact,
  getRecipient,
  getTemplate,
  type RecipientItem,
  type RepoWrite,
  recipientUpdateWrite,
  retryPutWrite,
  type TemplateItem,
  type TenantContext,
  type TenantItem,
  type TenantRepo,
  tenantKeys,
  updateContactWrite,
} from '@wbsaas/db';
import { MetaApiError, MetaResponseError, sendTemplate } from '@wbsaas/meta';
import { openCircuit } from './accountEvents.ts';
import { tenantAlert } from './alerts.ts';
import {
  budgetState,
  DAY_SECONDS,
  hasRoom,
  isNewUnique,
  nextHourEpoch,
  recordNewUnique,
} from './budget.ts';
import { epochNow, isoNow, resolveDeps, type ServiceDeps } from './deps.ts';
import { type MessageCategory, suppressContact } from './suppression.ts';
import { type AccountMetaResolver, getAccountItem } from './tenancy/accounts.ts';
import { tenantCanSend } from './tenancy/registry.ts';
import { getTenantItem } from './tenancy/tenants.ts';

/** Seconds a claimed recipient may stay "sending" before recovery marks it unknown. */
export const SENDING_LEASE_SECONDS = 120;
/** Seconds to wait before retrying a send that never reached Meta (token unavailable). */
const RETRY_NOT_SENT_SECONDS = 60;
/** Seconds to wait when a template is paused by Meta before the next try. */
const PAUSED_TEMPLATE_RETRY_SECONDS = 60 * 60;
/** Attempts that can each be deferred by 24 hours before the recipient fails. */
export const MAX_DEFER_24H_ATTEMPTS = 3;
/** Repeated undeliverable (131026) errors that suppress a contact. */
export const UNDELIVERABLE_SUPPRESS_AFTER = 2;
const ERROR_LIMIT = 3;

export type EligibilityReason =
  | 'tenant_inactive'
  | 'sending_off'
  | 'platform_off'
  | 'account_disconnected'
  | 'circuit_open'
  | 'contact_missing'
  | 'template_missing'
  | 'template_not_approved'
  | 'template_paused'
  | 'bad_params'
  | 'invalid_phone'
  | 'suppressed'
  | 'not_opted_in'
  | 'not_opted_in_category'
  | 'marketing_blocked'
  | 'us_marketing_blocked'
  | 'outside_window'
  | 'pacing';

export type Eligibility =
  | { readonly ok: true; readonly components: SendComponent[]; readonly to: string }
  | {
      readonly ok: false;
      readonly reason: EligibilityReason;
      /** skip: never sent. defer: try again at retryAt (epoch seconds). */
      readonly action: 'skip' | 'defer';
      readonly retryAt?: number;
    };

export interface EligibilityInput {
  readonly tenant: TenantItem;
  readonly account: AccountItem;
  readonly contact: ContactItem | undefined;
  readonly template: TemplateItem | undefined;
  readonly params?: TemplateParams;
  readonly category: MessageCategory;
  readonly platformEnabled: boolean;
  readonly now: Date;
  /** Blocks marketing to US numbers (BLOCK_MARKETING_TO_US_NUMBERS, default true). */
  readonly blockUsMarketing?: boolean;
}

function skip(reason: EligibilityReason): Eligibility {
  return { ok: false, reason, action: 'skip' };
}

function defer(reason: EligibilityReason, retryAt: number): Eligibility {
  return { ok: false, reason, action: 'defer', retryAt };
}

/**
 * The send gate. Pure: it reads only the items it is given. Order follows outbound.py, with the
 * kill switches and the tenant and account state first.
 */
export function checkEligibility(input: EligibilityInput): Eligibility {
  const nowEpoch = Math.floor(input.now.getTime() / 1000);
  if (!input.platformEnabled) return defer('platform_off', nowEpoch + 300);
  if (input.tenant.status !== 'active') return skip('tenant_inactive');
  if (!tenantCanSend(input.tenant)) return defer('sending_off', nowEpoch + 300);
  if (input.account.status !== 'connected') return skip('account_disconnected');
  if (input.account.circuitOpen) return defer('circuit_open', nowEpoch + 300);
  const contact = input.contact;
  if (!contact) return skip('contact_missing');
  const template = input.template;
  if (!template) return skip('template_missing');
  if (template.status === 'PAUSED') {
    return defer('template_paused', nowEpoch + PAUSED_TEMPLATE_RETRY_SECONDS);
  }
  if (template.status !== 'APPROVED') return skip('template_not_approved');
  if (input.category === 'marketing' && contact.marketingBlockedUntil) {
    const until = Math.floor(Date.parse(contact.marketingBlockedUntil) / 1000);
    if (until > nowEpoch) return defer('marketing_blocked', until);
  }
  if (isBlocked(contact, input.category)) return skip('suppressed');
  if (contact.optIn.status !== 'opted_in') return skip('not_opted_in');
  if (!contact.optIn.categories.includes(input.category)) return skip('not_opted_in_category');
  const to = toWaId(contact.phoneE164);
  if (!to.ok) return skip('invalid_phone');
  if (
    input.category === 'marketing' &&
    (input.blockUsMarketing ?? true) &&
    contact.phoneE164.startsWith('+1')
  ) {
    return skip('us_marketing_blocked');
  }
  let components: SendComponent[];
  try {
    components = buildComponents(template as PayloadTemplate, input.params ?? {});
  } catch (error) {
    if (error instanceof TemplateParamError) return skip('bad_params');
    throw error;
  }
  if (
    input.category === 'marketing' &&
    !inSendWindow(input.now, { timeZone: input.tenant.timezone })
  ) {
    const next = nextWindowStart(input.now, { timeZone: input.tenant.timezone });
    return defer('outside_window', Math.floor(next.getTime() / 1000));
  }
  const last = contact.lastOutboundAt ? new Date(contact.lastOutboundAt) : null;
  const wait = recipientWaitSeconds(last, input.now);
  if (wait > 0) return defer('pacing', nowEpoch + Math.ceil(wait));
  return { ok: true, components, to: to.value };
}

/** Suppression as the send gate sees it. A marketing block until a time is checked before this. */
function isBlocked(contact: ContactItem, category: MessageCategory): boolean {
  if (contact.optIn.status === 'opted_out') return true;
  const scope = contact.optOut?.scope;
  if (scope === 'all') return true;
  return category === 'marketing' && scope === 'marketing';
}

export interface SendRequest {
  readonly campaignId: string;
  readonly seq: number;
  readonly accountId: string;
  readonly templateName: string;
  readonly language: string;
  readonly category: MessageCategory;
  readonly params?: TemplateParams;
  /** True when claimBatch already moved the recipient to sending. */
  readonly claimed?: boolean;
}

export type SendOutcome =
  | { readonly kind: 'accepted'; readonly wamid: string; readonly held: boolean }
  | { readonly kind: 'skipped'; readonly reason: string }
  | { readonly kind: 'deferred'; readonly reason: string; readonly retryAt: number }
  | { readonly kind: 'failed'; readonly reason: string; readonly code: number | null }
  | { readonly kind: 'unknown'; readonly reason: string }
  | { readonly kind: 'not_claimed' };

/** Moves a recipient to a new state, checking the state table first. */
function move(from: RecipientState, to: RecipientState): RecipientState {
  if (!canTransition(from, to))
    throw new Error(`Recipient transition ${from} -> ${to} is not allowed`);
  return to;
}

function appendError(
  prior: RecipientItem['errors'],
  code: number,
  title: string,
): RecipientItem['errors'] {
  return [...prior, { code, title }].slice(-ERROR_LIMIT);
}

/** Writes a recipient outcome (not the accepted path) with its counter and retry item, in one commit. */
async function commitOutcome(
  tenant: TenantRepo,
  request: SendRequest,
  from: 'queued' | 'sending',
  to: RecipientState,
  fields: {
    readonly reason?: string;
    readonly retryAt?: number;
    readonly errors?: RecipientItem['errors'];
    readonly keepLease?: boolean;
  },
  extra: RepoWrite[] = [],
  counter?: CounterField,
): Promise<void> {
  const tid = tenant.tenantId;
  const set: Record<string, unknown> = { state: move(from, to) };
  if (fields.reason !== undefined) set['reason'] = fields.reason;
  if (fields.retryAt !== undefined) set['nextAttemptAt'] = fields.retryAt;
  if (fields.errors !== undefined) set['errors'] = fields.errors;
  const remove = fields.keepLease ? [] : ['leaseUntil'];
  const writes: RepoWrite[] = [
    recipientUpdateWrite(tid, request.campaignId, request.seq, set, {
      remove,
      condition: expr.compare('state', '=', from),
    }),
  ];
  if (to === 'deferred' && fields.retryAt !== undefined) {
    writes.push(retryPutWrite(tid, request.campaignId, fields.retryAt, request.seq));
  }
  if (counter) writes.push(campaignCountersWrite(tid, request.campaignId, { [counter]: 1 }));
  await tenant.transact([...writes, ...extra]);
}

/** A send that reached Meta but has no usable answer, or a failure to store the answer. */
async function markUnknown(
  tenant: TenantRepo,
  request: SendRequest,
  reason: string,
  errors: RecipientItem['errors'],
): Promise<SendOutcome> {
  // The lease stays: its expiry time marks when the outcome became unknown (reconcile uses it).
  await commitOutcome(tenant, request, 'sending', 'unknown', { reason, errors, keepLease: true });
  return { kind: 'unknown', reason };
}

/** Applies a Meta error to the recipient, the contact, the template or the account. */
async function handleMetaError(
  deps: ServiceDeps,
  ctx: TenantContext,
  request: SendRequest,
  error: MetaApiError,
  recipient: RecipientItem,
  contact: ContactItem | undefined,
  template: TemplateItem | undefined,
): Promise<SendOutcome> {
  const resolved = resolveDeps(deps);
  const tenant = deps.db.tenant(ctx);
  const nowEpoch = epochNow(resolved.clock);
  const cls = classifyMetaError(error.code, error.status);
  const code = error.code ?? error.status;
  const errors = appendError(recipient.errors, code, cls.kind);
  const failed = (reason: string): SendOutcome => ({ kind: 'failed', reason, code });
  const deferTo = (reason: string, retryAt: number): SendOutcome => ({
    kind: 'deferred',
    reason,
    retryAt,
  });
  const contactKey = recipient.contactKey;
  const contactWrite = (set: Record<string, unknown>): RepoWrite[] =>
    contact ? [updateContactWrite(ctx.tenantId, contactKey, { set })] : [];
  const templateWrite = (status: string): RepoWrite[] =>
    template
      ? [
          {
            update: tenantKeys.template(
              ctx.tenantId,
              template.accId,
              template.name,
              template.language,
            ),
            changes: { set: { status } },
            condition: expr.attributeExists('pk'),
          },
        ]
      : [];

  if (cls.alert && !cls.pauseAll) {
    await resolved.operatorAlert({
      severity: 'warning',
      title: 'WhatsApp template send error',
      tenantId: ctx.tenantId,
      code: String(code),
    });
  }

  switch (cls.kind) {
    case 'THROTTLE':
    case 'TRANSIENT': {
      if (cls.kind === 'TRANSIENT' && error.status >= 500) {
        // A 5xx may have been processed. Never resend without evidence.
        return markUnknown(tenant, request, 'server_error', errors);
      }
      const wait = Math.max(cls.deferSeconds, error.retryAfterSeconds ?? 0);
      const retryAt = nowEpoch + wait;
      await commitOutcome(tenant, request, 'sending', 'deferred', {
        reason: 'throttled',
        retryAt,
        errors,
      });
      return deferTo('throttled', retryAt);
    }
    case 'DEFER_24H': {
      const until = nowEpoch + DAY_SECONDS;
      await commitOutcome(
        tenant,
        request,
        'sending',
        recipient.attempts < MAX_DEFER_24H_ATTEMPTS ? 'deferred' : 'failed',
        {
          reason: 'marketing_limit',
          errors,
          ...(recipient.attempts < MAX_DEFER_24H_ATTEMPTS ? { retryAt: until } : {}),
        },
        contactWrite({ marketingBlockedUntil: new Date(until * 1000).toISOString() }),
        recipient.attempts < MAX_DEFER_24H_ATTEMPTS ? undefined : 'failed',
      );
      return recipient.attempts < MAX_DEFER_24H_ATTEMPTS
        ? deferTo('marketing_limit', until)
        : failed('marketing_limit');
    }
    case 'OPT_OUT':
      await suppressContact(deps, ctx, contactKey, {
        reason: `meta_${code}`,
        scope: 'marketing',
        source: 'send_error',
      });
      await commitOutcome(
        tenant,
        request,
        'sending',
        'failed',
        { reason: 'opt_out', errors },
        [],
        'failed',
      );
      return failed('opt_out');
    case 'UNDELIVERABLE': {
      const count = (contact?.undeliverableCount ?? 0) + 1;
      await commitOutcome(
        tenant,
        request,
        'sending',
        'failed',
        { reason: 'undeliverable', errors },
        contactWrite({ undeliverableCount: count }),
        'failed',
      );
      if (count >= UNDELIVERABLE_SUPPRESS_AFTER) {
        await suppressContact(deps, ctx, contactKey, {
          reason: `meta_${code}_repeated`,
          scope: 'all',
          source: 'send_error',
        });
      }
      return failed('undeliverable');
    }
    case 'AUTH':
    case 'PAUSE_ALL': {
      const retryAt = nowEpoch;
      await commitOutcome(tenant, request, 'sending', 'deferred', {
        reason: 'circuit_open',
        retryAt,
        errors,
      });
      await openCircuit(deps, ctx, request.accountId, {
        reason: `meta_error_${code}`,
        code,
        by: 'system',
      });
      return deferTo('circuit_open', retryAt);
    }
    case 'TEMPLATE_RESYNC':
      await commitOutcome(
        tenant,
        request,
        'sending',
        'failed',
        { reason: 'template_resync', errors },
        [],
        'failed',
      );
      await tenantAlert(deps, ctx, {
        kind: 'template_resync',
        text: 'Meta does not list a template you sent. Sync templates and try again.',
      });
      return failed('template_resync');
    case 'TEMPLATE_PAUSED': {
      const retryAt = nowEpoch + PAUSED_TEMPLATE_RETRY_SECONDS;
      await commitOutcome(
        tenant,
        request,
        'sending',
        'deferred',
        { reason: 'template_paused', retryAt, errors },
        templateWrite('PAUSED'),
      );
      return deferTo('template_paused', retryAt);
    }
    case 'TEMPLATE_DISABLED':
      await commitOutcome(
        tenant,
        request,
        'sending',
        'failed',
        { reason: 'template_disabled', errors },
        templateWrite('DISABLED'),
        'failed',
      );
      await tenantAlert(deps, ctx, {
        kind: 'template_disabled',
        text: 'Meta disabled a template you use. Its sends are stopped until you fix it.',
      });
      return failed('template_disabled');
    case 'WINDOW_CLOSED':
      await commitOutcome(
        tenant,
        request,
        'sending',
        'failed',
        { reason: 'window_closed', errors },
        [],
        'failed',
      );
      return failed('window_closed');
    default:
      await commitOutcome(
        tenant,
        request,
        'sending',
        'failed',
        { reason: cls.kind.toLowerCase(), errors },
        [],
        'failed',
      );
      return failed(cls.kind.toLowerCase());
  }
}

/**
 * Sends one queued recipient through Meta. The recipient must belong to a campaign in this tenant.
 * Returns what happened; never throws for a Meta refusal (it is classified instead).
 */
export async function sendRecipient(
  deps: ServiceDeps,
  ctx: TenantContext,
  resolve: AccountMetaResolver,
  request: SendRequest,
): Promise<SendOutcome> {
  const resolved = resolveDeps(deps);
  const tenant = deps.db.tenant(ctx);
  const nowEpoch = epochNow(resolved.clock);
  const recipient = await getRecipient(tenant, request.campaignId, request.seq);
  if (!recipient) return { kind: 'not_claimed' };
  const expected: 'queued' | 'sending' = request.claimed ? 'sending' : 'queued';
  if (recipient.state !== expected) return { kind: 'not_claimed' };

  const tenantItem = await getTenantItem(deps, ctx);
  const account = await getAccountItem(deps, ctx, request.accountId);
  const contact = await getContact(tenant, recipient.contactKey);
  const template = await getTemplate(
    tenant,
    request.accountId,
    request.templateName,
    normalizeLanguage(request.language),
  );
  const eligibility = checkEligibility({
    tenant: tenantItem,
    account,
    contact,
    template,
    ...(request.params === undefined ? {} : { params: request.params }),
    category: request.category,
    platformEnabled: await resolved.outboundEnabled(),
    now: resolved.clock(),
  });
  if (!eligibility.ok) {
    const from = expected;
    if (eligibility.action === 'skip') {
      // A queued recipient is skipped. A claimed one (sending) can only fail: the state table has
      // no sending -> skipped move.
      if (from === 'queued') {
        await commitOutcome(
          tenant,
          request,
          from,
          'skipped',
          { reason: eligibility.reason },
          [],
          'skipped',
        );
      } else {
        await commitOutcome(
          tenant,
          request,
          from,
          'failed',
          { reason: eligibility.reason },
          [],
          'failed',
        );
      }
      return { kind: 'skipped', reason: eligibility.reason };
    }
    const retryAt = eligibility.retryAt ?? nowEpoch + RETRY_NOT_SENT_SECONDS;
    await commitOutcome(tenant, request, from, 'deferred', { reason: eligibility.reason, retryAt });
    return { kind: 'deferred', reason: eligibility.reason, retryAt };
  }

  // Budget: only a contact that is not counted in the window adds to it.
  const newUnique = await isNewUnique(
    resolved,
    ctx,
    account.wabaId,
    recipient.contactKey,
    nowEpoch,
  );
  if (newUnique) {
    const state = await budgetState(
      resolved,
      ctx,
      account.wabaId,
      account.messagingLimit,
      nowEpoch,
    );
    if (!hasRoom(state)) {
      const retryAt = nextHourEpoch(nowEpoch);
      await commitOutcome(tenant, request, expected, 'deferred', {
        reason: 'budget_exhausted',
        retryAt,
      });
      return { kind: 'deferred', reason: 'budget_exhausted', retryAt };
    }
  }

  if (!request.claimed) {
    // 1. The intent: queued becomes sending, with a lease, before anything reaches Meta.
    try {
      await tenant.update(
        tenantKeys.recipient(ctx.tenantId, request.campaignId, request.seq),
        {
          set: { state: 'sending', leaseUntil: nowEpoch + SENDING_LEASE_SECONDS },
          add: { attempts: 1 },
        },
        { condition: expr.compare('state', '=', 'queued') },
      );
    } catch (error) {
      if (error instanceof ConditionFailedError) return { kind: 'not_claimed' };
      throw error;
    }
  }
  if (newUnique) {
    await recordNewUnique(resolved, ctx, account.wabaId, recipient.contactKey, nowEpoch);
  }

  let meta: Awaited<ReturnType<AccountMetaResolver>>;
  try {
    meta = await resolve(ctx, request.accountId);
  } catch {
    // The token could not be opened. Nothing was sent, so the recipient waits and tries later.
    const retryAt = nowEpoch + RETRY_NOT_SENT_SECONDS;
    await commitOutcome(tenant, request, 'sending', 'deferred', {
      reason: 'token_unavailable',
      retryAt,
    });
    return { kind: 'deferred', reason: 'token_unavailable', retryAt };
  }

  // 2. The Graph call. The callback data carries tenant, campaign and sequence for the status webhook.
  let result: Awaited<ReturnType<typeof sendTemplate>>;
  try {
    result = await sendTemplate(meta.client, meta.ref, {
      recipient: { phone: eligibility.to },
      templateName: request.templateName,
      language: normalizeLanguage(request.language),
      components: eligibility.components,
      bizOpaqueCallbackData: `${ctx.tenantId}.${request.campaignId}.${request.seq}`,
    });
  } catch (error) {
    if (error instanceof MetaApiError) {
      return handleMetaError(deps, ctx, request, error, recipient, contact, template ?? undefined);
    }
    if (error instanceof MetaResponseError) {
      return markUnknown(tenant, request, 'bad_response', recipient.errors);
    }
    // No answer at all (network, timeout). The request may have reached Meta, so do not resend.
    return markUnknown(
      tenant,
      request,
      'no_response',
      appendError(recipient.errors, 0, 'SEND_UNKNOWN'),
    );
  }

  // 3a. Accepted. The wamid is stored on the recipient, and the contact is stamped for pacing.
  if (result.wamid === '') {
    return markUnknown(tenant, request, 'missing_wamid', recipient.errors);
  }
  const at = isoNow(resolved.clock);
  const recipientKey = tenantKeys.recipient(ctx.tenantId, request.campaignId, request.seq);
  try {
    await tenant.update(
      recipientKey,
      {
        set: { state: 'accepted', status: 'accepted', rank: 0, wamid: result.wamid },
        remove: ['leaseUntil'],
      },
      { condition: expr.compare('state', '=', 'sending') },
    );
  } catch (error) {
    // A status webhook can arrive before this response is handled. The recipient has moved on, so
    // only the wamid is stored (it is needed to match later events).
    if (!(error instanceof ConditionFailedError)) throw error;
    await tenant.update(recipientKey, { set: { wamid: result.wamid } });
  }
  if (contact) {
    await tenant.update(tenantKeys.contact(ctx.tenantId, recipient.contactKey), {
      set: {
        lastOutboundAt: at,
        lastCampaign: { cid: request.campaignId, seq: request.seq, wamid: result.wamid, at },
      },
    });
  }
  return { kind: 'accepted', wamid: result.wamid, held: result.held };
}
