// Status webhooks (Task 4, block B). Port of the intent of test_status.py (13) plus the out-of-order,
// duplicate, tenant-mismatch and 30,000-event storm tests the plan asks for.
import { getContact, tenantKeys } from '@wbsaas/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyStatusBatch,
  collapseStatusEvents,
  createCampaign,
  enqueueAudience,
  type StatusEvent,
  setSendingEnabled,
} from '../src/index.ts';
import { connectFake, createHarness, type Harness, makeTenant, putTemplate, seedContact, type TenantFixture } from './helpers.ts';

interface Ready {
  readonly h: Harness;
  readonly t: TenantFixture;
  readonly accountId: string;
  readonly campaignId: string;
}

/** A campaign whose single recipient is already accepted with the wamid `wamid`. */
async function acceptedRecipient(r: Harness, t: TenantFixture, accountId: string, phone: string, wamid: string): Promise<string> {
  await seedContact(r, t.owner, phone);
  const { campaignId } = await createCampaign(r.deps, t.owner, {
    name: 'Status',
    accountId,
    templateName: 'order_ready',
    language: 'en_US',
    segment: { all: [{ field: 'optIn', op: 'has', value: 'utility' }] },
  });
  await enqueueAudience(r.deps, t.owner, campaignId);
  await r.db.tenant(t.owner).update(tenantKeys.recipient(t.tid, campaignId, 1), {
    set: { state: 'accepted', status: 'accepted', rank: 0, wamid },
  });
  return campaignId;
}

async function setup(): Promise<Ready> {
  const h = await createHarness();
  const t = await makeTenant(h);
  const account = await connectFake(h, t.owner);
  await setSendingEnabled(h.deps, t.owner, true);
  await putTemplate(h, t.tid, account.accountId, 'order_ready');
  const campaignId = await acceptedRecipient(h, t, account.accountId, '+919876543210', 'wamid.A1');
  return { h, t, accountId: account.accountId, campaignId };
}

function event(status: StatusEvent['status'], wamid: string, tid: string, cid: string, extra: Partial<StatusEvent> = {}): StatusEvent {
  return { wamid, status, callbackData: `${tid}.${cid}.1`, ...extra };
}

async function state(r: Ready): Promise<Record<string, unknown>> {
  const item = await r.h.db.tenant(r.t.owner).get(tenantKeys.recipient(r.t.tid, r.campaignId, 1));
  return item ?? {};
}

