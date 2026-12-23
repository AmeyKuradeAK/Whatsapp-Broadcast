// Fidelity tests for the in-memory engine. Each rule here is one the repositories rely on, so a
// passing repository test means something only if these hold.
import { describe, expect, it } from 'vitest';
import { createMemoryDataClient, estimateReadUnits, estimateWriteUnits } from '../src/index.ts';

const TABLE = 'wbsaas-test-fidelity';
let now = 1_000_000;

function engine() {
  now = 1_000_000;
  return createMemoryDataClient({
    tables: [{ name: TABLE, ttlAttribute: 'ttl' }],
    now: () => now * 1000,
  });
}

const k = (pk: string, sk: string) => ({ pk, sk });

describe('conditions', () => {
  it('attribute_not_exists blocks a second put of the same key', async () => {
    const db = engine();
    const cond = {
      expression: 'attribute_not_exists(#pk)',
      names: { '#pk': 'pk' },
      values: {},
    };
    await db.put({ table: TABLE, item: { pk: 'A', sk: 'X', v: 1 }, condition: cond });
    await expect(
      db.put({ table: TABLE, item: { pk: 'A', sk: 'X', v: 2 }, condition: cond }),
    ).rejects.toMatchObject({ name: 'ConditionalCheckFailedException' });
    const [stored] = db.snapshot(TABLE);
    expect(stored).toMatchObject({ v: 1 });
  });

  it('OR, NOT, BETWEEN and comparisons evaluate on the stored item', async () => {
    const db = engine();
    await db.put({ table: TABLE, item: { pk: 'A', sk: 'X', n: 5, s: 'sent' } });
    const check = (
      expression: string,
      names: Record<string, string>,
      values: Record<string, unknown>,
    ) =>
      db.update({
        table: TABLE,
        key: k('A', 'X'),
        update: { expression: 'SET #n = :one', names: { '#n': 'n' }, values: { ':one': 1 } },
        condition: { expression, names, values },
      });
    await expect(
      check('#n BETWEEN :lo AND :hi', { '#n': 'n' }, { ':lo': 1, ':hi': 9 }),
    ).resolves.toBeDefined();
    await expect(
      check('NOT (#s = :x) OR #n > :big', { '#s': 's', '#n': 'n' }, { ':x': 'sent', ':big': 100 }),
    ).rejects.toMatchObject({ name: 'ConditionalCheckFailedException' });
    await expect(check('#s <> :x', { '#s': 's' }, { ':x': 'read' })).resolves.toBeDefined();
  });

  it('a comparison against a missing attribute is false, never an error', async () => {
    const db = engine();
    await db.put({ table: TABLE, item: { pk: 'A', sk: 'X' } });
    await expect(
      db.update({
        table: TABLE,
        key: k('A', 'X'),
        update: { expression: 'REMOVE #n', names: { '#n': 'n' }, values: {} },
        condition: { expression: '#n > :z', names: { '#n': 'n' }, values: { ':z': 0 } },
      }),
    ).rejects.toMatchObject({ name: 'ConditionalCheckFailedException' });
  });

  it('rejects an expression that uses a raw attribute name, a missing placeholder, or an unused placeholder', async () => {
    const db = engine();
    await db.put({ table: TABLE, item: { pk: 'A', sk: 'X' } });
    await expect(
      db.update({
        table: TABLE,
        key: k('A', 'X'),
        update: { expression: 'REMOVE #n', names: { '#n': 'n' }, values: {} },
        condition: { expression: 'status = :z', names: {}, values: { ':z': 1 } },
      }),
    ).rejects.toMatchObject({ name: 'ValidationException' });
    await expect(
      db.update({
        table: TABLE,
        key: k('A', 'X'),
        update: { expression: 'REMOVE #n', names: { '#n': 'n' }, values: {} },
        condition: { expression: '#n = :z', names: { '#n': 'n' }, values: {} },
      }),
    ).rejects.toMatchObject({ name: 'ValidationException' });
    await expect(
      db.update({
        table: TABLE,
        key: k('A', 'X'),
        update: { expression: 'REMOVE #n', names: { '#n': 'n' }, values: {} },
        condition: {
          expression: '#n = :z',
          names: { '#n': 'n' },
          values: { ':z': 1, ':extra': 2 },
        },
      }),
    ).rejects.toMatchObject({ name: 'ValidationException' });
  });
});

