// Send path (Task 4, block A). Port of the intent of test_outbound_send.py (23) and
// test_outbound_integration.py (1), plus the crash and capacity tests the plan asks for.
import { normalizeLanguage, toWaId } from '@wbsaas/core';
import { getContact, tenantKeys } from '@wbsaas/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  campaignReport,
  checkEligibility,
  claimBatch,
  closeCircuit,
  contactKeyFor,
  createAccountMeta,
  createCampaign,
  type EligibilityInput,
  enqueueAudience,
  ForbiddenError,
  listNotificationsFor,
  promoteDueDeferred,
  recoverStaleLeases,
  type SendOutcome,
  sendRecipient,
  sendTest,
  setSendingEnabled,
  setTenantStatus,
  setTestRecipients,
} from '../src/index.ts';
import {
  connectFake,
  createHarness,
  type Harness,
  makeTenant,
  putTemplate,
  seedContact,
  type TenantFixture,
  userCtx,
} from './helpers.ts';

const PHONE = '+919876543210';
const TO = '919876543210';

interface Ready {
  readonly h: Harness;
  readonly t: TenantFixture;
  readonly accountId: string;
  readonly resolve: ReturnType<typeof createAccountMeta>;
}

async function ready(): Promise<Ready> {
  const h = await createHarness();
  const t = await makeTenant(h);
  const account = await connectFake(h, t.owner);
  await setSendingEnabled(h.deps, t.owner, true);
  await putTemplate(h, t.tid, account.accountId, 'order_ready');
  const resolve = createAccountMeta(h.deps, h.graph);
  return { h, t, accountId: account.accountId, resolve };
}

/**
 * One campaign with one recipient for `phone`. Pass `reuse` to keep the contact as it is (a second
 * campaign for the same person); otherwise the contact is seeded fresh.
 */
async function queueFor(
  r: Ready,
  phone: string,
  options: { reuse?: boolean; contact?: Parameters<typeof seedContact>[3] } = {},
): Promise<{ campaignId: string; contactKey: string }> {
  const contactKey = options.reuse
    ? await seedKeyOf(r, phone)
    : await seedContact(r.h, r.t.owner, phone, options.contact);
  const { campaignId } = await createCampaign(r.h.deps, r.t.owner, {
    name: 'Orders',
    accountId: r.accountId,
    templateName: 'order_ready',
    language: 'en_US',
    segment: { all: [{ field: 'optIn', op: 'has', value: 'utility' }] },
  });
  await enqueueAudience(r.h.deps, r.t.owner, campaignId);
  return { campaignId, contactKey };
}

function seedKeyOf(r: Ready, phone: string): Promise<string> {
  return contactKeyFor(r.h.deps, r.t.owner, phone);
}

async function sendOne(
  r: Ready,
  campaignId: string,
  resolve = r.resolve,
  category: 'marketing' | 'utility' = 'utility',
  templateName = 'order_ready',
): Promise<SendOutcome> {
  return sendRecipient(r.h.deps, r.t.owner, resolve, {
    campaignId,
    seq: 1,
    accountId: r.accountId,
    templateName,
    language: 'en_US',
    category,
  });
}

async function recipientOf(r: Ready, campaignId: string): Promise<Record<string, unknown>> {
  const item = await r.h.db.tenant(r.t.owner).get(tenantKeys.recipient(r.t.tid, campaignId, 1));
  if (!item) throw new Error('recipient missing');
  return item;
}

async function templateStatus(r: Ready, name: string): Promise<unknown> {
  const row = await r.h.db
    .tenant(r.t.owner)
    .get(tenantKeys.template(r.t.tid, r.accountId, name, 'en_US'));
  return row?.['status'];
}

const WRITE_OPS = ['put', 'update', 'delete', 'transact', 'batchWrite'];
function writeUnits(r: Ready): number {
  const tally = r.h.db.capacity.byOperation();
  return WRITE_OPS.reduce((sum, op) => sum + (tally[op] ?? 0), 0);
}

