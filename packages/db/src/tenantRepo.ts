// Repositories: the only code that reads or writes the table from services.
//
//   db.tenant(ctx)   tenant partition space only: every key must be T#<ctx.tenantId> or a
//                    sub-partition of it. A key outside it throws KeyScopeError.
//   db.platform()    platform partition space only (USER#, SESS#, ROUTE#, LEASE#, ACTIVE, PLATFORM).
//   db.transactAcross(...)  one transaction over tenant and platform writes (see its comment).
//
// Every read filters expired TTL items (`ttl > now`), every write validates its entity schema,
// and storage condition failures become ConditionFailedError or TransactionConditionFailedError.

import { type Clock, systemClock } from '@wbsaas/core';
import { type CapacityTracker, createCapacityTracker, withCapacity } from './capacity.ts';
import type { AttributeMap, DataClient, WriteOp } from './dataClient.ts';
import { parseEntity } from './entities.ts';
import {
  ConditionFailedError,
  isConditionalCheckFailed,
  KeyScopeError,
  StorageError,
  TransactionConditionFailedError,
  transactionCancellationCodes,
} from './errors.ts';
import { type Expression, expr } from './expressions.ts';
import type { KeyPair } from './keys.ts';
import { isPlatformPartition, isTenantPartition } from './keys.ts';
import { MAIN_TABLE } from './schema.ts';
import { currentTenant, type TenantContext } from './tenantContext.ts';

const BATCH_GET_LIMIT = 100;
const BATCH_WRITE_LIMIT = 25;
const TRANSACT_LIMIT = 100;
const MAX_UNPROCESSED_ATTEMPTS = 6;
const BACKOFF_BASE_MS = 50;
const BACKOFF_CAP_MS = 1000;
const TTL_ATTRIBUTE = MAIN_TABLE.ttlAttribute;
const THROTTLE_CODES = ['ProvisionedThroughputExceededException', 'ThrottlingException'];

export interface RepoOptions {
  table?: string;
  clock?: Clock;
  /** Returns a number in [0, 1). Used for backoff jitter. */
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ReadOptions {
  consistent?: boolean;
}

export interface WriteOptions {
  condition?: Expression;
}

export interface UpdateChanges {
  set?: AttributeMap;
  add?: Record<string, number>;
  remove?: readonly string[];
}

export interface QueryOptions {
  /** Sort-key prefix, for example "CMP#". */
  skPrefix?: string;
  /** Extra sort-key condition, combined with skPrefix when both are given. */
  sortCondition?: Expression;
  forward?: boolean;
  limit?: number;
  startKey?: KeyPair;
  consistent?: boolean;
}

export interface QueryPage {
  items: AttributeMap[];
  lastKey?: KeyPair;
}

export type RepoWrite =
  | { put: AttributeMap; condition?: Expression }
  | { update: KeyPair; changes: UpdateChanges; condition?: Expression }
  | { delete: KeyPair; condition?: Expression }
  | { check: KeyPair; condition: Expression };

export interface BatchWriteRequest {
  puts?: AttributeMap[];
  deletes?: KeyPair[];
}

export interface Repo {
  readonly table: string;
  get(key: KeyPair, options?: ReadOptions): Promise<AttributeMap | undefined>;
  put(item: AttributeMap, options?: WriteOptions): Promise<void>;
  update(key: KeyPair, changes: UpdateChanges, options?: WriteOptions): Promise<void>;
  delete(key: KeyPair, options?: WriteOptions): Promise<void>;
  query(pk: string, options?: QueryOptions): Promise<QueryPage>;
  transact(writes: readonly RepoWrite[]): Promise<void>;
  /**
   * Validates the writes against this repo's key scope and returns the storage operations, without
   * sending them. Used by db.transactAcross to combine tenant and platform writes in one request.
   */
  buildWrites(writes: readonly RepoWrite[]): WriteOp[];
  batchGet(keys: readonly KeyPair[]): Promise<AttributeMap[]>;
  batchWrite(request: BatchWriteRequest): Promise<void>;
  /**
   * Rank-conditional status write. Applies only when the stored rank is lower than `rank` (or
   * absent). Returns false when the stored rank is equal or higher, so a late event never
   * overwrites a later state.
   */
  setRanked(key: KeyPair, rank: number, fields: AttributeMap): Promise<boolean>;
}

export interface TenantRepo extends Repo {
  readonly tenantId: string;
}

export type PlatformRepo = Repo;

/**
 * Writes for one transaction that may span the tenant and platform partitions. Operation indexes
 * in a TransactionConditionFailedError count the tenant writes first, then the platform writes.
 */
export interface CrossScopeWrites {
  tenant?: readonly RepoWrite[];
  platform?: readonly RepoWrite[];
}

export interface Db {
  readonly capacity: CapacityTracker;
  readonly table: string;
  /** Repository for one tenant. Defaults to the tenant context bound to this call chain. */
  tenant(ctx?: TenantContext): TenantRepo;
  platform(): PlatformRepo;
  /** All writes commit or none do. Throws TransactionConditionFailedError on a failed condition. */
  transactAcross(writes: CrossScopeWrites, ctx?: TenantContext): Promise<void>;
}

function mapWriteError(error: unknown, operation: string): never {
  if (isConditionalCheckFailed(error)) throw new ConditionFailedError(operation);
  const name = error instanceof Error ? error.name : '';
  if (THROTTLE_CODES.includes(name)) throw new StorageError('throttled');
  throw error;
}

async function runTransaction(client: DataClient, ops: WriteOp[]): Promise<void> {
  if (ops.length === 0 || ops.length > TRANSACT_LIMIT) {
    throw new RangeError(`A transaction needs 1 to ${TRANSACT_LIMIT} writes`);
  }
  try {
    await client.transact(ops);
  } catch (error) {
    const codes = transactionCancellationCodes(error);
    if (codes === undefined) throw error;
    const index = codes.findIndex((code) => code !== 'None');
    throw new TransactionConditionFailedError(Math.max(0, index));
  }
}

function assertKeyShape(key: KeyPair): void {
  if (typeof key.pk !== 'string' || typeof key.sk !== 'string') {
    throw new KeyScopeError('tenant');
  }
}

function jitteredDelay(attempt: number, random: () => number): number {
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);
  return Math.round(ceiling * (0.5 + random() / 2));
}

