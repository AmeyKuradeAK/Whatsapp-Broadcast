// Delivery status from Meta status webhooks (port of status.py). Each event names its recipient in
// biz_opaque_callback_data ("tid.cid.seq"). The tenant in that string must be the tenant the webhook
// was routed to, or the event is rejected. The rank rule (core nextMessageStatus) keeps a late event
// from overwriting a later state. A batch is collapsed per wamid before any write, and the campaign
// counters take one ADD per batch.
import {
  canTransition,
  classifyMetaError,
  type MessageStatus,
  nextMessageStatus,
} from '@wbsaas/core';
import {
  ConditionFailedError,
  type CounterField,
  campaignCountersWrite,
  expr,
  getCampaign,
  getContact,
  getRecipient,
  getTemplate,
  type RecipientItem,
  type TenantContext,
  type TenantRepo,
  tenantKeys,
} from '@wbsaas/db';
import { openCircuit } from './accountEvents.ts';
import { DAY_SECONDS } from './budget.ts';
import { epochNow, resolveDeps, type ServiceDeps } from './deps.ts';
import { UNDELIVERABLE_SUPPRESS_AFTER } from './send.ts';
import { suppressContact } from './suppression.ts';

export type StatusName = 'sent' | 'delivered' | 'read' | 'failed';

export interface StatusEvent {
  readonly wamid: string;
  readonly status: StatusName;
  /** biz_opaque_callback_data as Meta echoes it: "<tid>.<cid>.<seq>". */
  readonly callbackData?: string | undefined;
  /** The Meta error code of a failed status. */
  readonly errorCode?: number | null | undefined;
  readonly pricing?: { readonly category: string; readonly billable: boolean } | undefined;
}

export interface StatusBatchResult {
  readonly applied: number;
  readonly ignored: number;
  /** The callback data named another tenant. Nothing was written for these. */
  readonly rejected: number;
  /** The callback data did not parse, or the recipient does not exist. */
  readonly unresolved: number;
}

const CALLBACK = /^([0-9A-HJKMNP-TV-Z]{12})\.([A-Za-z0-9_-]{1,64})\.(\d{1,8})$/;
const RANK: Record<MessageStatus, number> = {
  accepted: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 4,
};

/**
 * One event per wamid. Priority: read, then delivered, then failed, then sent. Failed beats sent
 * (it is later and terminal) but never delivered or read, which the rank rule would refuse anyway.
 */
export function collapseStatusEvents(events: readonly StatusEvent[]): StatusEvent[] {
  const priority: StatusName[] = ['read', 'delivered', 'failed', 'sent'];
  const byWamid = new Map<string, StatusEvent[]>();
  for (const event of events) {
    const group = byWamid.get(event.wamid) ?? [];
    group.push(event);
    byWamid.set(event.wamid, group);
  }
  const collapsed: StatusEvent[] = [];
  for (const group of byWamid.values()) {
    const chosen = priority
      .map((name) => group.find((e) => e.status === name))
      .find((e) => e !== undefined);
    if (!chosen) continue;
    const pricing = group.find((e) => e.pricing !== undefined)?.pricing;
    collapsed.push(pricing === undefined ? chosen : { ...chosen, pricing });
  }
  return collapsed;
}

function parseCallback(raw: string | undefined): { tid: string; cid: string; seq: number } | null {
  if (!raw) return null;
  const match = CALLBACK.exec(raw);
  if (!match || match[1] === undefined || match[2] === undefined || match[3] === undefined)
    return null;
  return { tid: match[1], cid: match[2], seq: Number(match[3]) };
}

/** Applies one batch of status events for the routed tenant. */
export async function applyStatusBatch(
  deps: ServiceDeps,
  ctx: TenantContext,
  events: readonly StatusEvent[],
): Promise<StatusBatchResult> {
  const tenant = deps.db.tenant(ctx);
  let applied = 0;
  let ignored = 0;
  let rejected = 0;
  let unresolved = 0;
  const deltas = new Map<string, Partial<Record<CounterField, number>>>();
  for (const event of collapseStatusEvents(events)) {
    const callback = parseCallback(event.callbackData);
    if (!callback) {
      unresolved += 1;
      continue;
    }
    if (callback.tid !== ctx.tenantId) {
      rejected += 1;
      continue;
    }
    const recipient = await getRecipient(tenant, callback.cid, callback.seq);
    if (!recipient) {
      unresolved += 1;
      continue;
    }
    if (recipient.wamid !== undefined && recipient.wamid !== event.wamid) {
      ignored += 1;
      continue;
    }
    const current = (recipient.status ?? null) as MessageStatus | null;
    const next = nextMessageStatus(current, event.status);
    if (next === null) {
      ignored += 1;
      continue;
    }
    const counted = await writeStatus(
      ctx,
      tenant,
      callback.cid,
      callback.seq,
      recipient,
      event,
      next,
    );
    if (!counted) {
      ignored += 1;
      continue;
    }
    applied += 1;
    const counter: CounterField = next === 'failed' ? 'failed' : (next as CounterField);
    const bucket = deltas.get(callback.cid) ?? {};
    bucket[counter] = (bucket[counter] ?? 0) + 1;
    deltas.set(callback.cid, bucket);
    if (next === 'failed') await classifyFailure(deps, ctx, callback.cid, recipient, event);
  }
  for (const [cid, adds] of deltas) {
    await tenant.transact([campaignCountersWrite(ctx.tenantId, cid, adds)]);
  }
  return { applied, ignored, rejected, unresolved };
}

