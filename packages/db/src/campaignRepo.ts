// Campaigns, recipients, the retry queue and the ACTIVE worker index. Every function builds its
// keys with tenantKeys (or platformKeys for ACTIVE), so the scope checks in tenantRepo still apply.
// Writes that belong in one transaction are returned as RepoWrite values for the caller to commit.
import type { SegmentFilterClause } from '@wbsaas/core';
import type { EntityItem } from './entities.ts';
import { type Expression, expr } from './expressions.ts';
import { epochKey, type KeyPair, tenantKeys } from './keys.ts';
import type { PlatformRepo, RepoWrite, TenantRepo } from './tenantRepo.ts';

export type CampaignItem = EntityItem<'campaign'>;
export type RecipientItem = EntityItem<'recipient'>;
export type ActiveItem = EntityItem<'active'>;
export type CampaignStatus = CampaignItem['status'];
export type CounterField = 'accepted' | 'sent' | 'delivered' | 'read' | 'failed' | 'skipped';

const SEQUENCE_MAX = '99999999';

export async function getCampaign(
  tenant: TenantRepo,
  cid: string,
): Promise<CampaignItem | undefined> {
  return (await tenant.get(tenantKeys.campaign(tenant.tenantId, cid))) as CampaignItem | undefined;
}

/** Newest first (ULID order), one page. */
export async function listCampaignItems(tenant: TenantRepo, limit = 25): Promise<CampaignItem[]> {
  const prefix = tenantKeys.campaignsPrefix(tenant.tenantId);
  const page = await tenant.query(prefix.pk, { skPrefix: prefix.skPrefix, forward: false, limit });
  return page.items as CampaignItem[];
}

export function campaignWrite(item: CampaignItem): RepoWrite {
  return { put: item, condition: expr.attributeNotExists('pk') };
}

/** Moves a campaign to `to` only when it is in one of `from`. */
export function campaignStatusWrite(
  tid: string,
  cid: string,
  from: readonly CampaignStatus[],
  to: CampaignStatus,
  extra: Record<string, unknown> = {},
): RepoWrite {
  const allowed = from.map((status) => expr.compare('status', '=', status));
  return {
    update: tenantKeys.campaign(tid, cid),
    changes: { set: { ...extra, status: to } },
    condition: allowed.length === 1 && allowed[0] ? allowed[0] : expr.or(...allowed),
  };
}

export function campaignSetWrite(
  tid: string,
  cid: string,
  set: Record<string, unknown>,
  condition?: Expression,
): RepoWrite {
  return {
    update: tenantKeys.campaign(tid, cid),
    changes: { set },
    condition: condition
      ? expr.and(expr.attributeExists('pk'), condition)
      : expr.attributeExists('pk'),
  };
}

/** One ADD per campaign per batch of status events. Empty adds are not allowed. */
export function campaignCountersWrite(
  tid: string,
  cid: string,
  adds: Partial<Record<CounterField, number>>,
): RepoWrite {
  const add: Record<string, number> = {};
  for (const [field, amount] of Object.entries(adds)) {
    if (amount !== undefined && amount !== 0) add[field] = amount;
  }
  return {
    update: tenantKeys.campaign(tid, cid),
    changes: { add },
    condition: expr.attributeExists('pk'),
  };
}

/** A recipient row. Refused when it exists: a second enqueue of the same sequence is a no-op. */
export function recipientWrite(item: RecipientItem): RepoWrite {
  return { put: item, condition: expr.attributeNotExists('pk') };
}

export async function getRecipient(
  tenant: TenantRepo,
  cid: string,
  seq: number,
): Promise<RecipientItem | undefined> {
  const key = tenantKeys.recipient(tenant.tenantId, cid, seq);
  return (await tenant.get(key)) as RecipientItem | undefined;
}

/** One page of recipients from `after` (exclusive), in sequence order. */
export async function recipientsPage(
  tenant: TenantRepo,
  cid: string,
  limit: number,
  after?: number,
): Promise<{ items: RecipientItem[]; lastKey?: KeyPair }> {
  const prefix = tenantKeys.recipientsPrefix(tenant.tenantId, cid);
  const page = await tenant.query(prefix.pk, {
    skPrefix: prefix.skPrefix,
    limit,
    ...(after === undefined ? {} : { startKey: tenantKeys.recipient(tenant.tenantId, cid, after) }),
  });
  return page.lastKey
    ? { items: page.items as RecipientItem[], lastKey: page.lastKey }
    : { items: page.items as RecipientItem[] };
}

/**
 * Claim: queued becomes sending with a lease. The condition makes two workers that read the same
 * recipient race safely: exactly one write succeeds.
 */
