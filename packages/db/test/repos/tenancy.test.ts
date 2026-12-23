import { describe, expect, it } from 'vitest';
import {
  type CrossScopeWrites,
  claimRouteWrite,
  ENTITY_SCHEMAS,
  type EntityType,
  getMember,
  getMembership,
  getRoute,
  listTemplatesOfAccount,
  membershipWrites,
  PLATFORM_ENTITY_TYPES,
  releaseRouteWrite,
  routeKeys,
  TENANT_KEY_FAMILIES,
  TransactionConditionFailedError,
  templateWrite,
  tenantKeys,
} from '../../src/index.ts';
import { ctx, OTHER_TID, setup, TID, tenantMeta } from '../helpers.ts';

const PHONE_ID = '106540352242922';
const WABA_ID = '102290129340398';
const ADDED_AT = '2026-12-24T03:30:00.000Z';

function claimBoth(tid: string, accId: string): CrossScopeWrites {
  const keys = routeKeys(PHONE_ID, WABA_ID);
  return {
    platform: [claimRouteWrite(keys.phone, tid, accId), claimRouteWrite(keys.waba, tid, accId)],
  };
}

describe('cross-partition transactions', () => {
  it('a failed route claim leaves the tenant item unwritten', async () => {
    const fx = setup();
    await fx.db.transactAcross(claimBoth(OTHER_TID, 'acc_1'), ctx(OTHER_TID));

    const attempt = fx.db.transactAcross(
      { tenant: [{ put: tenantMeta() }], ...claimBoth(TID, 'acc_2') },
      ctx(),
    );
    await expect(attempt).rejects.toBeInstanceOf(TransactionConditionFailedError);

    expect(await fx.db.tenant(ctx()).get(tenantKeys.meta(TID))).toBeUndefined();
    const route = await getRoute(fx.db.platform(), routeKeys(PHONE_ID, WABA_ID).phone);
    expect(route?.tid).toBe(OTHER_TID);
  });

  it('two tenants racing for one number: exactly one claim commits', async () => {
    const fx = setup();
    const results = await Promise.allSettled([
      fx.db.transactAcross(claimBoth(TID, 'acc_a'), ctx(TID)),
      fx.db.transactAcross(claimBoth(OTHER_TID, 'acc_b'), ctx(OTHER_TID)),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ reason: expect.any(TransactionConditionFailedError) });

    const winner = results[0]?.status === 'fulfilled' ? TID : OTHER_TID;
    const route = await getRoute(fx.db.platform(), routeKeys(PHONE_ID, WABA_ID).waba);
    expect(route?.tid).toBe(winner);
  });

  it('the same tenant may reclaim its own route (reconnect)', async () => {
    const fx = setup();
    await fx.db.transactAcross(claimBoth(TID, 'acc_1'), ctx());
    await fx.db.transactAcross(claimBoth(TID, 'acc_1'), ctx());
    const route = await getRoute(fx.db.platform(), routeKeys(PHONE_ID, WABA_ID).phone);
    expect(route).toMatchObject({ tid: TID, accId: 'acc_1' });
  });

  it('a tenant cannot release another tenant route', async () => {
    const fx = setup();
    await fx.db.transactAcross(claimBoth(TID, 'acc_1'), ctx());
    const keys = routeKeys(PHONE_ID, WABA_ID);
    await expect(
      fx.db.transactAcross(
        { platform: [releaseRouteWrite(keys.phone, OTHER_TID)] },
        ctx(OTHER_TID),
      ),
    ).rejects.toBeInstanceOf(TransactionConditionFailedError);
    expect((await getRoute(fx.db.platform(), keys.phone))?.tid).toBe(TID);
  });
});

describe('membership rows', () => {
  it('writes the platform row and the tenant member row together', async () => {
    const fx = setup();
    const writes = membershipWrites({ sub: 'user-1', tid: TID, role: 'owner', addedAt: ADDED_AT });
    await fx.db.transactAcross({ tenant: [writes.tenant], platform: [writes.platform] }, ctx());

    expect(await getMembership(fx.db.platform(), 'user-1', TID)).toMatchObject({ role: 'owner' });
    expect(await getMember(fx.db.tenant(ctx()), 'user-1')).toMatchObject({ role: 'owner' });
  });
});

describe('template scope per account', () => {
  it('lists only the rows of the requested account, even in one tenant', async () => {
    const fx = setup();
    const tenant = fx.db.tenant(ctx());
    const base = {
      v: 1,
      t: 'template',
      parameterFormat: 'POSITIONAL',
      components: [],
      metaId: null,
      lastSyncAt: ADDED_AT,
      status: 'APPROVED',
      category: 'UTILITY',
    };
    const rowFor = (accId: string) => ({
      ...tenantKeys.template(TID, accId, 'order_update', 'en_US'),
      ...base,
      accId,
      name: 'order_update',
      language: 'en_US',
    });
    await tenant.put(rowFor('accA'));
    await tenant.put(rowFor('accB'));

    const listed = await listTemplatesOfAccount(tenant, 'accA');
    expect(listed.map((row) => row.accId)).toEqual(['accA']);
  });

  it('a template write is accepted only for the tenant that owns the key', async () => {
    const fx = setup();
    const item = {
      ...tenantKeys.template(OTHER_TID, 'accX', 'order_update', 'en_US'),
      v: 1 as const,
      t: 'template' as const,
      accId: 'accX',
      name: 'order_update',
      language: 'en_US',
      status: 'APPROVED',
      category: 'UTILITY',
      parameterFormat: 'POSITIONAL' as const,
      components: [],
      metaId: null,
      lastSyncAt: ADDED_AT,
    };
    await expect(fx.db.transactAcross({ tenant: [templateWrite(item)] }, ctx())).rejects.toThrow();
  });
});

describe('tenant deletion registry', () => {
  it('lists every tenant-scoped entity type', () => {
    const covered = new Set<string>(TENANT_KEY_FAMILIES.flatMap((family) => family.entities));
    const platform = new Set<string>(PLATFORM_ENTITY_TYPES);
    const tenantTypes = Object.keys(ENTITY_SCHEMAS).filter((type) => !platform.has(type));
    expect(tenantTypes.length).toBeGreaterThan(0);
    for (const type of tenantTypes) {
      expect(covered.has(type), `missing family for ${type}`).toBe(true);
    }
  });

  it('never lists a platform entity as tenant data', () => {
    const platform = new Set<string>(PLATFORM_ENTITY_TYPES);
    const listed = TENANT_KEY_FAMILIES.flatMap((family) => family.entities) as EntityType[];
    expect(listed.filter((type) => platform.has(type))).toEqual([]);
  });
});