async function writeStatus(
  ctx: TenantContext,
  tenant: TenantRepo,
  cid: string,
  seq: number,
  recipient: RecipientItem,
  event: StatusEvent,
  next: MessageStatus,
): Promise<boolean> {
  const key = tenantKeys.recipient(ctx.tenantId, cid, seq);
  const pricing = event.pricing ? { pricing: event.pricing } : {};
  if (next === 'failed') {
    const code = event.errorCode ?? null;
    const errors = [...recipient.errors, { code: code ?? 0, title: 'meta_status_failed' }].slice(
      -3,
    );
    if (!canTransition(recipient.state, 'failed')) return false;
    try {
      await tenant.update(
        key,
        {
          set: { state: 'failed', status: 'failed', reason: 'status_failed', errors, ...pricing },
          remove: ['leaseUntil'],
        },
        {
          condition: expr.and(
            expr.or(
              expr.compare('state', '=', 'sending'),
              expr.compare('state', '=', 'accepted'),
              expr.compare('state', '=', 'sent'),
              expr.compare('state', '=', 'unknown'),
            ),
            expr.or(
              expr.attributeNotExists('status'),
              expr.compare('status', '=', 'accepted'),
              expr.compare('status', '=', 'sent'),
            ),
          ),
        },
      );
      return true;
    } catch (error) {
      if (error instanceof ConditionFailedError) return false;
      throw error;
    }
  }
  const rank = RANK[next];
  const state = next;
  if (!canTransition(recipient.state, state)) return false;
  return tenant.setRanked(key, rank, { state, status: next, ...pricing });
}

/**
 * The classifier for a failed status (the message was accepted, then failed). It applies side
 * effects only: a message is never resent from a status webhook.
 */
async function classifyFailure(
  deps: ServiceDeps,
  ctx: TenantContext,
  cid: string,
  recipient: RecipientItem,
  event: StatusEvent,
): Promise<void> {
  const resolved = resolveDeps(deps);
  const tenant = deps.db.tenant(ctx);
  const code = event.errorCode ?? null;
  if (code === null) return;
  const cls = classifyMetaError(code, null);
  const contact = await getContact(tenant, recipient.contactKey);
  const nowEpoch = epochNow(resolved.clock);
  if (cls.kind === 'OPT_OUT') {
    await suppressContact(deps, ctx, recipient.contactKey, {
      reason: `meta_${code}`,
      scope: 'marketing',
      source: 'status',
    });
    return;
  }
  if (cls.kind === 'UNDELIVERABLE') {
    const count = (contact?.undeliverableCount ?? 0) + 1;
    await tenant.update(tenantKeys.contact(ctx.tenantId, recipient.contactKey), {
      set: { undeliverableCount: count },
    });
    if (count >= UNDELIVERABLE_SUPPRESS_AFTER) {
      await suppressContact(deps, ctx, recipient.contactKey, {
        reason: `meta_${code}_repeated`,
        scope: 'all',
        source: 'status',
      });
    }
    return;
  }
  if (cls.kind === 'DEFER_24H') {
    await tenant.update(tenantKeys.contact(ctx.tenantId, recipient.contactKey), {
      set: { marketingBlockedUntil: new Date((nowEpoch + DAY_SECONDS) * 1000).toISOString() },
    });
    return;
  }
  if (cls.kind === 'PAUSE_ALL' || cls.kind === 'AUTH') {
    const campaign = await getCampaign(tenant, cid);
    if (campaign) {
      await openCircuit(deps, ctx, campaign.accId, {
        reason: `meta_status_${code}`,
        code,
        by: 'system',
      });
    }
    return;
  }
  if (cls.kind === 'TEMPLATE_PAUSED' || cls.kind === 'TEMPLATE_DISABLED') {
    const campaign = await getCampaign(tenant, cid);
    if (!campaign) return;
    const template = await getTemplate(
      tenant,
      campaign.accId,
      campaign.template.name,
      campaign.template.language,
    );
    if (!template) return;
    await tenant.update(
      tenantKeys.template(ctx.tenantId, template.accId, template.name, template.language),
      {
        set: { status: cls.kind === 'TEMPLATE_PAUSED' ? 'PAUSED' : 'DISABLED' },
      },
    );
  }
}
