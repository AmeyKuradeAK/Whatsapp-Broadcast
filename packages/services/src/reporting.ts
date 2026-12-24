// Campaign report: counts by state and status, failures by Meta code with a plain-language reason,
// and billable messages by category (from the pricing that status webhooks carry). Outbound only,
// so replies are not counted. The report is cached in the campaign item for 60 seconds.
import { campaignSetWrite, getCampaign, type RecipientItem, type TenantContext } from '@wbsaas/db';
import { allRecipients } from './campaigns.ts';
import { epochNow, resolveDeps, type ServiceDeps } from './deps.ts';
import { CampaignNotFoundError } from './errors.ts';

export const REPORT_CACHE_SECONDS = 60;
/** The cache item must stay under the 1 KB item guidance; long failure lists are cut. */
const MAX_FAILURE_ROWS = 8;

/** Plain-language reasons for the codes a campaign is most likely to show. */
export const FAILURE_REASONS: Readonly<Record<string, string>> = {
  '131049': 'Marketing limit for this person. Meta allows another try after 24 hours.',
  '131066': 'Marketing limit for this person. Meta allows another try after 24 hours.',
  '131050': 'The person opted out of marketing.',
  '131026': 'WhatsApp could not deliver to this number.',
  '131047': 'The 24-hour window is closed. Only an approved template can be sent.',
  '131048': 'Sending was paused because of spam signals on the number.',
  '131042': 'Payment problem on the WhatsApp Business account.',
  '131057': 'The WhatsApp Business account is in maintenance mode.',
  '131063': 'Marketing templates are off for this account.',
  '131064': 'The account has a messaging problem. Sending from the number is paused.',
  '135000': 'Meta dropped messages during pacing. Sending from the number is paused.',
  '132015': 'The template is paused for low quality.',
  '132016': 'The template is disabled.',
  '132007': 'The template breaks a Meta policy.',
  '132001': 'Meta does not list this template in this language.',
  '190': 'The access token is no longer valid.',
  '368': 'The account is restricted for a policy issue.',
  '133016': 'The number is blocked by a registration limit.',
};

export function reasonFor(code: number | null, fallback: string): string {
  if (code === null) return fallback;
  return FAILURE_REASONS[String(code)] ?? fallback;
}

export interface CampaignReport {
  readonly total: number;
  readonly pending: number;
  readonly skipped: number;
  readonly accepted: number;
  readonly sent: number;
  readonly delivered: number;
  readonly read: number;
  readonly failed: number;
  readonly failuresByCode: ReadonlyArray<{
    readonly code: number | null;
    readonly count: number;
    readonly reason: string;
  }>;
  readonly billable: Readonly<Record<string, number>>;
  readonly generatedAt: string;
}

/** Builds the report from recipient rows. Pure, so the counts are easy to test. */
export function summarizeRecipients(
  recipients: readonly RecipientItem[],
  generatedAt: string,
): CampaignReport {
  let pending = 0;
  let skipped = 0;
  let accepted = 0;
  let sent = 0;
  let delivered = 0;
  let read = 0;
  let failed = 0;
  const failures = new Map<number | null, number>();
  const billable: Record<string, number> = {};
  for (const recipient of recipients) {
    if (['queued', 'deferred', 'sending', 'unknown'].includes(recipient.state)) pending += 1;
    if (recipient.state === 'skipped') skipped += 1;
    if (recipient.wamid !== undefined) accepted += 1;
    // Funnel counts: a message that reached read also counts as sent and delivered.
    if (['sent', 'delivered', 'read'].includes(recipient.status ?? '')) sent += 1;
    if (['delivered', 'read'].includes(recipient.status ?? '')) delivered += 1;
    if (recipient.status === 'read') read += 1;
    if (recipient.state === 'failed' || recipient.status === 'failed') {
      failed += 1;
      const code = recipient.errors.at(-1)?.code ?? null;
      const key = code === null || code === 0 ? null : code;
      failures.set(key, (failures.get(key) ?? 0) + 1);
    }
    if (recipient.pricing?.billable) {
      const category = recipient.pricing.category;
      billable[category] = (billable[category] ?? 0) + 1;
    }
  }
  const failuresByCode = [...failures.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_FAILURE_ROWS)
    .map(([code, count]) => ({ code, count, reason: reasonFor(code, 'Failed at Meta.') }));
  return {
    total: recipients.length,
    pending,
    skipped,
    accepted,
    sent,
    delivered,
    read,
    failed,
    failuresByCode,
    billable,
    generatedAt,
  };
}

/** The campaign report. Served from the 60 second cache in the campaign item when it is fresh. */
export async function campaignReport(
  deps: ServiceDeps,
  ctx: TenantContext,
  campaignId: string,
): Promise<CampaignReport> {
  const resolved = resolveDeps(deps);
  const tenant = deps.db.tenant(ctx);
  const campaign = await getCampaign(tenant, campaignId);
  if (!campaign) throw new CampaignNotFoundError();
  const nowEpoch = epochNow(resolved.clock);
  if (
    campaign.reportCache &&
    campaign.reportCacheAt !== undefined &&
    nowEpoch - campaign.reportCacheAt < REPORT_CACHE_SECONDS
  ) {
    return JSON.parse(campaign.reportCache) as CampaignReport;
  }
  const generatedAt = new Date(nowEpoch * 1000).toISOString();
  const report = summarizeRecipients(await allRecipients(tenant, campaignId), generatedAt);
  const cache = JSON.stringify(report);
  if (cache.length <= 3000) {
    await tenant.transact([
      campaignSetWrite(ctx.tenantId, campaignId, { reportCache: cache, reportCacheAt: nowEpoch }),
    ]);
  }
  return report;
}