export function claimRecipientWrite(
  tid: string,
  cid: string,
  seq: number,
  leaseUntil: number,
): RepoWrite {
  return {
    update: tenantKeys.recipient(tid, cid, seq),
    changes: { set: { state: 'sending', leaseUntil }, add: { attempts: 1 } },
    condition: expr.compare('state', '=', 'queued'),
  };
}

/** A recipient update. The row must exist. `condition` narrows it further when needed. */
export function recipientUpdateWrite(
  tid: string,
  cid: string,
  seq: number,
  set: Record<string, unknown>,
  options: { remove?: readonly string[]; condition?: Expression } = {},
): RepoWrite {
  const key = tenantKeys.recipient(tid, cid, seq);
  return {
    update: key,
    changes: { set, ...(options.remove ? { remove: options.remove } : {}) },
    condition: options.condition
      ? expr.and(expr.attributeExists('pk'), options.condition)
      : expr.attributeExists('pk'),
  };
}

export function retryPutWrite(tid: string, cid: string, dueEpoch: number, seq: number): RepoWrite {
  const key = tenantKeys.retry(tid, cid, dueEpoch, seq);
  return { put: { ...key, v: 1, t: 'retry', seq } };
}

export function retryDeleteWrite(
  tid: string,
  cid: string,
  dueEpoch: number,
  seq: number,
): RepoWrite {
  return { delete: tenantKeys.retry(tid, cid, dueEpoch, seq) };
}

/** Retry queue items due at or before `nowEpoch`, oldest first. */
export async function dueRetries(
  tenant: TenantRepo,
  cid: string,
  nowEpoch: number,
  limit: number,
): Promise<Array<{ dueEpoch: number; seq: number }>> {
  const prefix = tenantKeys.recipientsPrefix(tenant.tenantId, cid);
  const page = await tenant.query(prefix.pk, {
    skPrefix: 'Q#',
    sortCondition: expr.compare('sk', '<=', `Q#${epochKey(nowEpoch)}#${SEQUENCE_MAX}`),
    limit,
  });
  return page.items.flatMap((item) => {
    const seq = item['seq'];
    const sk = String(item['sk'] ?? '');
    const match = /^Q#(\d{10})#/.exec(sk);
    if (typeof seq !== 'number' || !match) return [];
    return [{ dueEpoch: Number(match[1]), seq }];
  });
}

/** Worker index row: ACTIVE / <accId>#<cid>. Written in the same transaction as campaign start. */
export function activeWrite(tid: string, accId: string, cid: string, since: string): RepoWrite {
  const key = tenantKeys.activeCampaign(accId, cid);
  return { put: { ...key, v: 1, t: 'active', tid, since } };
}

export function activeDeleteWrite(accId: string, cid: string): RepoWrite {
  return { delete: tenantKeys.activeCampaign(accId, cid) };
}

/** Every ACTIVE row (platform partition). The worker reads it each tick. */
export async function listActive(platform: PlatformRepo): Promise<ActiveItem[]> {
  const items: ActiveItem[] = [];
  let startKey: KeyPair | undefined;
  do {
    const page = await platform.query('ACTIVE', startKey ? { startKey } : {});
    items.push(...(page.items as ActiveItem[]));
    startKey = page.lastKey;
  } while (startKey);
  return items;
}

/**
 * A DynamoDB filter for the top-level segment clauses. `contains` for tags, `=` for language and a
 * BETWEEN for createdAt. Placeholders carry their own prefix so they never collide with the
 * placeholders of a key condition built elsewhere.
 */
let filterSequence = 0;
export function segmentFilterExpression(
  clauses: readonly SegmentFilterClause[],
): Expression | undefined {
  if (clauses.length === 0) return undefined;
  const parts: Expression[] = clauses.map((clause) => {
    filterSequence += 1;
    const name = `#seg${filterSequence}`;
    const attribute = clause.attribute;
    if (clause.op === 'contains') {
      const value = `:segv${filterSequence}`;
      return {
        expression: `contains(${name}, ${value})`,
        names: { [name]: attribute },
        values: { [value]: clause.value },
      };
    }
    if (clause.op === 'between') {
      const low = `:segl${filterSequence}`;
      const high = `:segh${filterSequence}`;
      return {
        expression: `${name} BETWEEN ${low} AND ${high}`,
        names: { [name]: attribute },
        values: { [low]: clause.value[0], [high]: clause.value[1] },
      };
    }
    return expr.compare(attribute, '=', clause.value);
  });
  return parts.length === 1 && parts[0] ? parts[0] : expr.and(...parts);
}
