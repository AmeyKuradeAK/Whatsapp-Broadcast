// Port of the Python template cases (test_templates.py): validation before Meta, sync across pages,
// create, delete, status alerts, and the two-tenant cases.

import { type TemplateItem, tenantKeys } from '@wbsaas/db';
import {
  accountPaths,
  createMetaClient,
  createTemplate as createRemoteTemplate,
  MetaApiError,
} from '@wbsaas/meta';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  connectAccount,
  createAccountMeta,
  createTemplate,
  deleteTemplate,
  ForbiddenError,
  getTemplateForSend,
  listNotificationsFor,
  listTemplates,
  syncTemplates,
  TemplateInvalidError,
  TemplateNotApprovedError,
} from '../src/index.ts';
import { createHarness, type Harness, makeTenant, type TenantFixture, userCtx } from './helpers.ts';

let h: Harness;
let owner: TenantFixture;
let accountId: string;
let resolve: ReturnType<typeof createAccountMeta>;

const WABA_A = '102290129340398';
const PHONE_A = '106540352242922';
const WABA_B = '555544443333';
const PHONE_B = '999988887777';

const VALID_SPEC = {
  name: 'order_update',
  language: 'en-US',
  category: 'UTILITY',
  components: [
    {
      type: 'BODY',
      text: 'Hi {{1}}, your order {{2}} shipped.',
      example: { body_text: [['Asha', 'A-42']] },
    },
  ],
};

beforeEach(async () => {
  h = await createHarness();
  owner = await makeTenant(h, 'Tenant A');
  const connected = await connectAccount(
    h.deps,
    owner.owner,
    { wabaId: WABA_A, accessToken: 'EAAG-template-token' },
    h.graph,
  );
  accountId = connected.accountId;
  resolve = createAccountMeta(h.deps, h.graph);
});

afterEach(async () => {
  await h.close();
});

/** Creates a template directly at Meta, to seed the fake list. */
async function seedAtMeta(
  name: string,
  language = 'en_US',
  wabaId = WABA_A,
  phoneNumberId = PHONE_A,
) {
  const client = createMetaClient({
    baseUrl: h.fake.baseUrl,
    graphVersion: 'v27.0',
    tokenProvider: () => 'seed',
  });
  return createRemoteTemplate(
    client,
    { phoneNumberId, wabaId },
    { name, language, category: 'UTILITY' },
  );
}

describe('create (validation first, then Meta)', () => {
  it('a spec that fails validation never reaches Meta', async () => {
    const bad = { ...VALID_SPEC, name: 'Order Update' };
    await expect(
      createTemplate(h.deps, owner.owner, accountId, bad, resolve),
    ).rejects.toMatchObject({
      templateCode: 'NAME_INVALID',
    });
    await expect(
      createTemplate(h.deps, owner.owner, accountId, 'nope', resolve),
    ).rejects.toBeInstanceOf(TemplateInvalidError);
    expect(h.fake.calls('templates_post')).toHaveLength(0);
  });

  it('posts a valid spec, stores it as submitted and returns the Meta status', async () => {
    const view = await createTemplate(h.deps, owner.owner, accountId, VALID_SPEC, resolve);
    expect(view).toMatchObject({
      name: 'order_update',
      language: 'en_US',
      status: 'PENDING',
      parameterFormat: 'POSITIONAL',
    });
    expect(view.metaId).toMatch(/^tmpl-/);
    expect(h.fake.calls('templates_post')).toHaveLength(1);
    const stored = await listTemplates(h.deps, owner.owner, accountId);
    expect(stored.map((t) => t.name)).toEqual(['order_update']);
  });

  it('a Meta refusal surfaces as the Meta error, not a silent success', async () => {
    h.fake.queueResponse('templates_post', {
      status: 400,
      json: { error: { message: 'Invalid parameter', type: 'OAuthException', code: 100 } },
    });
    const attempt = createTemplate(h.deps, owner.owner, accountId, VALID_SPEC, resolve);
    await expect(attempt).rejects.toBeInstanceOf(MetaApiError);
    expect(await listTemplates(h.deps, owner.owner, accountId)).toEqual([]);
  });
});

