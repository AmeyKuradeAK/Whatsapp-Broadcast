// Campaigns: creation with a validated segment, an idempotent audience enqueue, a dry run that
// never calls Meta, start, pause and cancel (with the ACTIVE worker index), and the claim cursor.
// Maintenance steps (stale leases, unknown reconciliation, deferred promotion, finalization) are
// here too, so the worker only decides when to call them.

import {
  inSendWindow,
  matchesSegment,
  nextWindowStart,
  normalizeLanguage,
  parseSegmentSpec,
  type SegmentSpec,
  type SegmentSubject,
} from '@wbsaas/core';
import {
  activeDeleteWrite,
  activeWrite,
  type CampaignItem,
  type CampaignStatus,
  ConditionFailedError,
  type ContactItem,
  campaignCountersWrite,
  campaignSetWrite,
  campaignStatusWrite,
  campaignWrite,
  dueRetries,
  expr,
  getCampaign,
  getContact,
  getTemplate,
  listCampaignItems,
  type RecipientItem,
  recipientsPage,
  recipientUpdateWrite,
  recipientWrite,
  retryDeleteWrite,
  type TenantContext,
  type TenantRepo,
  TransactionConditionFailedError,
  tenantKeys,
} from '@wbsaas/db';
import { epochNow, isoNow, resolveDeps, type ServiceDeps } from './deps.ts';
import { CampaignNotFoundError, InvalidInputError, ServiceDisabledError } from './errors.ts';
import {
  checkEligibility,
  type EligibilityReason,
  type SendOutcome,
  type SendRequest,
  sendRecipient,
} from './send.ts';
import type { MessageCategory } from './suppression.ts';
import { getTemplateForSend } from './templates.ts';
import { type AccountMetaResolver, getAccountItem } from './tenancy/accounts.ts';
import { requireService } from './tenancy/registry.ts';
import { requireRole } from './tenancy/roles.ts';
import { getTenantItem } from './tenancy/tenants.ts';

/** Recipients per Query page. */
const PAGE = 100;
/** Hours after which an unknown outcome with no webhook is resolved as failed. */
export const UNKNOWN_RECONCILE_SECONDS = 60 * 60;
/** Audience writes per second (plan 4.5: 10 WU/s for imports and enqueue). */
export const ENQUEUE_WRITES_PER_SECOND = 10;

export interface CreateCampaignInput {
  readonly name: string;
  readonly accountId: string;
  readonly templateName: string;
  readonly language: string;
  /** The segment as untrusted input. It is validated before anything is stored. */
  readonly segment: unknown;
}

export interface AudienceMember {
  readonly contactKey: string;
  readonly contact: ContactItem;
}

export function categoryOf(templateCategory: string): MessageCategory {
  if (templateCategory === 'MARKETING') return 'marketing';
  if (templateCategory === 'AUTHENTICATION') return 'authentication';
  return 'utility';
}

function subjectOf(contact: ContactItem): SegmentSubject {
  return {
    tags: contact.tags,
    language: contact.language,
    optInCategories: contact.optIn.status === 'opted_in' ? contact.optIn.categories : [],
    attributes: contact.attributes,
    createdAt: contact.createdAt,
  };
}