describe('send: intent, accept and the Graph call', () => {
  let r: Ready;
  beforeEach(async () => {
    r = await ready();
  });
  afterEach(async () => {
    await r.h.close();
  });

  it('writes the intent before the Graph call, then stores the wamid', async () => {
    const { campaignId } = await queueFor(r, PHONE);
    const observed: unknown[] = [];
    const spyFetch: typeof fetch = async (input, init) => {
      observed.push((await recipientOf(r, campaignId))['state']);
      return fetch(input, init);
    };
    const resolve = createAccountMeta(r.h.deps, { ...r.h.graph, fetch: spyFetch });
    expect(await sendOne(r, campaignId, resolve)).toMatchObject({ kind: 'accepted' });
    expect(observed).toEqual(['sending']);
    const item = await recipientOf(r, campaignId);
    expect(item['state']).toBe('accepted');
    expect(String(item['wamid'])).toMatch(/^wamid\./);
    expect(r.h.fake.sent()).toHaveLength(1);
  });

  it('a crash after the intent leaves the recipient unknown, and it is never resent', async () => {
    const { campaignId } = await queueFor(r, PHONE);
    const claim = await claimBatch(r.h.deps, r.t.owner, campaignId, 10, 120);
    expect(claim.claimed.map((c) => c.seq)).toEqual([1]);
    // The process dies here: the claim is stored, the Graph call never happens.
    r.h.clock.advanceMs(121_000);
    expect(await recoverStaleLeases(r.h.deps, r.t.owner, campaignId)).toBe(1);
    expect((await recipientOf(r, campaignId))['state']).toBe('unknown');
    expect(await sendOne(r, campaignId)).toEqual({ kind: 'not_claimed' });
    expect(r.h.fake.sent()).toHaveLength(0);
  });

  it('a network failure after the call starts leaves the recipient unknown, not resent', async () => {
    const { campaignId } = await queueFor(r, PHONE);
    const broken: typeof fetch = async () => {
      throw new TypeError('fetch failed');
    };
    const resolve = createAccountMeta(r.h.deps, { ...r.h.graph, fetch: broken });
    expect(await sendOne(r, campaignId, resolve)).toEqual({
      kind: 'unknown',
      reason: 'no_response',
    });
    expect((await recipientOf(r, campaignId))['state']).toBe('unknown');
    expect(await sendOne(r, campaignId)).toEqual({ kind: 'not_claimed' });
  });

  it('a held_for_quality_assessment send stays accepted and is never resent', async () => {
    const { campaignId } = await queueFor(r, PHONE);
    r.h.fake.queueResponse('messages', {
      status: 200,
      json: {
        messaging_product: 'whatsapp',
        contacts: [{ input: TO, wa_id: TO }],
        messages: [{ id: 'wamid.HELD1', message_status: 'held_for_quality_assessment' }],
      },
    });
    expect(await sendOne(r, campaignId)).toEqual({
      kind: 'accepted',
      wamid: 'wamid.HELD1',
      held: true,
    });
    expect((await recipientOf(r, campaignId))['status']).toBe('accepted');
    expect(await sendOne(r, campaignId)).toEqual({ kind: 'not_claimed' });
    expect(r.h.fake.calls('messages')).toHaveLength(1);
  });

  it('marketing without consent for marketing is refused and never reaches Meta', async () => {
    const { campaignId } = await queueFor(r, PHONE, { contact: { categories: ['utility'] } });
    await putTemplate(r.h, r.t.tid, r.accountId, 'promo_sale', { category: 'MARKETING' });
    expect(await sendOne(r, campaignId, r.resolve, 'marketing', 'promo_sale')).toEqual({
      kind: 'skipped',
      reason: 'not_opted_in_category',
    });
    expect(r.h.fake.sent()).toHaveLength(0);
  });

  it('a second send to the same contact waits for the 6 second pacing', async () => {
    const first = await queueFor(r, PHONE);
    expect(await sendOne(r, first.campaignId)).toMatchObject({ kind: 'accepted' });
    const second = await queueFor(r, PHONE, { reuse: true });
    expect(await sendOne(r, second.campaignId)).toMatchObject({
      kind: 'deferred',
      reason: 'pacing',
    });
    r.h.clock.advanceMs(7_000);
    expect(await promoteDueDeferred(r.h.deps, r.t.owner, second.campaignId)).toBe(1);
    expect(await sendOne(r, second.campaignId)).toMatchObject({ kind: 'accepted' });
  });

  it('the platform kill switch off stops the send before anything is written', async () => {
    const { campaignId } = await queueFor(r, PHONE);
    r.h.platform.outbound = false;
    expect(await sendOne(r, campaignId)).toMatchObject({
      kind: 'deferred',
      reason: 'platform_off',
    });
    expect((await recipientOf(r, campaignId))['state']).toBe('deferred');
    expect(r.h.fake.sent()).toHaveLength(0);
  });

  it('a suspended tenant does not send', async () => {
    const { campaignId } = await queueFor(r, PHONE);
    await setTenantStatus(r.h.deps, r.t.owner, 'suspended');
    expect(await sendOne(r, campaignId)).toEqual({ kind: 'skipped', reason: 'tenant_inactive' });
    expect(r.h.fake.sent()).toHaveLength(0);
  });

  it('a contact opted out after enqueue is skipped as suppressed', async () => {
    const { campaignId, contactKey } = await queueFor(r, PHONE);
    await r.h.db.tenant(r.t.owner).update(tenantKeys.contact(r.t.tid, contactKey), {
      set: {
        optIn: {
          status: 'opted_out',
          source: 'keyword',
          at: '2026-12-24T03:30:00.000Z',
          categories: [],
        },
      },
    });
    expect(await sendOne(r, campaignId)).toEqual({ kind: 'skipped', reason: 'suppressed' });
    expect(r.h.fake.sent()).toHaveLength(0);
  });

  it('checkEligibility refuses US marketing and defers a paused template', () => {
    const contact = {
      phoneE164: '+12025550123',
      optIn: {
        status: 'opted_in',
        source: 'csv',
        at: '2026-06-10T08:00:00.000Z',
        categories: ['marketing'],
      },
      optOut: null,
      tags: [],
      createdAt: '2026-06-10T08:00:00.000Z',
    };
    const input: EligibilityInput = {
      tenant: {
        status: 'active',
        sendingEnabled: true,
        timezone: 'Asia/Kolkata',
      } as EligibilityInput['tenant'],
      account: { status: 'connected', circuitOpen: false } as EligibilityInput['account'],
      contact: contact as unknown as EligibilityInput['contact'],
      template: {
        status: 'APPROVED',
        category: 'MARKETING',
        components: [{ type: 'BODY', text: 'Hi' }],
      } as unknown as EligibilityInput['template'],
      category: 'marketing',
      platformEnabled: true,
      now: new Date('2026-12-24T06:00:00.000Z'),
    };
    expect(checkEligibility(input)).toEqual({
      ok: false,
      reason: 'us_marketing_blocked',
      action: 'skip',
    });
    const paused = checkEligibility({
      ...input,
      contact: { ...contact, phoneE164: PHONE } as unknown as EligibilityInput['contact'],
      template: { status: 'PAUSED', components: [] } as unknown as EligibilityInput['template'],
      category: 'utility',
    });
    expect(paused).toMatchObject({ ok: false, action: 'defer', reason: 'template_paused' });
  });
});