describe('updates', () => {
  it('SET writes, ADD adds to a number and creates it when absent, REMOVE deletes', async () => {
    const db = engine();
    await db.update({
      table: TABLE,
      key: k('A', 'C'),
      update: {
        expression: 'SET #s = :s ADD #n :one',
        names: { '#s': 'status', '#n': 'count' },
        values: { ':s': 'queued', ':one': 1 },
      },
    });
    await db.update({
      table: TABLE,
      key: k('A', 'C'),
      update: {
        expression: 'ADD #n :two REMOVE #s',
        names: { '#n': 'count', '#s': 'status' },
        values: { ':two': 2 },
      },
    });
    const [item] = db.snapshot(TABLE);
    expect(item).toEqual({ pk: 'A', sk: 'C', count: 3 });
  });

  it('ADD onto a non-number is a validation error', async () => {
    const db = engine();
    await db.put({ table: TABLE, item: { pk: 'A', sk: 'C', count: 'x' } });
    await expect(
      db.update({
        table: TABLE,
        key: k('A', 'C'),
        update: { expression: 'ADD #n :one', names: { '#n': 'count' }, values: { ':one': 1 } },
      }),
    ).rejects.toMatchObject({ name: 'ValidationException' });
  });
});

describe('queries', () => {
  async function seeded() {
    const db = engine();
    for (const sk of ['CMP#01', 'CMP#02', 'CMP#03', 'ACC#1']) {
      await db.put({ table: TABLE, item: { pk: 'T#X', sk, n: sk } });
    }
    await db.put({ table: TABLE, item: { pk: 'T#Y', sk: 'CMP#09', n: 'other' } });
    return db;
  }

  it('returns only the partition and the sort-key prefix, in order, both directions', async () => {
    const db = await seeded();
    const sortCondition = {
      expression: 'begins_with(#sk, :p)',
      names: { '#sk': 'sk' },
      values: { ':p': 'CMP#' },
    };
    const forward = await db.query({
      table: TABLE,
      pk: 'T#X',
      sortCondition,
      forward: true,
      consistent: true,
    });
    expect(forward.items.map((i) => i.sk)).toEqual(['CMP#01', 'CMP#02', 'CMP#03']);
    const backward = await db.query({
      table: TABLE,
      pk: 'T#X',
      sortCondition,
      forward: false,
      consistent: true,
    });
    expect(backward.items.map((i) => i.sk)).toEqual(['CMP#03', 'CMP#02', 'CMP#01']);
  });

  it('pages with a limit and a start key, and reports a last key only when more remain', async () => {
    const db = await seeded();
    const sortCondition = {
      expression: 'begins_with(#sk, :p)',
      names: { '#sk': 'sk' },
      values: { ':p': 'CMP#' },
    };
    const first = await db.query({
      table: TABLE,
      pk: 'T#X',
      sortCondition,
      forward: true,
      limit: 2,
      consistent: true,
    });
    expect(first.items.map((i) => i.sk)).toEqual(['CMP#01', 'CMP#02']);
    expect(first.lastKey).toEqual({ pk: 'T#X', sk: 'CMP#02' });
    const second = await db.query({
      table: TABLE,
      pk: 'T#X',
      sortCondition,
      forward: true,
      limit: 2,
      ...(first.lastKey ? { startKey: first.lastKey } : {}),
      consistent: true,
    });
    expect(second.items.map((i) => i.sk)).toEqual(['CMP#03']);
    expect(second.lastKey).toBeUndefined();
  });

  it('applies the filter after the page is read', async () => {
    const db = await seeded();
    const sortCondition = {
      expression: 'begins_with(#sk, :p)',
      names: { '#sk': 'sk' },
      values: { ':p': 'CMP#' },
    };
    const filter = {
      expression: '#n <> :skip',
      names: { '#n': 'n' },
      values: { ':skip': 'CMP#02' },
    };
    const out = await db.query({
      table: TABLE,
      pk: 'T#X',
      sortCondition,
      filter,
      forward: true,
      consistent: true,
    });
    expect(out.items.map((i) => i.sk)).toEqual(['CMP#01', 'CMP#03']);
  });
});