/** Every contact of the tenant that matches the spec, sorted by contact key (a stable order). */
export async function audienceOf(
  deps: ServiceDeps,
  ctx: TenantContext,
  spec: SegmentSpec,
): Promise<AudienceMember[]> {
  const tenant = deps.db.tenant(ctx);
  const prefix = tenantKeys.contactsPrefix(ctx.tenantId);
  const members: AudienceMember[] = [];
  let startKey: { pk: string; sk: string } | undefined;
  do {
    const page = await tenant.query(prefix.pk, {
      skPrefix: prefix.skPrefix,
      limit: PAGE,
      ...(startKey ? { startKey } : {}),
    });
    for (const item of page.items) {
      const contact = item as unknown as ContactItem;
      const contactKey = String(item['sk']).replace(/^C#/, '');
      if (matchesSegment(spec, subjectOf(contact))) members.push({ contactKey, contact });
    }
    startKey = page.lastKey;
  } while (startKey);
  return members.sort((a, b) =>
    a.contactKey < b.contactKey ? -1 : a.contactKey > b.contactKey ? 1 : 0,
  );
}

function segmentOf(raw: string): SegmentSpec {
  const parsed = parseSegmentSpec(JSON.parse(raw));
  if (!parsed.ok) throw new InvalidInputError('SEGMENT');
  return parsed.value;
}

/** Creates a draft campaign. The template must exist and be APPROVED. Owner or member. */
export async function createCampaign(
  deps: ServiceDeps,
  ctx: TenantContext,
  input: CreateCampaignInput,
): Promise<{ campaignId: string }> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner', 'member']);
  const tenantItem = await getTenantItem(deps, ctx);
  requireService(tenantItem, 'outbound_campaigns');
  const name = input.name.trim();
  if (name === '' || name.length > 120) throw new InvalidInputError('NAME');
  const parsed = parseSegmentSpec(input.segment);
  if (!parsed.ok) throw new InvalidInputError('SEGMENT');
  const language = normalizeLanguage(input.language);
  await getTemplateForSend(deps, ctx, input.accountId, input.templateName, language);
  const campaignId = resolved.newId();
  const now = isoNow(resolved.clock);
  const item: CampaignItem = {
    ...tenantKeys.campaign(ctx.tenantId, campaignId),
    v: 1,
    t: 'campaign',
    name,
    accId: input.accountId,
    template: { name: input.templateName, language },
    segment: JSON.stringify(parsed.value),
    status: 'draft',
    accepted: 0,
    sent: 0,
    delivered: 0,
    read: 0,
    failed: 0,
    skipped: 0,
    cursor: 0,
    total: 0,
    createdBy: ctx.actor.id,
    createdAt: now,
  };
  await deps.db.tenant(ctx).put(item, { condition: expr.attributeNotExists('pk') });
  return { campaignId };
}

async function loadCampaign(
  deps: ServiceDeps,
  ctx: TenantContext,
  campaignId: string,
): Promise<CampaignItem> {
  const campaign = await getCampaign(deps.db.tenant(ctx), campaignId);
  if (!campaign) throw new CampaignNotFoundError();
  return campaign;
}

/**
 * Enqueues one recipient per matching contact. Idempotent: a recipient is written only if its
 * sequence is free, and a campaign that already has a total is not enqueued again. Writes are paced
 * at ENQUEUE_WRITES_PER_SECOND. Owner or member.
 */
export async function enqueueAudience(
  deps: ServiceDeps,
  ctx: TenantContext,
  campaignId: string,
): Promise<{ total: number; existing: number }> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner', 'member']);
  const campaign = await loadCampaign(deps, ctx, campaignId);
  if (campaign.status !== 'draft') throw new InvalidInputError('STATUS');
  if (campaign.total > 0) return { total: campaign.total, existing: campaign.total };
  const tenant = deps.db.tenant(ctx);
  const audience = await audienceOf(deps, ctx, segmentOf(campaign.segment));
  let existing = 0;
  let written = 0;
  for (const [index, member] of audience.entries()) {
    const seq = index + 1;
    const item: RecipientItem = {
      ...tenantKeys.recipient(ctx.tenantId, campaignId, seq),
      v: 1,
      t: 'recipient',
      contactKey: member.contactKey,
      state: 'queued',
      attempts: 0,
      errors: [],
    };
    try {
      await tenant.put(item, { condition: expr.attributeNotExists('pk') });
      written += 1;
    } catch (error) {
      if (!(error instanceof ConditionFailedError)) throw error;
      existing += 1;
    }
    if (written > 0 && written % ENQUEUE_WRITES_PER_SECOND === 0) await resolved.sleep(1000);
  }
  await tenant.update(
    tenantKeys.campaign(ctx.tenantId, campaignId),
    { set: { total: audience.length } },
    { condition: expr.compare('total', '=', 0) },
  );
  return { total: audience.length, existing };
}

export interface DryRunReport {
  readonly total: number;
  readonly ready: number;
  /** Counts of recipients that wait (outside the window, paced, marketing blocked). */
  readonly waiting: Partial<Record<EligibilityReason, number>>;
  /** Counts of recipients that would never be sent. */
  readonly skipped: Partial<Record<EligibilityReason, number>>;
  /** Earliest time a marketing message could leave, as ISO 8601. Null when no recipient is ready. */
  readonly firstSendAt: string | null;
}

