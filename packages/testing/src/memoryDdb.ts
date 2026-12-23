// In-memory DynamoDB-shaped engine for tests and the local demo. It implements the storage
// contract that packages/db uses (the same method names and plain-object shapes) and throws the
// SDK's error names, so the repositories map errors exactly as they do against AWS.
//
// Why this and not dynalite: see packages/testing/README.md. Short version: dynalite 4.0.0 has no
// TransactWriteItems (it answers UnknownOperationException) and needs a native build step that
// pnpm 12 blocks by default.
//
// Consumed capacity uses the estimator in packages/db/src/capacity.ts (1 WU per KB written, 0.5 or
// 1 RCU per 4 KB read). The rules are copied here, not imported, so this package has no
// dependency on @wbsaas/db (that would make a cycle with db's tests).
//
// Keep the shapes below in step with packages/db/src/dataClient.ts. db's test
// "the memory engine satisfies DataClient" fails to compile when they drift.

import {
  compileCondition,
  compileUpdate,
  type Item,
  validationError,
} from './memoryExpressions.ts';

export interface ExpressionShape {
  readonly expression: string;
  readonly names: Readonly<Record<string, string>>;
  readonly values: Readonly<Record<string, unknown>>;
}

interface KeyShape {
  pk: string;
  sk: string;
}

const WRITE_UNIT_BYTES = 1024;
const READ_UNIT_BYTES = 4096;
const TRANSACT_LIMIT = 100;
const BATCH_WRITE_LIMIT = 25;

export function estimateBytes(item: unknown): number {
  return Buffer.byteLength(JSON.stringify(item ?? {}), 'utf8');
}

export function estimateWriteUnits(bytes: number): number {
  return Math.max(1, Math.ceil(bytes / WRITE_UNIT_BYTES));
}

export function estimateReadUnits(bytes: number, consistent: boolean): number {
  const strong = Math.max(1, Math.ceil(bytes / READ_UNIT_BYTES));
  return consistent ? strong : strong / 2;
}

function awsError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

function conditionFailed(): Error {
  return awsError('ConditionalCheckFailedException', 'The conditional request failed');
}

export interface MemoryTableSpec {
  name: string;
  ttlAttribute?: string;
}

export interface MemoryEngineOptions {
  tables: readonly MemoryTableSpec[];
  /** Clock for TTL expiry. Items with ttl <= now are invisible, as after DynamoDB's expiry. */
  now?: () => number;
}

export interface MemoryDataClient {
  get(input: {
    table: string;
    key: KeyShape;
    consistent: boolean;
  }): Promise<{ item?: Item; consumed: number }>;
  put(input: {
    table: string;
    item: Item;
    condition?: ExpressionShape;
  }): Promise<{ consumed: number }>;
  update(input: {
    table: string;
    key: KeyShape;
    update: ExpressionShape;
    condition?: ExpressionShape;
  }): Promise<{ consumed: number }>;
  delete(input: {
    table: string;
    key: KeyShape;
    condition?: ExpressionShape;
  }): Promise<{ consumed: number }>;
  query(input: {
    table: string;
    pk: string;
    sortCondition?: ExpressionShape;
    filter?: ExpressionShape;
    forward: boolean;
    limit?: number;
    startKey?: KeyShape;
    consistent: boolean;
  }): Promise<{ items: Item[]; lastKey?: KeyShape; consumed: number }>;
  transact(
    ops: Array<
      | { kind: 'put'; input: { table: string; item: Item; condition?: ExpressionShape } }
      | {
          kind: 'update';
          input: {
            table: string;
            key: KeyShape;
            update: ExpressionShape;
            condition?: ExpressionShape;
          };
        }
      | { kind: 'delete'; input: { table: string; key: KeyShape; condition?: ExpressionShape } }
      | { kind: 'check'; table: string; key: KeyShape; condition: ExpressionShape }
    >,
  ): Promise<{ consumed: number }>;
  batchGet(input: {
    table: string;
    keys: KeyShape[];
    consistent: boolean;
  }): Promise<{ items: Item[]; unprocessed: KeyShape[]; consumed: number }>;
  batchWrite(input: { table: string; puts: Item[]; deletes: KeyShape[] }): Promise<{
    unprocessedPuts: Item[];
    unprocessedDeletes: KeyShape[];
    consumed: number;
  }>;
}

