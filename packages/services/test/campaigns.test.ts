// Campaign engine (Task 4, block C). Port of the intent of test_campaigns.py (25): validation,
// idempotent enqueue, dry run, start and cancel, the claim race, and DSL injection refusals.
import { tenantKeys } from '@wbsaas/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cancelCampaign,
  claimBatch,
  createCampaign,
  dryRun,
  enqueueAudience,
  InvalidInputError,
  setSendingEnabled,
  startCampaign,
  TemplateNotApprovedError,
} from '../src/index.ts';
import {
  connectFake,
  createHarness,
  type Harness,
  makeTenant,
  putTemplate,
  seedContact,
  type TenantFixture,
} from './helpers.ts';

interface Ready {
  readonly h: Harness;
  readonly t: TenantFixture;
  readonly accountId: string;
}

async function ready(): Promise<Ready> {
  const h = await createHarness();
  const t = await makeTenant(h);
  const account = await connectFake(h, t.owner);
  await setSendingEnabled(h.deps, t.owner, true);
  await putTemplate(h, t.tid, account.accountId, 'order_ready');
  return { h, t, accountId: account.accountId };
}

const UTILITY_SEGMENT = { all: [{ field: 'optIn', op: 'has', value: 'utility' }] };

async function draft(r: Ready, segment: unknown = UTILITY_SEGMENT): Promise<string> {
  const { campaignId } = await createCampaign(r.h.deps, r.t.owner, {
    name: 'Weekly',
    accountId: r.accountId,
    templateName: 'order_ready',
    language: 'en_US',
    segment,
  });
  return campaignId;
}

describe('campaign creation', () => {
  let r: Ready;
  beforeEach(async () => {
    r = await ready();
  });
  afterEach(async () => {
    await r.h.close();
  });

  it('refuses a template that is not APPROVED', async () => {
    await putTemplate(r.h, r.t.tid, r.accountId, 'pending_one', { status: 'PENDING' });
    await expect(
      createCampaign(r.h.deps, r.t.owner, {
        name: 'Weekly',
        accountId: r.accountId,
        templateName: 'pending_one',
        language: 'en_US',
        segment: UTILITY_SEGMENT,
      }),
    ).rejects.toBeInstanceOf(TemplateNotApprovedError);
  });

  it('refuses a segment with a storage key or a Mongo operator, and stores nothing', async () => {
    const attacks: unknown[] = [
      { all: [{ field: 'optIn', op: 'has', value: 'utility' }], tenantId: 'OTHER' },
      { all: [{ field: 'attribute', name: 'city', op: 'equals', value: { $ne: 'x' } }] },
      { all: [{ field: 'tags', op: '$regex', value: '.*' }] },
      { all: [{ field: 'tags', op: 'has', value: 'vip' }, { field: 'raw', op: 'has', value: 'x' }] },
    ];
    for (const segment of attacks) {
      await expect(draft(r, segment)).rejects.toBeInstanceOf(InvalidInputError);
    }
    const campaigns = await r.h.db.tenant(r.t.owner).query(`T#${r.t.tid}`, { skPrefix: 'CMP#' });
    expect(campaigns.items).toHaveLength(0);
  });
});

describe('enqueue, dry run and start', () => {
  let r: Ready;
  beforeEach(async () => {
    r = await ready();
  });
  afterEach(async () => {
    await r.h.close();
  });

  it('enqueues one recipient per matching contact, paced at 10 writes per second, and is idempotent', async () => {
    for (let index = 0; index < 1_000; index += 1) {
      await seedContact(r.h, r.t.owner, `+9198${String(10_000_000 + index).padStart(8, '0')}`);
    }
    const campaignId = await draft(r);
    const sleepsBefore = r.h.sleeps.length;
    expect(await enqueueAudience(r.h.deps, r.t.owner, campaignId)).toEqual({ total: 1_000, existing: 0 });
    expect(r.h.sleeps.length - sleepsBefore).toBe(100);
    expect(r.h.sleeps.every((ms) => ms === 1000)).toBe(true);
    const again = await enqueueAudience(r.h.deps, r.t.owner, campaignId);
    expect(again.total).toBe(1_000);
    const campaign = await r.h.db.tenant(r.t.owner).get(tenantKeys.campaign(r.t.tid, campaignId));
    expect(campaign?.['total']).toBe(1_000);
  }, 120_000);

  it('a dry run counts exactly and never writes a recipient', async () => {
    await seedContact(r.h, r.t.owner, '+919876543210');
    await seedContact(r.h, r.t.owner, '+919876543211');
    await seedContact(r.h, r.t.owner, '+919876543212', { status: 'opted_out' });
    const campaignId = await draft(r);
    const report = await dryRun(r.h.deps, r.t.owner, campaignId);
    expect(report.total).toBe(2);
    expect(report.ready).toBe(2);
    expect(report.firstSendAt).toBe(new Date('2026-12-24T03:30:00.000Z').toISOString());
    const recipients = await r.h.db.tenant(r.t.owner).query(`T#${r.t.tid}#CMP#${campaignId}`, { skPrefix: 'R#' });
    expect(recipients.items).toHaveLength(0);
    expect(r.h.fake.sent()).toHaveLength(0);
  });

  it('start adds the campaign to the worker index, and a second start is refused', async () => {
    await seedContact(r.h, r.t.owner, '+919876543210');
    const campaignId = await draft(r);
    await enqueueAudience(r.h.deps, r.t.owner, campaignId);
    await startCampaign(r.h.deps, r.t.owner, campaignId);
    const active = await r.h.db.platform().get(tenantKeys.activeCampaign(r.accountId, campaignId));
    expect(active?.['tid']).toBe(r.t.tid);
    await expect(startCampaign(r.h.deps, r.t.owner, campaignId)).rejects.toBeInstanceOf(InvalidInputError);
  });

  it('cancel removes the campaign from the worker index', async () => {
    await seedContact(r.h, r.t.owner, '+919876543210');
    const campaignId = await draft(r);
    await enqueueAudience(r.h.deps, r.t.owner, campaignId);
    await startCampaign(r.h.deps, r.t.owner, campaignId);
    await cancelCampaign(r.h.deps, r.t.owner, campaignId);
    expect(await r.h.db.platform().get(tenantKeys.activeCampaign(r.accountId, campaignId))).toBeUndefined();
    const campaign = await r.h.db.tenant(r.t.owner).get(tenantKeys.campaign(r.t.tid, campaignId));
    expect(campaign?.['status']).toBe('cancelled');
  });
});

describe('claim race', () => {
  let r: Ready;
  beforeEach(async () => {
    r = await ready();
  });
  afterEach(async () => {
    await r.h.close();
  });

  it('two workers claiming in parallel never claim the same recipient', async () => {
    for (let index = 0; index < 200; index += 1) {
      await seedContact(r.h, r.t.owner, `+9198${String(20_000_000 + index).padStart(8, '0')}`);
    }
    const campaignId = await draft(r);
    await enqueueAudience(r.h.deps, r.t.owner, campaignId);
    const drain = async () => {
      const seqs: number[] = [];
      for (;;) {
        const batch = await claimBatch(r.h.deps, r.t.owner, campaignId, 25, 120);
        seqs.push(...batch.claimed.map((c) => c.seq));
        if (batch.exhausted) return seqs;
      }
    };
    const [a, b] = await Promise.all([drain(), drain()]);
    const all = [...a, ...b];
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBe(200);
  }, 120_000);
});
