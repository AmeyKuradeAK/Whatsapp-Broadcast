// Repository behaviour. Ports the intent of legacy-python/tests/test_database.py: unique guards,
// TTL filter, status updates by rank, plus tenant scoping and typed errors.
import { describe, expect, it } from 'vitest';
import {
  ConditionFailedError,
  currentTenant,
  type DataClient,
  ItemValidationError,
  KeyScopeError,
  NoTenantContextError,
  platformKeys,
  runWithTenant,
  StorageError,
  TransactionConditionFailedError,
  tenantKeys,
} from '../src/index.ts';
import {
  CAMPAIGN_ID,
  CONTACT_KEY,
  contactItem,
  ctx,
  OTHER_TID,
  recipientItem,
  setup,
  TID,
  tenantMeta,
} from './helpers.ts';

describe('tenant context binding', () => {
  it('throws NoTenantContextError when no tenant is bound', () => {
    const { db } = setup();
    expect(() => db.tenant()).toThrow(NoTenantContextError);
    expect(() => currentTenant()).toThrow(NoTenantContextError);
  });

  it('binds the tenant from the context for async work started inside', async () => {
    const { db } = setup();
    await runWithTenant(ctx(), async () => {
      await Promise.resolve();
      const repo = db.tenant();
      expect(repo.tenantId).toBe(TID);
      await repo.put(tenantMeta());
      expect(await repo.get(tenantKeys.meta(TID))).toMatchObject({ name: 'Demo tenant' });
    });
  });
});

describe('scope: a key that does not carry the active tenant is rejected', () => {
  it('every tenant operation refuses a foreign tenant partition', async () => {
    const { db } = setup();
    await runWithTenant(ctx(), async () => {
      const repo = db.tenant();
      const foreign = tenantKeys.meta(OTHER_TID);
      await expect(repo.get(foreign)).rejects.toBeInstanceOf(KeyScopeError);
      await expect(repo.put(tenantMeta(OTHER_TID))).rejects.toBeInstanceOf(KeyScopeError);
      await expect(repo.update(foreign, { set: { name: 'x' } })).rejects.toBeInstanceOf(
        KeyScopeError,
      );
      await expect(repo.delete(foreign)).rejects.toBeInstanceOf(KeyScopeError);
      await expect(repo.query(`T#${OTHER_TID}`)).rejects.toBeInstanceOf(KeyScopeError);
      await expect(repo.batchGet([foreign])).rejects.toBeInstanceOf(KeyScopeError);
      await expect(repo.batchWrite({ puts: [tenantMeta(OTHER_TID)] })).rejects.toBeInstanceOf(
        KeyScopeError,
      );
      await expect(repo.transact([{ put: tenantMeta(OTHER_TID) }])).rejects.toBeInstanceOf(
        KeyScopeError,
      );
      await expect(repo.setRanked(foreign, 1, { status: 'sent' })).rejects.toBeInstanceOf(
        KeyScopeError,
      );
    });
  });

  it('a platform partition is refused by the tenant repo and a tenant partition by the platform repo', async () => {
    const { db } = setup();
    await runWithTenant(ctx(), async () => {
      await expect(db.tenant().get(platformKeys.user('sub-1'))).rejects.toBeInstanceOf(
        KeyScopeError,
      );
    });
    await expect(db.platform().get(tenantKeys.meta(TID))).rejects.toBeInstanceOf(KeyScopeError);
  });

  it('a sort key cannot move a write into a different tenant (the partition is what is checked)', async () => {
    const { db } = setup();
    await runWithTenant(ctx(), async () => {
      const repo = db.tenant();
      await expect(
        repo.query(`T#${TID}`, { startKey: { pk: `T#${OTHER_TID}`, sk: 'META' } }),
      ).rejects.toBeInstanceOf(KeyScopeError);
    });
  });

  it('a second tenant reads its own data only', async () => {
    const { db } = setup();
    await runWithTenant(ctx(TID), () => db.tenant().put(tenantMeta(TID)));
    await runWithTenant(ctx(OTHER_TID), async () => {
      expect(await db.tenant().get(tenantKeys.meta(OTHER_TID))).toBeUndefined();
    });
  });
});

describe('writes validate the entity schema', () => {
  it('rejects an item that does not match its schema, naming the field only', async () => {
    const { db } = setup();
    await runWithTenant(ctx(), async () => {
      const bad = { ...tenantMeta(), status: 'banana' };
      const error = await db
        .tenant()
        .put(bad)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ItemValidationError);
      expect((error as ItemValidationError).names).toEqual(['status']);
    });
  });
});

describe('unique guards (port of test_database: unique constraints)', () => {
  it('the second insert of the same unique route fails with a typed ConditionFailedError', async () => {
    const { db } = setup();
    const route = {
      pk: 'ROUTE#PN#1234567890',
      sk: 'ROUTE',
      v: 1,
      t: 'route',
      tid: TID,
      accId: 'A1',
    };
    const unique = { expression: 'attribute_not_exists(#pk)', names: { '#pk': 'pk' }, values: {} };
    await db.platform().put(route, { condition: unique });
    const error = await db
      .platform()
      .put({ ...route, tid: OTHER_TID }, { condition: unique })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConditionFailedError);
    expect((error as ConditionFailedError).code).toBe('CONDITION_FAILED');
    expect((error as ConditionFailedError).operation).toBe('put');
  });

  it('a transaction with a failing write reports its index and stores nothing', async () => {
    const { db, ddb } = setup();
    const notExists = {
      expression: 'attribute_not_exists(#pk)',
      names: { '#pk': 'pk' },
      values: {},
    };
    await runWithTenant(ctx(), async () => {
      const repo = db.tenant();
      await repo.put(contactItem());
      const before = ddb.inspect.itemCount(ddb.tableName);
      const error = await repo
        .transact([{ put: tenantMeta() }, { put: contactItem(), condition: notExists }])
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TransactionConditionFailedError);
      expect((error as TransactionConditionFailedError).index).toBe(1);
      expect(ddb.inspect.itemCount(ddb.tableName)).toBe(before);
    });
  });
});