/** Test-only inspection, not part of the storage contract. */
export interface MemoryInspector {
  itemCount(table: string): number;
  /** Deep copy of every item in the table, for leak tests (never log these). */
  snapshot(table: string): Item[];
}

export function createMemoryDataClient(
  options: MemoryEngineOptions,
): MemoryDataClient & MemoryInspector {
  const tables = new Map<string, { ttlAttribute?: string; items: Map<string, Item> }>();
  for (const spec of options.tables) {
    tables.set(spec.name, {
      ...(spec.ttlAttribute === undefined ? {} : { ttlAttribute: spec.ttlAttribute }),
      items: new Map(),
    });
  }
  const nowSeconds = () => Math.floor((options.now ?? Date.now)() / 1000);

  function table(name: string) {
    const found = tables.get(name);
    if (!found) throw awsError('ResourceNotFoundException', 'Requested resource not found');
    return found;
  }

  function slot(key: KeyShape): string {
    return `${key.pk}\u0000${key.sk}`;
  }

  /** Stored item, with TTL-expired items treated as absent. */
  function live(t: ReturnType<typeof table>, key: KeyShape): Item | undefined {
    const item = t.items.get(slot(key));
    if (!item) return undefined;
    const ttl = t.ttlAttribute ? item[t.ttlAttribute] : undefined;
    if (typeof ttl === 'number' && ttl <= nowSeconds()) {
      t.items.delete(slot(key));
      return undefined;
    }
    return item;
  }

  function checkKey(key: KeyShape): void {
    if (typeof key.pk !== 'string' || typeof key.sk !== 'string') {
      throw validationError('The provided key element does not match the schema');
    }
  }

  function condition(source: ExpressionShape | undefined, item: Item | undefined): boolean {
    if (!source) return true;
    return compileCondition(source.expression, source)(item);
  }

  function sortKeyCompare(a: string, b: string): number {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }

  const engine: MemoryDataClient & MemoryInspector = {
    async get({ table: name, key, consistent }) {
      checkKey(key);
      const t = table(name);
      const item = live(t, key);
      const consumed = estimateReadUnits(item ? estimateBytes(item) : 0, consistent);
      return item === undefined ? { consumed } : { item: structuredClone(item), consumed };
    },

    async put({ table: name, item, condition: cond }) {
      const t = table(name);
      checkKey({ pk: item.pk as string, sk: item.sk as string });
      const key = { pk: item.pk as string, sk: item.sk as string };
      if (!condition(cond, live(t, key))) throw conditionFailed();
      const stored = structuredClone(item);
      t.items.set(slot(key), stored);
      return { consumed: estimateWriteUnits(estimateBytes(stored)) };
    },

    async update({ table: name, key, update, condition: cond }) {
      checkKey(key);
      const t = table(name);
      const existing = live(t, key);
      if (!condition(cond, existing)) throw conditionFailed();
      const base = existing ? structuredClone(existing) : { pk: key.pk, sk: key.sk };
      const next = compileUpdate(update.expression, update)(base);
      t.items.set(slot(key), next);
      const bytes = Math.max(estimateBytes(existing), estimateBytes(next));
      return { consumed: estimateWriteUnits(bytes) };
    },

    async delete({ table: name, key, condition: cond }) {
      checkKey(key);
      const t = table(name);
      const existing = live(t, key);
      if (!condition(cond, existing)) throw conditionFailed();
      t.items.delete(slot(key));
      return { consumed: estimateWriteUnits(estimateBytes(existing)) };
    },

    async query({ table: name, pk, sortCondition, filter, forward, limit, startKey, consistent }) {
      const t = table(name);
      const sortMatch = sortCondition
        ? compileCondition(sortCondition.expression, sortCondition)
        : () => true;
      const filterMatch = filter ? compileCondition(filter.expression, filter) : () => true;
      const candidates = [...t.items.values()]
        .filter((item) => item.pk === pk)
        .filter((item) => live(t, { pk, sk: String(item.sk) }) !== undefined)
        .sort((a, b) => sortKeyCompare(String(a.sk), String(b.sk)));
      const ordered = forward ? candidates : candidates.reverse();
      let started = startKey === undefined;
      const items: Item[] = [];
      let consumed = 0;
      let evaluated = 0;
      let lastKey: KeyShape | undefined;
      for (const item of ordered) {
        const sk = String(item.sk);
        if (!started && startKey) {
          const after = forward ? sk > startKey.sk : sk < startKey.sk;
          if (!after) continue;
          started = true;
        }
        if (!sortMatch(item)) continue;
        if (limit !== undefined && evaluated >= limit) {
          return { items, ...(lastKey ? { lastKey } : {}), consumed };
        }
        evaluated += 1;
        consumed += estimateReadUnits(estimateBytes(item), consistent);
        lastKey = { pk, sk };
        if (filterMatch(item)) items.push(structuredClone(item));
      }
      return { items, consumed };
    },

    async transact(ops) {
      if (ops.length === 0 || ops.length > TRANSACT_LIMIT) {
        throw validationError('Transaction needs 1 to 100 items');
      }
      const seen = new Set<string>();
      for (const op of ops) {
        const key =
          op.kind === 'put'
            ? { pk: op.input.item.pk as string, sk: op.input.item.sk as string }
            : op.kind === 'check'
              ? op.key
              : op.input.key;
        checkKey(key);
        if (seen.has(slot(key))) throw validationError('Transaction targets the same item twice');
        seen.add(slot(key));
      }
      const reasons: Array<{ Code: string }> = [];
      let failed = false;
      for (const op of ops) {
        const name =
          op.kind === 'put' ? op.input.table : op.kind === 'check' ? op.table : op.input.table;
        const key =
          op.kind === 'put'
            ? { pk: op.input.item.pk as string, sk: op.input.item.sk as string }
            : op.kind === 'check'
              ? op.key
              : op.input.key;
        const cond =
          op.kind === 'put' || op.kind === 'update' || op.kind === 'delete'
            ? op.input.condition
            : op.condition;
        const ok = condition(cond, live(table(name), key));
        failed = failed || !ok;
        reasons.push({ Code: ok ? 'None' : 'ConditionalCheckFailed' });
      }
      if (failed) {
        const error = awsError('TransactionCanceledException', 'Transaction cancelled');
        Object.assign(error, { CancellationReasons: reasons });
        throw error;
      }
      let consumed = 0;
      for (const op of ops) {
        if (op.kind === 'put') {
          const t = table(op.input.table);
          const key = { pk: op.input.item.pk as string, sk: op.input.item.sk as string };
          const stored = structuredClone(op.input.item);
          t.items.set(slot(key), stored);
          consumed += estimateWriteUnits(estimateBytes(stored));
        } else if (op.kind === 'update') {
          const t = table(op.input.table);
          const existing = live(t, op.input.key);
          const base = existing
            ? structuredClone(existing)
            : { pk: op.input.key.pk, sk: op.input.key.sk };
          const next = compileUpdate(op.input.update.expression, op.input.update)(base);
          t.items.set(slot(op.input.key), next);
          consumed += estimateWriteUnits(Math.max(estimateBytes(existing), estimateBytes(next)));
        } else if (op.kind === 'delete') {
          const t = table(op.input.table);
          const existing = live(t, op.input.key);
          t.items.delete(slot(op.input.key));
          consumed += estimateWriteUnits(estimateBytes(existing));
        }
      }
      return { consumed };
    },

    async batchGet({ table: name, keys, consistent }) {
      const t = table(name);
      const items: Item[] = [];
      let consumed = 0;
      for (const key of keys) {
        checkKey(key);
        const item = live(t, key);
        consumed += estimateReadUnits(item ? estimateBytes(item) : 0, consistent);
        if (item) items.push(structuredClone(item));
      }
      return { items, unprocessed: [], consumed };
    },

    async batchWrite({ table: name, puts, deletes }) {
      if (puts.length + deletes.length > BATCH_WRITE_LIMIT) {
        throw validationError('Too many items requested for the BatchWriteItem call');
      }
      const t = table(name);
      let consumed = 0;
      for (const item of puts) {
        const key = { pk: item.pk as string, sk: item.sk as string };
        checkKey(key);
        const stored = structuredClone(item);
        t.items.set(slot(key), stored);
        consumed += estimateWriteUnits(estimateBytes(stored));
      }
      for (const key of deletes) {
        checkKey(key);
        const existing = live(t, key);
        t.items.delete(slot(key));
        consumed += estimateWriteUnits(estimateBytes(existing));
      }
      return { unprocessedPuts: [], unprocessedDeletes: [], consumed };
    },

    itemCount(name) {
      return table(name).items.size;
    },

    snapshot(name) {
      return [...table(name).items.values()].map((item) => structuredClone(item));
    },
  };
  return engine;
}
