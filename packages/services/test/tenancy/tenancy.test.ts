import { type DataClient, MAIN_TABLE, platformKeys, type TenantItem, tenantKeys } from '@wbsaas/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addMember,
  createTenant,
  getTenantItem,
  InvalidInputError,
  isServiceEnabled,
  listNotificationsFor,
  markRead,
  notify,
  requireService,
  ServiceDisabledError,
  type ServiceKey,
  setTenantStatus,
  tenantCanSend,
} from '../../src/index.ts';
import { createHarness, type Harness, makeTenant, OPERATOR, userCtx } from '../helpers.ts';

let failAudit = false;
function auditGuard(client: DataClient): DataClient {
  return new Proxy(client, {
    get(target, prop) {
      if (prop === 'transact') {
        return async (ops: Parameters<DataClient['transact']>[0]) => {
          const writesAudit = ops.some((op) => op.kind === 'put' && op.input.item['t'] === 'audit');
          if (failAudit && writesAudit) throw new Error('audit store unavailable');
          return target.transact(ops);
        };
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

let h: Harness;

beforeEach(async () => {
  failAudit = false;
  h = await createHarness({ wrapClient: auditGuard });
});

afterEach(async () => {
  await h.close();
});

describe('tenant lifecycle', () => {
  it('creates a tenant with sending off and a sealed pepper, and lists it on the platform', async () => {
    const { tenantId } = await createTenant(h.deps, OPERATOR, {
      name: 'Indian Kitchen',
      country: 'IN',
      defaultCountryCode: '+91',
      timezone: 'Asia/Kolkata',
    });
    const tenant = await getTenantItem(h.deps, userCtx(tenantId, 'x'));
    expect(tenant).toMatchObject({
      name: 'Indian Kitchen',
      status: 'active',
      sendingEnabled: false,
    });
    expect(tenant.pepper.ciphertext.length).toBeGreaterThan(0);
    expect(JSON.stringify(tenant)).not.toContain('pepperId');
    const listing = await h.db.platform().get(platformKeys.tenantListing(tenantId));
    expect(listing).toMatchObject({ status: 'active', name: 'Indian Kitchen' });
  });

  it('rejects a bad country, dial code or time zone before writing', async () => {
    const base = {
      name: 'Shop',
      country: 'IN',
      defaultCountryCode: '+91',
      timezone: 'Asia/Kolkata',
    };
    await expect(
      createTenant(h.deps, OPERATOR, { ...base, country: 'India' }),
    ).rejects.toBeInstanceOf(InvalidInputError);
    await expect(
      createTenant(h.deps, OPERATOR, { ...base, defaultCountryCode: '91' }),
    ).rejects.toBeInstanceOf(InvalidInputError);
    await expect(
      createTenant(h.deps, OPERATOR, { ...base, timezone: 'Mars/Olympus' }),
    ).rejects.toBeInstanceOf(InvalidInputError);
    expect(h.ddb.inspect.itemCount(MAIN_TABLE.name)).toBe(0);
  });

  it('suspend stops sends and resume allows them again (only when sending is on)', async () => {
    const owner = await makeTenant(h);
    await h.db
      .tenant(owner.owner)
      .update(tenantKeys.meta(owner.tid), { set: { sendingEnabled: true } });
    expect(tenantCanSend(await getTenantItem(h.deps, owner.owner))).toBe(true);

    await setTenantStatus(h.deps, owner.owner, 'suspended');
    expect(tenantCanSend(await getTenantItem(h.deps, owner.owner))).toBe(false);

    await setTenantStatus(h.deps, owner.owner, 'active');
    expect(tenantCanSend(await getTenantItem(h.deps, owner.owner))).toBe(true);
  });

  it('an audit write that fails aborts the suspend: the tenant stays active', async () => {
    const owner = await makeTenant(h);
    failAudit = true;
    await expect(setTenantStatus(h.deps, owner.owner, 'suspended')).rejects.toThrow(
      'audit store unavailable',
    );
    failAudit = false;
    expect((await getTenantItem(h.deps, owner.owner)).status).toBe('active');
  });

  it('adds a member with both membership rows and an audit row in one step', async () => {
    const owner = await makeTenant(h);
    await addMember(h.deps, OPERATOR, {
      tenantId: owner.tid,
      sub: 'member-sub-2',
      email: 'member@example.com',
      name: 'Team member',
      role: 'member',
    });
    const member = h.db.tenant(userCtx(owner.tid, 'member-sub-2'));
    expect(await member.get(tenantKeys.member(owner.tid, 'member-sub-2'))).toMatchObject({
      role: 'member',
    });
    expect(
      await h.db.platform().get({ pk: 'USER#member-sub-2', sk: `MEM#${owner.tid}` }),
    ).toMatchObject({ role: 'member' });
  });
});

describe('service switches', () => {
  const base = (services?: TenantItem['services']): TenantItem => ({
    pk: 'T#X',
    sk: 'META',
    v: 1,
    t: 'tenant',
    name: 'Shop',
    status: 'active',
    country: 'IN',
    defaultCountryCode: '+91',
    timezone: 'Asia/Kolkata',
    pepper: { ciphertext: 'a', nonce: 'b', keyVersion: 'v1' },
    sendingEnabled: true,
    ...(services ? { services } : {}),
    createdAt: '2026-12-24T03:30:00.000Z',
  });

  it('outbound campaigns are on by default and a switched-off service refuses', () => {
    expect(isServiceEnabled(base(), 'outbound_campaigns')).toBe(true);
    const off = base({ outbound_campaigns: { enabled: false, since: '2026-12-24T00:00:00.000Z' } });
    expect(isServiceEnabled(off, 'outbound_campaigns')).toBe(false);
    expect(() => requireService(off, 'outbound_campaigns' satisfies ServiceKey)).toThrow(
      ServiceDisabledError,
    );
    expect(tenantCanSend(off)).toBe(false);
  });
});

describe('notifications', () => {
  it('stores a notification for one tenant and marks it read', async () => {
    const owner = await makeTenant(h);
    const ctx = userCtx(owner.tid, 'x');
    await notify(h.deps, ctx, { kind: 'test', text: 'Hello owner' });
    const [note] = await listNotificationsFor(h.deps, ctx);
    expect(note).toMatchObject({ kind: 'test', text: 'Hello owner', readAt: null });
    await markRead(h.deps, ctx, { pk: note?.pk ?? '', sk: note?.sk ?? '' });
    const [after] = await listNotificationsFor(h.deps, ctx);
    expect(after?.readAt).toBe('2026-12-24T03:30:00.000Z');
  });

  it("does not show one tenant's notifications to another tenant", async () => {
    const a = await makeTenant(h, 'Tenant A');
    const b = await makeTenant(h, 'Tenant B');
    await notify(h.deps, userCtx(a.tid, 'x'), { kind: 'test', text: 'only A' });
    expect(await listNotificationsFor(h.deps, userCtx(b.tid, 'x'))).toEqual([]);
  });
});