describe('sync (scoped to one account)', () => {
  it('follows three pages and upserts every template', async () => {
    for (let i = 0; i < 60; i += 1) await seedAtMeta(`tpl_${String(i).padStart(2, '0')}`);
    const result = await syncTemplates(h.deps, owner.owner, accountId, resolve);
    expect(result).toEqual({ synced: 60, markedDeleted: 0, skipped: 0 });
    expect(h.fake.calls('templates_get').length).toBeGreaterThanOrEqual(3);
    expect(await listTemplates(h.deps, owner.owner, accountId)).toHaveLength(60);
  });

  it("marks only this account's missing rows DELETED; another tenant's rows are untouched", async () => {
    await seedAtMeta('order_update');
    const ownTemplates = h.db.tenant(owner.owner);
    // A stale row of this account that Meta no longer lists.
    await ownTemplates.put({
      ...tenantKeys.template(owner.tid, accountId, 'retired_offer', 'en_US'),
      v: 1,
      t: 'template',
      accId: accountId,
      name: 'retired_offer',
      language: 'en_US',
      status: 'APPROVED',
      category: 'UTILITY',
      parameterFormat: 'POSITIONAL',
      components: [],
      metaId: null,
      lastSyncAt: '2026-12-24T03:30:00.000Z',
    } satisfies TemplateItem);

    // Tenant B has its own APPROVED row with the same name, which Meta does not list for it.
    const b = await makeTenant(h, 'Tenant B');
    await h.db.tenant(userCtx(b.tid, 'x')).put({
      ...tenantKeys.template(b.tid, 'accB', 'order_update', 'en_US'),
      v: 1,
      t: 'template',
      accId: 'accB',
      name: 'order_update',
      language: 'en_US',
      status: 'APPROVED',
      category: 'UTILITY',
      parameterFormat: 'POSITIONAL',
      components: [],
      metaId: null,
      lastSyncAt: '2026-12-24T03:30:00.000Z',
    } satisfies TemplateItem);

    const result = await syncTemplates(h.deps, owner.owner, accountId, resolve);
    expect(result.markedDeleted).toBe(1);
    const mine = await listTemplates(h.deps, owner.owner, accountId);
    expect(mine.find((t) => t.name === 'retired_offer')?.status).toBe('DELETED');
    expect(mine.find((t) => t.name === 'order_update')?.status).toBe('PENDING');
    const bRow = await h.db
      .tenant(userCtx(b.tid, 'x'))
      .get(tenantKeys.template(b.tid, 'accB', 'order_update', 'en_US'));
    expect(bRow?.['status']).toBe('APPROVED');
  });

  it('a status change into PAUSED, DISABLED or REJECTED notifies the owner once', async () => {
    h.fake.queueResponse('templates_get', {
      status: 200,
      json: {
        data: [
          {
            id: 't-1',
            name: 'order_update',
            language: 'en_US',
            category: 'UTILITY',
            status: 'PAUSED',
            components: [],
          },
        ],
      },
    });
    await syncTemplates(h.deps, owner.owner, accountId, resolve);
    h.fake.queueResponse('templates_get', {
      status: 200,
      json: {
        data: [
          {
            id: 't-1',
            name: 'order_update',
            language: 'en_US',
            category: 'UTILITY',
            status: 'PAUSED',
            components: [],
          },
        ],
      },
    });
    await syncTemplates(h.deps, owner.owner, accountId, resolve);
    const notes = (await listNotificationsFor(h.deps, owner.owner)).filter(
      (n) => n.kind === 'template_status',
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]?.text).toContain('PAUSED');
  });

  it('a user with no membership in the tenant cannot sync', async () => {
    await expect(
      syncTemplates(h.deps, userCtx(owner.tid, 'stranger'), accountId, resolve),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('delete and send lookup', () => {
  it('delete removes the template at Meta and marks the local copy DELETED', async () => {
    await createTemplate(h.deps, owner.owner, accountId, VALID_SPEC, resolve);
    expect(await deleteTemplate(h.deps, owner.owner, accountId, 'order_update', resolve)).toBe(
      true,
    );
    const [row] = await listTemplates(h.deps, owner.owner, accountId);
    expect(row?.status).toBe('DELETED');
  });

  it('only an APPROVED template can be sent', async () => {
    await createTemplate(h.deps, owner.owner, accountId, VALID_SPEC, resolve);
    await expect(
      getTemplateForSend(h.deps, owner.owner, accountId, 'order_update', 'en_US'),
    ).rejects.toBeInstanceOf(TemplateNotApprovedError);
    h.fake.queueResponse('templates_get', {
      status: 200,
      json: {
        data: [
          {
            id: 't-9',
            name: 'order_update',
            language: 'en_US',
            category: 'UTILITY',
            status: 'APPROVED',
            components: [],
          },
        ],
      },
    });
    await syncTemplates(h.deps, owner.owner, accountId, resolve);
    await expect(
      getTemplateForSend(h.deps, owner.owner, accountId, 'order_update', 'en-US'),
    ).resolves.toMatchObject({
      status: 'APPROVED',
    });
  });

  it('paths for the WABA point at the message templates edge', () => {
    expect(accountPaths({ phoneNumberId: PHONE_A, wabaId: WABA_B }).templates()).toBe(
      `/${WABA_B}/message_templates`,
    );
  });
});

describe('two tenants with the same template name', () => {
  it('each tenant sees only its own rows', async () => {
    await createTemplate(h.deps, owner.owner, accountId, VALID_SPEC, resolve);
    const b = await makeTenant(h, 'Tenant B');
    h.fake.queueResponse('phone_numbers', {
      status: 200,
      json: {
        data: [
          {
            id: PHONE_B,
            display_phone_number: '+91 90000 00001',
            verified_name: 'B',
            quality_rating: 'GREEN',
            whatsapp_business_manager_messaging_limit: 'TIER_250',
          },
        ],
      },
    });
    const accountB = await connectAccount(
      h.deps,
      b.owner,
      { wabaId: WABA_B, accessToken: 'EAAG-b-token' },
      h.graph,
    );
    await createTemplate(
      h.deps,
      b.owner,
      accountB.accountId,
      { ...VALID_SPEC, category: 'MARKETING' },
      resolve,
    );

    expect((await listTemplates(h.deps, owner.owner, accountId)).map((t) => t.category)).toEqual([
      'UTILITY',
    ]);
    expect(
      (await listTemplates(h.deps, b.owner, accountB.accountId)).map((t) => t.category),
    ).toEqual(['MARKETING']);
  });
});
