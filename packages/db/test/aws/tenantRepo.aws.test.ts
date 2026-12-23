// Real-DynamoDB checks against wbsaas-test (ap-south-1, 3 RCU / 3 WCU). Skipped unless
// WBSAAS_REAL_AWS_TESTS=1. The table does not exist yet: it is created in TASK-09 after the user's
// yes. Every item uses a random tenant id created by this run, and the run deletes what it wrote.
import { tenantId } from '@wbsaas/core';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ConditionFailedError,
  createDb,
  createDynamoDataClient,
  expr,
  runWithTenant,
  TEST_TABLE,
  tenantContext,
  tenantKeys,
} from '../../src/index.ts';

// biome-ignore lint/complexity/useLiteralKeys: process.env is an index signature (noPropertyAccessFromIndexSignature)
const enabled = process.env['WBSAAS_REAL_AWS_TESTS'] === '1';
const tid = tenantId();
const actor = { kind: 'system' as const, id: 'aws-test' };
const written: Array<{ pk: string; sk: string }> = [];

describe.skipIf(!enabled)('real DynamoDB (wbsaas-test)', () => {
  const db = createDb(createDynamoDataClient(), { table: TEST_TABLE.name });
  const meta = {
    pk: `T#${tid}`,
    sk: 'META',
    v: 1,
    t: 'tenant',
    name: 'Aws test tenant',
    status: 'active',
    country: 'IN',
    defaultCountryCode: '+91',
    timezone: 'Asia/Kolkata',
    pepper: { ciphertext: 'c2VhbGVk', nonce: 'bm9uY2U=', keyVersion: 'v1' },
    sendingEnabled: false,
    createdAt: '2026-12-24T00:00:00.000Z',
  };

  afterAll(async () => {
    await runWithTenant(tenantContext({ tenantId: tid, actor }), async () => {
      for (const key of written) await db.tenant().delete(key);
    });
  });

  it('writes one item, reads it back, and refuses a second insert with a typed error', async () => {
    await runWithTenant(tenantContext({ tenantId: tid, actor }), async () => {
      const repo = db.tenant();
      await repo.put(meta, { condition: expr.attributeNotExists('pk') });
      written.push(tenantKeys.meta(tid));
      expect(await repo.get(tenantKeys.meta(tid))).toMatchObject({ status: 'active' });
      const error = await repo
        .put(meta, { condition: expr.attributeNotExists('pk') })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConditionFailedError);
    });
  });
});