describe('send: classifier actions', () => {
  let r: Ready;
  beforeEach(async () => {
    r = await ready();
  });
  afterEach(async () => {
    await r.h.close();
  });

  it('131050 suppresses the contact for marketing and fails the recipient', async () => {
    const { campaignId, contactKey } = await queueFor(r, PHONE);
    r.h.fake.injectError({ code: 131050, phone: TO, times: 1 });
    expect(await sendOne(r, campaignId)).toEqual({
      kind: 'failed',
      reason: 'opt_out',
      code: 131050,
    });
    const contact = await getContact(r.h.db.tenant(r.t.owner), contactKey);
    expect(contact?.optOut?.scope).toBe('marketing');
  });

  it('131049 defers the recipient 24 hours and blocks marketing to the contact', async () => {
    const { campaignId, contactKey } = await queueFor(r, PHONE);
    r.h.fake.injectError({ code: 131049, phone: TO, times: 1 });
    expect(await sendOne(r, campaignId)).toMatchObject({
      kind: 'deferred',
      reason: 'marketing_limit',
    });
    expect((await recipientOf(r, campaignId))['state']).toBe('deferred');
    const contact = await getContact(r.h.db.tenant(r.t.owner), contactKey);
    expect(contact?.marketingBlockedUntil).toBeDefined();
  });

  it('131048 opens the account circuit, tells the owner, and only the owner can close it', async () => {
    const { campaignId } = await queueFor(r, PHONE);
    r.h.fake.injectError({ code: 131048, times: 1 });
    expect(await sendOne(r, campaignId)).toMatchObject({
      kind: 'deferred',
      reason: 'circuit_open',
    });
    const notes = await listNotificationsFor(r.h.deps, r.t.owner);
    expect(notes.some((n) => n['kind'] === 'circuit_open')).toBe(true);
    expect(r.h.operatorAlerts.some((a) => a.code === '131048')).toBe(true);
    // Held by the circuit: nothing reaches Meta.
    expect(await promoteDueDeferred(r.h.deps, r.t.owner, campaignId)).toBe(1);
    expect(await sendOne(r, campaignId)).toMatchObject({
      kind: 'deferred',
      reason: 'circuit_open',
    });
    expect(r.h.fake.sent()).toHaveLength(0);
    const member = userCtx(r.t.tid, 'member-sub-0001');
    await expect(closeCircuit(r.h.deps, member, r.accountId)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(await closeCircuit(r.h.deps, r.t.owner, r.accountId)).toBe('closed');
    expect(await closeCircuit(r.h.deps, r.t.owner, r.accountId)).toBe('not_open');
    const audit = await r.h.db
      .tenant(r.t.owner)
      .query(`T#${r.t.tid}`, { skPrefix: 'AUD#', forward: false });
    expect(audit.items.some((row) => row['action'] === 'account.circuit_close')).toBe(true);
  });

  it('two undeliverable errors (131026) suppress the contact for every scope', async () => {
    const first = await queueFor(r, PHONE);
    r.h.fake.injectError({ code: 131026, times: 1 });
    expect(await sendOne(r, first.campaignId)).toMatchObject({
      kind: 'failed',
      reason: 'undeliverable',
    });
    r.h.clock.advanceMs(7_000);
    const second = await queueFor(r, PHONE, { reuse: true });
    r.h.fake.injectError({ code: 131026, times: 1 });
    expect(await sendOne(r, second.campaignId)).toMatchObject({
      kind: 'failed',
      reason: 'undeliverable',
    });
    const contact = await getContact(r.h.db.tenant(r.t.owner), first.contactKey);
    expect(contact?.optOut?.scope).toBe('all');
  });

  it('132015 pauses the template locally and defers the recipient', async () => {
    const { campaignId } = await queueFor(r, PHONE);
    r.h.fake.injectError({ code: 132015, times: 1 });
    expect(await sendOne(r, campaignId)).toMatchObject({
      kind: 'deferred',
      reason: 'template_paused',
    });
    expect(await templateStatus(r, 'order_ready')).toBe('PAUSED');
  });

  it('131063 disables the template and tells the tenant', async () => {
    const { campaignId } = await queueFor(r, PHONE);
    r.h.fake.injectError({ code: 131063, times: 1 });
    expect(await sendOne(r, campaignId)).toMatchObject({
      kind: 'failed',
      reason: 'template_disabled',
    });
    expect(await templateStatus(r, 'order_ready')).toBe('DISABLED');
  });

  it('a 5xx from Meta leaves the recipient unknown, because it may have been processed', async () => {
    const { campaignId } = await queueFor(r, PHONE);
    r.h.fake.queueResponse('messages', { status: 503, text: 'unavailable' });
    expect(await sendOne(r, campaignId)).toEqual({ kind: 'unknown', reason: 'server_error' });
  });
});

describe('send: capacity and the test-send allowlist', () => {
  let r: Ready;
  beforeEach(async () => {
    r = await ready();
  });
  afterEach(async () => {
    await r.h.close();
  });

  it('claim, accept and contact update use at most 3 write units for a counted contact', async () => {
    const first = await queueFor(r, PHONE);
    expect(await sendOne(r, first.campaignId)).toMatchObject({ kind: 'accepted' });
    r.h.clock.advanceMs(10_000);
    const second = await queueFor(r, PHONE, { reuse: true });
    const before = writeUnits(r);
    expect(await sendOne(r, second.campaignId)).toMatchObject({ kind: 'accepted' });
    expect(writeUnits(r) - before).toBeLessThanOrEqual(3);
  });

  it('sendTest refuses an unlisted number and refuses while outbound is off, then sends', async () => {
    const input = {
      accountId: r.accountId,
      toE164: PHONE,
      templateName: 'order_ready',
      language: 'en_US',
    };
    expect(await sendTest(r.h.deps, r.t.owner, r.resolve, input)).toEqual({
      kind: 'refused',
      reason: 'number_not_allowlisted',
    });
    await setTestRecipients(r.h.deps, r.t.owner, [PHONE]);
    r.h.platform.outbound = false;
    expect(await sendTest(r.h.deps, r.t.owner, r.resolve, input)).toEqual({
      kind: 'refused',
      reason: 'outbound_disabled',
    });
    r.h.platform.outbound = true;
    const sent = await sendTest(r.h.deps, r.t.owner, r.resolve, input);
    expect(sent.kind).toBe('sent');
    if (sent.kind !== 'sent') throw new Error('expected a sent test');
    expect(sent.outcome).toMatchObject({ kind: 'accepted' });
    expect((await campaignReport(r.h.deps, r.t.owner, sent.campaignId)).total).toBe(1);
  });

  it('setTestRecipients rejects a non-E.164 number and writes an audit row', async () => {
    await expect(setTestRecipients(r.h.deps, r.t.owner, ['9876543210'])).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await setTestRecipients(r.h.deps, r.t.owner, [PHONE]);
    const audit = await r.h.db
      .tenant(r.t.owner)
      .query(`T#${r.t.tid}`, { skPrefix: 'AUD#', forward: false });
    expect(audit.items.some((row) => row['action'] === 'sending.test_recipients')).toBe(true);
  });

  it('phone and language helpers used by the send path', () => {
    expect(toWaId(PHONE)).toEqual({ ok: true, value: TO });
    expect(normalizeLanguage(' en-US ')).toBe('en_US');
  });
});