describe('TTL', () => {
  it('an expired item is invisible to get and query', async () => {
    const db = engine();
    await db.put({ table: TABLE, item: { pk: 'A', sk: 'LIVE' } });
    await db.put({ table: TABLE, item: { pk: 'A', sk: 'OLD', ttl: now - 1 } });
    await db.put({ table: TABLE, item: { pk: 'A', sk: 'FUTURE', ttl: now + 60 } });
    expect(
      (await db.get({ table: TABLE, key: k('A', 'OLD'), consistent: true })).item,
    ).toBeUndefined();
    expect(
      (await db.get({ table: TABLE, key: k('A', 'FUTURE'), consistent: true })).item,
    ).toBeDefined();
    const out = await db.query({ table: TABLE, pk: 'A', forward: true, consistent: true });
    expect(out.items.map((i) => i.sk)).toEqual(['FUTURE', 'LIVE']);
  });
});

describe('transactions', () => {
  it('is all or nothing and reports which write failed', async () => {
    const db = engine();
    await db.put({ table: TABLE, item: { pk: 'A', sk: 'TAKEN' } });
    const before = db.itemCount(TABLE);
    const notExists = {
      expression: 'attribute_not_exists(#pk)',
      names: { '#pk': 'pk' },
      values: {},
    };
    const error = (await db
      .transact([
        { kind: 'put', input: { table: TABLE, item: { pk: 'A', sk: 'NEW1' } } },
        {
          kind: 'put',
          input: { table: TABLE, item: { pk: 'A', sk: 'TAKEN' }, condition: notExists },
        },
      ])
      .catch((e: unknown) => e)) as Error & { CancellationReasons?: { Code: string }[] };
    expect(error.name).toBe('TransactionCanceledException');
    expect(error.CancellationReasons?.map((r) => r.Code)).toEqual([
      'None',
      'ConditionalCheckFailed',
    ]);
    expect(db.itemCount(TABLE)).toBe(before);
  });

  it('rejects two writes to the same item in one transaction', async () => {
    const db = engine();
    await expect(
      db.transact([
        { kind: 'put', input: { table: TABLE, item: { pk: 'A', sk: 'X' } } },
        { kind: 'delete', input: { table: TABLE, key: k('A', 'X') } },
      ]),
    ).rejects.toMatchObject({ name: 'ValidationException' });
  });
});

describe('batches and capacity', () => {
  it('batch write refuses more than 25 items per call', async () => {
    const db = engine();
    const puts = Array.from({ length: 26 }, (_, i) => ({ pk: 'A', sk: `S${i}` }));
    await expect(db.batchWrite({ table: TABLE, puts, deletes: [] })).rejects.toMatchObject({
      name: 'ValidationException',
    });
  });

  it('batch get returns found items only', async () => {
    const db = engine();
    await db.put({ table: TABLE, item: { pk: 'A', sk: 'X' } });
    const out = await db.batchGet({
      table: TABLE,
      keys: [k('A', 'X'), k('A', 'Y')],
      consistent: true,
    });
    expect(out.items).toHaveLength(1);
    expect(out.unprocessed).toEqual([]);
  });

  it('estimator: 1 WU per KB written (rounded up), RCU per 4 KB, half for eventually consistent', () => {
    expect(estimateWriteUnits(1)).toBe(1);
    expect(estimateWriteUnits(1024)).toBe(1);
    expect(estimateWriteUnits(1025)).toBe(2);
    expect(estimateReadUnits(0, true)).toBe(1);
    expect(estimateReadUnits(4096, true)).toBe(1);
    expect(estimateReadUnits(4097, true)).toBe(2);
    expect(estimateReadUnits(4096, false)).toBe(0.5);
  });

  it('a put reports the consumed units of the stored item', async () => {
    const db = engine();
    const out = await db.put({ table: TABLE, item: { pk: 'A', sk: 'X', text: 'x'.repeat(10) } });
    expect(out.consumed).toBe(1);
  });
});
