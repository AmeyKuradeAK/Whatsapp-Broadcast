// Writes one tenant item to the in-memory engine, reads it back, and prints the consumed write
// units. Started by `pnpm --filter @wbsaas/testing demo:db`. The script lives in packages/testing
// (test support), while this code lives in packages/db/test because it needs the repositories.
import { createTestDdb } from '@wbsaas/testing';
import { createDb, MAIN_TABLE, runWithTenant, tenantContext, tenantKeys } from '../../src/index.ts';

const TID = 'K7M2Q9XW3ABC';
const ddb = createTestDdb({
  table: { name: MAIN_TABLE.name, ttlAttribute: MAIN_TABLE.ttlAttribute },
});
const db = createDb(ddb.client);
const ctx = tenantContext({ tenantId: TID, actor: { kind: 'system', id: 'demo' } });

await runWithTenant(ctx, async () => {
  const repo = db.tenant();
  await repo.put({
    pk: `T#${TID}`,
    sk: 'META',
    v: 1,
    t: 'tenant',
    name: 'Demo tenant',
    status: 'active',
    country: 'IN',
    defaultCountryCode: '+91',
    timezone: 'Asia/Kolkata',
    pepper: { ciphertext: 'c2VhbGVk', nonce: 'bm9uY2U=', keyVersion: 'v1' },
    sendingEnabled: false,
    createdAt: new Date().toISOString(),
  });
  const back = (await repo.get(tenantKeys.meta(TID))) as
    | { name?: string; status?: string }
    | undefined;
  console.log(`read back tenant "${back?.name}" with status ${back?.status}`);
});

const { put = 0 } = db.capacity.byOperation();
console.log(`consumed write units for that write: ${put} WU`);