/**
 * Counts what a start would do. Reads only: Meta is never called, and the platform switch does not
 * block the count (the report says what would happen once it is on).
 */
export async function dryRun(
  deps: ServiceDeps,
  ctx: TenantContext,
  campaignId: string,
): Promise<DryRunReport> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner', 'member']);
  const campaign = await loadCampaign(deps, ctx, campaignId);
  const tenantItem = await getTenantItem(deps, ctx);
  const account = await getAccountItem(deps, ctx, campaign.accId);
  const template = await getTemplate(
    deps.db.tenant(ctx),
    campaign.accId,
    campaign.template.name,
    campaign.template.language,
  );
  const category = categoryOf(template?.category ?? 'UTILITY');
  const now = resolved.clock();
  const audience = await audienceOf(deps, ctx, segmentOf(campaign.segment));
  let ready = 0;
  let firstSend: Date | null = null;
  const waiting: Partial<Record<EligibilityReason, number>> = {};
  const skipped: Partial<Record<EligibilityReason, number>> = {};
  for (const member of audience) {
    const decision = checkEligibility({
      tenant: tenantItem,
      account,
      contact: member.contact,
      template,
      category,
      platformEnabled: true,
      now,
    });
    if (decision.ok) {
      ready += 1;
      const at =
        category === 'marketing' && !inSendWindow(now, { timeZone: tenantItem.timezone })
          ? nextWindowStart(now, { timeZone: tenantItem.timezone })
          : now;
      if (firstSend === null || at < firstSend) firstSend = at;
    } else if (decision.action === 'defer') {
      waiting[decision.reason] = (waiting[decision.reason] ?? 0) + 1;
    } else {
      skipped[decision.reason] = (skipped[decision.reason] ?? 0) + 1;
    }
  }
  return {
    total: audience.length,
    ready,
    waiting,
    skipped,
    firstSendAt: firstSend ? firstSend.toISOString() : null,
  };
}

/** Starts a draft or paused campaign and adds it to the worker index. Owner or member. */
export async function startCampaign(
  deps: ServiceDeps,
  ctx: TenantContext,
  campaignId: string,
): Promise<void> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner', 'member']);
  const tenantItem = await getTenantItem(deps, ctx);
  if (tenantItem.status !== 'active') throw new ServiceDisabledError('outbound_campaigns');
  requireService(tenantItem, 'outbound_campaigns');
  const campaign = await loadCampaign(deps, ctx, campaignId);
  if (campaign.total === 0) throw new InvalidInputError('AUDIENCE_EMPTY');
  await getTemplateForSend(
    deps,
    ctx,
    campaign.accId,
    campaign.template.name,
    campaign.template.language,
  );
  const at = isoNow(resolved.clock);
  await deps.db
    .transactAcross(
      {
        tenant: [
          campaignStatusWrite(ctx.tenantId, campaignId, ['draft', 'paused'], 'running', {
            startedAt: at,
          }),
        ],
        platform: [activeWrite(ctx.tenantId, campaign.accId, campaignId, at)],
      },
      ctx,
    )
    .catch((error: unknown) => {
      if (error instanceof TransactionConditionFailedError) throw new InvalidInputError('STATUS');
      throw error;
    });
}

/** Pauses a running campaign and removes it from the worker index. Owner or member. */
export async function pauseCampaign(
  deps: ServiceDeps,
  ctx: TenantContext,
  campaignId: string,
): Promise<void> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner', 'member']);
  const campaign = await loadCampaign(deps, ctx, campaignId);
  await leaveIndex(deps, ctx, campaign, ['running'], 'paused');
}

/** Cancels a campaign that is not finished and removes it from the worker index. Owner or member. */
export async function cancelCampaign(
  deps: ServiceDeps,
  ctx: TenantContext,
  campaignId: string,
): Promise<void> {
  const resolved = resolveDeps(deps);
  await requireRole(resolved, ctx, ['owner', 'member']);
  const campaign = await loadCampaign(deps, ctx, campaignId);
  await leaveIndex(deps, ctx, campaign, ['draft', 'running', 'paused'], 'cancelled');
}