describe('status webhooks', () => {
  let r: Ready;
  beforeEach(async () => {
    r = await setup();
  });
  afterEach(async () => {
    await r.h.close();
  });

  it('moves sent, delivered and read in order, and counts each batch once', async () => {
    const send = (status: StatusEvent['status']) =>
      applyStatusBatch(r.h.deps, r.t.owner, [event(status, 'wamid.A1', r.t.tid, r.campaignId)]);
    expect(await send('sent')).toMatchObject({ applied: 1 });
    expect(await send('delivered')).toMatchObject({ applied: 1 });
    expect(await send('read')).toMatchObject({ applied: 1 });
    expect((await state(r))['status']).toBe('read');
    const campaign = await r.h.db.tenant(r.t.owner).get(tenantKeys.campaign(r.t.tid, r.campaignId));
    expect(campaign?.['read']).toBe(1);
    expect(campaign?.['sent']).toBe(1);
  });

  it('ignores a duplicate and a late lower status (rank rule)', async () => {
    await applyStatusBatch(r.h.deps, r.t.owner, [event('delivered', 'wamid.A1', r.t.tid, r.campaignId)]);
    expect(await applyStatusBatch(r.h.deps, r.t.owner, [event('delivered', 'wamid.A1', r.t.tid, r.campaignId)])).toMatchObject({
      applied: 0,
      ignored: 1,
    });
    expect(await applyStatusBatch(r.h.deps, r.t.owner, [event('sent', 'wamid.A1', r.t.tid, r.campaignId)])).toMatchObject({
      applied: 0,
      ignored: 1,
    });
    expect((await state(r))['status']).toBe('delivered');
  });

  it('a failed status never overwrites a delivered one', async () => {
    await applyStatusBatch(r.h.deps, r.t.owner, [event('delivered', 'wamid.A1', r.t.tid, r.campaignId)]);
    const late = await applyStatusBatch(r.h.deps, r.t.owner, [
      event('failed', 'wamid.A1', r.t.tid, r.campaignId, { errorCode: 131026 }),
    ]);
    expect(late).toMatchObject({ applied: 0, ignored: 1 });
    expect((await state(r))['status']).toBe('delivered');
  });

  it('collapses one batch to the highest status per wamid', () => {
    const collapsed = collapseStatusEvents([
      event('read', 'w', 'T', 'C'),
      event('sent', 'w', 'T', 'C'),
      event('delivered', 'w', 'T', 'C'),
      event('failed', 'x', 'T', 'C'),
      event('sent', 'x', 'T', 'C'),
    ]);
    expect(collapsed.map((e) => `${e.wamid}:${e.status}`).sort()).toEqual(['w:read', 'x:failed']);
  });

  it('rejects a callback that names another tenant, and writes nothing for it', async () => {
    const result = await applyStatusBatch(r.h.deps, r.t.owner, [
      event('delivered', 'wamid.A1', 'ZZZZZZZZZZZZ', r.campaignId),
    ]);
    expect(result).toMatchObject({ applied: 0, rejected: 1 });
    expect((await state(r))['status']).toBe('accepted');
  });

  it('a 131049 failed status blocks marketing to the contact and fails the recipient', async () => {
    const result = await applyStatusBatch(r.h.deps, r.t.owner, [
      event('failed', 'wamid.A1', r.t.tid, r.campaignId, { errorCode: 131049 }),
    ]);
    expect(result).toMatchObject({ applied: 1 });
    expect((await state(r))['state']).toBe('failed');
    const recipient = await state(r);
    const contact = await getContact(r.h.db.tenant(r.t.owner), String(recipient['contactKey']));
    expect(contact?.marketingBlockedUntil).toBeDefined();
  });

  it('stores pricing from a delivered status', async () => {
    await applyStatusBatch(r.h.deps, r.t.owner, [
      event('delivered', 'wamid.A1', r.t.tid, r.campaignId, { pricing: { category: 'utility', billable: true } }),
    ]);
    expect((await state(r))['pricing']).toEqual({ category: 'utility', billable: true });
  });

  it('a storm of 30,000 events for 10,000 messages writes one row per message', async () => {
    const puts = Array.from({ length: 10_000 }, (_, index) => {
      const seq = index + 2;
      return {
        ...tenantKeys.recipient(r.t.tid, r.campaignId, seq),
        v: 1,
        t: 'recipient',
        contactKey: 'c_AAAAAAAAAAAAAAAAAAAAAA',
        state: 'accepted',
        attempts: 1,
        status: 'accepted',
        rank: 0,
        wamid: `wamid.S${index}`,
        errors: [],
      };
    });
    await r.h.db.tenant(r.t.owner).batchWrite({ puts });
    const events: StatusEvent[] = [];
    for (let index = 0; index < 10_000; index += 1) {
      const callbackData = `${r.t.tid}.${r.campaignId}.${index + 2}`;
      for (const status of ['sent', 'delivered', 'read'] as const) {
        events.push({ wamid: `wamid.S${index}`, status, callbackData });
      }
    }
    expect(events).toHaveLength(30_000);
    const before = r.h.db.capacity.byOperation();
    const result = await applyStatusBatch(r.h.deps, r.t.owner, events);
    const after = r.h.db.capacity.byOperation();
    const writes = (after['update'] ?? 0) - (before['update'] ?? 0);
    expect(result.applied).toBe(10_000);
    // One conditional write per message after collapsing (3 events each), plus one counter ADD.
    expect(writes).toBeLessThanOrEqual(10_001);
    expect(writes).toBeGreaterThanOrEqual(10_000);
  }, 120_000);
});