function createRepo(
  client: DataClient,
  options: Required<Omit<RepoOptions, 'table'>> & { table: string },
  allows: (pk: string) => boolean,
  scope: 'tenant' | 'platform',
): Repo {
  const { table, clock } = options;

  const nowSeconds = () => Math.floor(clock().getTime() / 1000);
  const expired = (item: AttributeMap): boolean => {
    const ttl = item[TTL_ATTRIBUTE];
    return typeof ttl === 'number' && ttl <= nowSeconds();
  };
  const checkKey = (key: KeyPair): void => {
    assertKeyShape(key);
    if (!allows(key.pk)) throw new KeyScopeError(scope);
  };
  const liveFilter = () =>
    expr.or(expr.attributeNotExists(TTL_ATTRIBUTE), expr.compare(TTL_ATTRIBUTE, '>', nowSeconds()));

  async function batchWriteChunk(puts: AttributeMap[], deletes: KeyPair[]): Promise<void> {
    let pendingPuts = puts;
    let pendingDeletes = deletes;
    for (let attempt = 0; ; attempt += 1) {
      const out = await client.batchWrite({ table, puts: pendingPuts, deletes: pendingDeletes });
      if (out.unprocessedPuts.length === 0 && out.unprocessedDeletes.length === 0) return;
      if (attempt + 1 >= MAX_UNPROCESSED_ATTEMPTS) {
        throw new StorageError('batch write left unprocessed items');
      }
      await options.sleep(jitteredDelay(attempt, options.random));
      pendingPuts = out.unprocessedPuts;
      pendingDeletes = out.unprocessedDeletes;
    }
  }

  function buildWrites(writes: readonly RepoWrite[]): WriteOp[] {
    return writes.map((write): WriteOp => {
      if ('put' in write) {
        const item = write.put;
        checkKey({ pk: item.pk as string, sk: item.sk as string });
        return {
          kind: 'put',
          input: {
            table,
            item: parseEntity(item),
            ...(write.condition ? { condition: write.condition } : {}),
          },
        };
      }
      if ('update' in write) {
        checkKey(write.update);
        return {
          kind: 'update',
          input: {
            table,
            key: write.update,
            update: expr.update(write.changes),
            ...(write.condition ? { condition: write.condition } : {}),
          },
        };
      }
      if ('delete' in write) {
        checkKey(write.delete);
        return {
          kind: 'delete',
          input: {
            table,
            key: write.delete,
            ...(write.condition ? { condition: write.condition } : {}),
          },
        };
      }
      checkKey(write.check);
      return { kind: 'check', table, key: write.check, condition: write.condition };
    });
  }

  const repo: Repo = {
    table,

    async get(key, read = {}) {
      checkKey(key);
      const out = await client.get({
        table,
        key,
        consistent: read.consistent ?? true,
      });
      if (!out.item || expired(out.item)) return undefined;
      return out.item;
    },

    async put(item, write = {}) {
      const key = { pk: item.pk as string, sk: item.sk as string };
      checkKey(key);
      const clean = parseEntity(item);
      try {
        await client.put({
          table,
          item: clean,
          ...(write.condition ? { condition: write.condition } : {}),
        });
      } catch (error) {
        mapWriteError(error, 'put');
      }
    },

    async update(key, changes, write = {}) {
      checkKey(key);
      for (const attribute of Object.keys(changes.set ?? {})) {
        if (attribute === 'pk' || attribute === 'sk') {
          throw new KeyScopeError(scope);
        }
      }
      const update = expr.update(changes);
      try {
        await client.update({
          table,
          key,
          update,
          ...(write.condition ? { condition: write.condition } : {}),
        });
      } catch (error) {
        mapWriteError(error, 'update');
      }
    },

    async delete(key, write = {}) {
      checkKey(key);
      try {
        await client.delete({
          table,
          key,
          ...(write.condition ? { condition: write.condition } : {}),
        });
      } catch (error) {
        mapWriteError(error, 'delete');
      }
    },

    async query(pk, read = {}) {
      if (!allows(pk)) throw new KeyScopeError(scope);
      if (read.startKey && read.startKey.pk !== pk) throw new KeyScopeError(scope);
      const parts: Expression[] = [];
      if (read.skPrefix !== undefined) parts.push(expr.beginsWith('sk', read.skPrefix));
      if (read.sortCondition) parts.push(read.sortCondition);
      const sortCondition =
        parts.length === 0 ? undefined : parts.length === 1 ? parts[0] : expr.and(...parts);
      const out = await client.query({
        table,
        pk,
        ...(sortCondition ? { sortCondition } : {}),
        filter: liveFilter(),
        forward: read.forward ?? true,
        consistent: read.consistent ?? true,
        ...(read.limit === undefined ? {} : { limit: read.limit }),
        ...(read.startKey ? { startKey: read.startKey } : {}),
      });
      return out.lastKey ? { items: out.items, lastKey: out.lastKey } : { items: out.items };
    },

    async transact(writes) {
      if (writes.length === 0 || writes.length > TRANSACT_LIMIT) {
        throw new RangeError(`A transaction needs 1 to ${TRANSACT_LIMIT} writes`);
      }
      await runTransaction(client, buildWrites(writes));
    },

    buildWrites,

    async batchGet(keys) {
      keys.forEach(checkKey);
      const found: AttributeMap[] = [];
      for (let start = 0; start < keys.length; start += BATCH_GET_LIMIT) {
        let pending: KeyPair[] = keys.slice(start, start + BATCH_GET_LIMIT);
        for (let attempt = 0; pending.length > 0; attempt += 1) {
          const out = await client.batchGet({ table, keys: pending, consistent: true });
          found.push(...out.items.filter((item) => !expired(item)));
          if (out.unprocessed.length === 0) break;
          if (attempt + 1 >= MAX_UNPROCESSED_ATTEMPTS) {
            throw new StorageError('batch read left unprocessed keys');
          }
          await options.sleep(jitteredDelay(attempt, options.random));
          pending = out.unprocessed;
        }
      }
      return found;
    },

    async batchWrite(request) {
      const puts = (request.puts ?? []).map((item) => {
        checkKey({ pk: item.pk as string, sk: item.sk as string });
        return parseEntity(item);
      });
      const deletes = request.deletes ?? [];
      deletes.forEach(checkKey);
      const total = puts.length + deletes.length;
      for (let start = 0; start < total; start += BATCH_WRITE_LIMIT) {
        const end = start + BATCH_WRITE_LIMIT;
        const putSlice = puts.slice(Math.min(start, puts.length), Math.min(end, puts.length));
        const deleteStart = Math.max(0, start - puts.length);
        const deleteEnd = Math.max(0, end - puts.length);
        const deleteSlice = deletes.slice(deleteStart, deleteEnd);
        await batchWriteChunk(putSlice, deleteSlice);
      }
    },

    async setRanked(key, rank, fields) {
      checkKey(key);
      const condition = expr.or(expr.attributeNotExists('rank'), expr.compare('rank', '<', rank));
      try {
        await repo.update(key, { set: { ...fields, rank } }, { condition });
        return true;
      } catch (error) {
        if (error instanceof ConditionFailedError) return false;
        throw error;
      }
    },
  };
  return repo;
}

export function createDb(client: DataClient, options: RepoOptions = {}): Db {
  const capacity = createCapacityTracker();
  const metered = withCapacity(client, capacity);
  const resolved = {
    table: options.table ?? MAIN_TABLE.name,
    clock: options.clock ?? systemClock,
    random: options.random ?? Math.random,
    sleep:
      options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
  };
  const platformRepo = createRepo(metered, resolved, isPlatformPartition, 'platform');

  const db: Db = {
    capacity,
    table: resolved.table,

    tenant(ctx: TenantContext = currentTenant()): TenantRepo {
      const repo = createRepo(
        metered,
        resolved,
        (pk) => isTenantPartition(ctx.tenantId, pk),
        'tenant',
      );
      return { ...repo, tenantId: ctx.tenantId };
    },

    platform(): PlatformRepo {
      return platformRepo;
    },

    async transactAcross(writes, ctx = currentTenant()) {
      const tenantOps = db.tenant(ctx).buildWrites(writes.tenant ?? []);
      const platformOps = platformRepo.buildWrites(writes.platform ?? []);
      await runTransaction(metered, [...tenantOps, ...platformOps]);
    },
  };
  return db;
}