async function leaveIndex(
  deps: ServiceDeps,
  ctx: TenantContext,
  campaign: CampaignItem,
  from: readonly CampaignStatus[],
  to: CampaignStatus,
): Promise<void> {
  const writes = [campaignStatusWrite(ctx.tenantId, campaign.sk.replace(/^CMP#/, ''), from, to)];
  try {
    await deps.db.transactAcross(
      {
        tenant: writes,
        platform: [activeDeleteWrite(campaign.accId, campaign.sk.replace(/^CMP#/, ''))],
      },
      ctx,
    );
  } catch (error) {
    if (error instanceof TransactionConditionFailedError) throw new InvalidInputError('STATUS');
    throw error;
  }
}

/**
 * Claims up to `limit` queued recipients from the cursor. Each claim is a conditional write, so two
 * workers reading the same page cannot both claim a recipient. The cursor moves past the page.
 */
export async function claimBatch(
  deps: ServiceDeps,
  ctx: TenantContext,
  campaignId: string,
  limit: number,
  leaseSeconds: number,
): Promise<{ claimed: Array<{ seq: number; contactKey: string }>; exhausted: boolean }> {
  const resolved = resolveDeps(deps);
  const tenant = deps.db.tenant(ctx);
  const campaign = await loadCampaign(deps, ctx, campaignId);
  const page = await recipientsPage(
    tenant,
    campaignId,
    limit,
    campaign.cursor === 0 ? undefined : campaign.cursor,
  );
  const claimed: Array<{ seq: number; contactKey: string }> = [];
  const nowEpoch = epochNow(resolved.clock);
  for (const item of page.items) {
    if (item.state !== 'queued') continue;
    const seq = Number(String(item.sk).replace(/^R#/, ''));
    try {
      await tenant.update(
        tenantKeys.recipient(ctx.tenantId, campaignId, seq),
        { set: { state: 'sending', leaseUntil: nowEpoch + leaseSeconds }, add: { attempts: 1 } },
        { condition: expr.compare('state', '=', 'queued') },
      );
      claimed.push({ seq, contactKey: item.contactKey });
    } catch (error) {
      if (!(error instanceof ConditionFailedError)) throw error;
    }
  }
  const last = page.items.at(-1);
  const lastSeq = last ? Number(String(last.sk).replace(/^R#/, '')) : undefined;
  // Forward only: a worker that read an older cursor must not move it back.
  if (lastSeq !== undefined && lastSeq > campaign.cursor) {
    await tenant.update(tenantKeys.campaign(ctx.tenantId, campaignId), {
      set: { cursor: lastSeq },
    });
  }
  return { claimed, exhausted: page.items.length < limit };
}

/** Sends one claimed recipient (see sendRecipient). The claim already happened in claimBatch. */
export async function sendClaimed(
  deps: ServiceDeps,
  ctx: TenantContext,
  resolve: AccountMetaResolver,
  campaign: CampaignItem,
  seq: number,
): Promise<SendOutcome> {
  const request: SendRequest = {
    campaignId: campaign.sk.replace(/^CMP#/, ''),
    seq,
    accountId: campaign.accId,
    templateName: campaign.template.name,
    language: campaign.template.language,
    category: categoryOf(
      (
        await getTemplate(
          deps.db.tenant(ctx),
          campaign.accId,
          campaign.template.name,
          campaign.template.language,
        )
      )?.category ?? 'UTILITY',
    ),
    claimed: true,
  };
  return sendRecipient(deps, ctx, resolve, request);
}

/** Moves a campaign's stale "sending" recipients (lease expired) to unknown. Never resends them. */
export async function recoverStaleLeases(
  deps: ServiceDeps,
  ctx: TenantContext,
  campaignId: string,
): Promise<number> {
  const resolved = resolveDeps(deps);
  const nowEpoch = epochNow(resolved.clock);
  const tenant = deps.db.tenant(ctx);
  let recovered = 0;
  for (const recipient of await allRecipients(tenant, campaignId)) {
    if (recipient.state !== 'sending' || (recipient.leaseUntil ?? 0) >= nowEpoch) continue;
    const seq = Number(String(recipient.sk).replace(/^R#/, ''));
    try {
      await tenant.update(
        tenantKeys.recipient(ctx.tenantId, campaignId, seq),
        { set: { state: 'unknown' } },
        {
          condition: expr.and(
            expr.compare('state', '=', 'sending'),
            expr.compare('leaseUntil', '<', nowEpoch),
          ),
        },
      );
      recovered += 1;
    } catch (error) {
      if (!(error instanceof ConditionFailedError)) throw error;
    }
  }
  return recovered;
}

/** Resolves unknown recipients older than an hour as failed: no outcome was ever reported. */
export async function reconcileUnknown(
  deps: ServiceDeps,
  ctx: TenantContext,
  campaignId: string,
): Promise<number> {
  const resolved = resolveDeps(deps);
  const nowEpoch = epochNow(resolved.clock);
  const tenant = deps.db.tenant(ctx);
  let resolvedCount = 0;
  for (const recipient of await allRecipients(tenant, campaignId)) {
    if (recipient.state !== 'unknown') continue;
    if ((recipient.leaseUntil ?? nowEpoch) > nowEpoch - UNKNOWN_RECONCILE_SECONDS) continue;
    const seq = Number(String(recipient.sk).replace(/^R#/, ''));
    await tenant.transact([
      recipientUpdateWrite(
        ctx.tenantId,
        campaignId,
        seq,
        { state: 'failed', reason: 'no_outcome' },
        {
          remove: ['leaseUntil'],
          condition: expr.compare('state', '=', 'unknown'),
        },
      ),
      campaignCountersWrite(ctx.tenantId, campaignId, { failed: 1 }),
    ]);
    resolvedCount += 1;
  }
  return resolvedCount;
}

/** Moves due deferred recipients back to queued and resets the cursor so the claim sees them. */
export async function promoteDueDeferred(
  deps: ServiceDeps,
  ctx: TenantContext,
  campaignId: string,
): Promise<number> {
  const resolved = resolveDeps(deps);
  const nowEpoch = epochNow(resolved.clock);
  const tenant = deps.db.tenant(ctx);
  const due = await dueRetries(tenant, campaignId, nowEpoch, PAGE);
  let promoted = 0;
  for (const { dueEpoch, seq } of due) {
    const recipient = await tenant.get(tenantKeys.recipient(ctx.tenantId, campaignId, seq));
    const writes = [retryDeleteWrite(ctx.tenantId, campaignId, dueEpoch, seq)];
    if (recipient?.['state'] === 'deferred') {
      writes.push(
        recipientUpdateWrite(
          ctx.tenantId,
          campaignId,
          seq,
          { state: 'queued' },
          {
            remove: ['nextAttemptAt'],
            condition: expr.compare('state', '=', 'deferred'),
          },
        ),
      );
      promoted += 1;
    }
    await tenant.transact([...writes, campaignSetWrite(ctx.tenantId, campaignId, { cursor: 0 })]);
  }
  return promoted;
}

/** Completes a running campaign with no open recipients and removes it from the worker index. */
export async function finalizeCampaign(
  deps: ServiceDeps,
  ctx: TenantContext,
  campaignId: string,
): Promise<'completed' | 'open'> {
  const campaign = await loadCampaign(deps, ctx, campaignId);
  if (campaign.status !== 'running') return 'open';
  const open = (await allRecipients(deps.db.tenant(ctx), campaignId)).some((recipient) =>
    ['queued', 'deferred', 'sending', 'unknown'].includes(recipient.state),
  );
  if (open) return 'open';
  try {
    await deps.db.transactAcross(
      {
        tenant: [campaignStatusWrite(ctx.tenantId, campaignId, ['running'], 'completed')],
        platform: [activeDeleteWrite(campaign.accId, campaignId)],
      },
      ctx,
    );
  } catch (error) {
    if (error instanceof TransactionConditionFailedError) return 'open';
    throw error;
  }
  return 'completed';
}

/** Every recipient of a campaign, in sequence order. Reads the whole campaign partition. */
export async function allRecipients(
  tenant: TenantRepo,
  campaignId: string,
): Promise<RecipientItem[]> {
  const items: RecipientItem[] = [];
  let after: number | undefined;
  for (;;) {
    const page = await recipientsPage(tenant, campaignId, PAGE, after);
    items.push(...page.items);
    if (!page.lastKey || page.items.length === 0) break;
    after = Number(String(page.lastKey.sk).replace(/^R#/, ''));
  }
  return items;
}

/** Lists campaigns of the tenant, newest first. */
export async function listCampaigns(
  deps: ServiceDeps,
  ctx: TenantContext,
  limit = 25,
): Promise<CampaignItem[]> {
  return listCampaignItems(deps.db.tenant(ctx), limit);
}