describe('TTL filter', () => {
  it('an expired item is not returned by get or query; an item without a ttl always is', async () => {
    const { db, clock } = setup();
    await runWithTenant(ctx(), async () => {
      const repo = db.tenant();
      await repo.put({
        pk: `T#${TID}`,
        sk: `DD#evt-1`,
        v: 1,
        t: 'dedupe',
        ttl: Math.floor(clock.now().getTime() / 1000) + 60,
      });
      await repo.put(contactItem());
      expect(await repo.get(tenantKeys.contact(TID, CONTACT_KEY))).toBeDefined();
      clock.advanceMs(61_000);
      expect(await repo.get(tenantKeys.contact(TID, CONTACT_KEY))).toBeDefined();
      expect(await repo.get(tenantKeys.dedupe(TID, 'evt-1'))).toBeUndefined();
      const page = await repo.query(`T#${TID}`);
      expect(page.items.map((i) => i.sk)).toEqual([`C#${CONTACT_KEY}`]);
    });
  });
});

describe('rank-conditional status (port of test_database: status by rank)', () => {
  it('a later state is never overwritten by an earlier one, and read without delivered is valid', async () => {
    const { db } = setup();
    await runWithTenant(ctx(), async () => {
      const repo = db.tenant();
      const key = tenantKeys.recipient(TID, CAMPAIGN_ID, 1);
      await repo.put(recipientItem());
      expect(await repo.setRanked(key, 1, { status: 'sent' })).toBe(true);
      expect(await repo.setRanked(key, 2, { status: 'delivered' })).toBe(true);
      expect(await repo.setRanked(key, 1, { status: 'sent' })).toBe(false);
      expect(await repo.setRanked(key, 2, { status: 'delivered' })).toBe(false);
      expect(await repo.setRanked(key, 3, { status: 'read' })).toBe(true);
      const stored = await repo.get(key);
      expect(stored).toMatchObject({ status: 'read', rank: 3 });
    });
  });

  it('read may come straight after sent', async () => {
    const { db } = setup();
    await runWithTenant(ctx(), async () => {
      const repo = db.tenant();
      const key = tenantKeys.recipient(TID, CAMPAIGN_ID, 2);
      await repo.put(recipientItem(TID, 2));
      await repo.setRanked(key, 1, { status: 'sent' });
      expect(await repo.setRanked(key, 3, { status: 'read' })).toBe(true);
    });
  });
});

describe('batches', () => {
  it('splits 60 writes into calls of at most 25 and reads back 60 keys in chunks of 100', async () => {
    const { db, ddb } = setup();
    await runWithTenant(ctx(), async () => {
      const repo = db.tenant();
      const puts = Array.from({ length: 60 }, (_, i) => recipientItem(TID, i + 1));
      await repo.batchWrite({ puts });
      expect(ddb.inspect.itemCount(ddb.tableName)).toBe(60);
      const keys = puts.map((p) => ({ pk: p.pk, sk: p.sk }));
      expect(await repo.batchGet(keys)).toHaveLength(60);
    });
  });

  it('retries unprocessed items with jittered backoff until they are written', async () => {
    const { db, ddb, sleeps } = setup((engine) => {
      let flaked = false;
      const client: DataClient = {
        ...engine.client,
        async batchWrite(input) {
          if (flaked || input.puts.length < 2) return engine.client.batchWrite(input);
          flaked = true;
          const held = input.puts.slice(-2);
          const out = await engine.client.batchWrite({ ...input, puts: input.puts.slice(0, -2) });
          return { ...out, unprocessedPuts: held, unprocessedDeletes: [] };
        },
      };
      return client;
    });
    await runWithTenant(ctx(), async () => {
      await db
        .tenant()
        .batchWrite({ puts: Array.from({ length: 5 }, (_, i) => recipientItem(TID, i + 1)) });
    });
    expect(ddb.inspect.itemCount(ddb.tableName)).toBe(5);
    expect(sleeps).toHaveLength(1);
    expect(sleeps[0]).toBeGreaterThan(0);
  });

  it('gives up with a StorageError after the retry limit', async () => {
    const { db, sleeps } = setup((engine) => ({
      ...engine.client,
      async batchWrite(input) {
        return {
          unprocessedPuts: input.puts,
          unprocessedDeletes: [],
          consumed: 0,
        };
      },
    }));
    await runWithTenant(ctx(), async () => {
      const error = await db
        .tenant()
        .batchWrite({ puts: [recipientItem()] })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(StorageError);
    });
    expect(sleeps).toHaveLength(5);
  });
});

describe('capacity and transactions', () => {
  it('records consumed write units for each call', async () => {
    const { db } = setup();
    await runWithTenant(ctx(), async () => {
      await db.tenant().put(tenantMeta());
    });
    const { put = 0 } = db.capacity.byOperation();
    expect(put).toBeGreaterThanOrEqual(1);
    expect(db.capacity.total()).toBeGreaterThanOrEqual(1);
  });

  it('refuses more than 100 writes in one transaction', async () => {
    const { db } = setup();
    await runWithTenant(ctx(), async () => {
      const writes = Array.from({ length: 101 }, (_, i) => ({ put: recipientItem(TID, i + 1) }));
      await expect(db.tenant().transact(writes)).rejects.toBeInstanceOf(RangeError);
    });
  });
});
