// The storage contract the repositories use. Two implementations exist: platformDb.ts (the AWS
// SDK, the only file that imports it) and the in-memory engine in packages/testing. Both speak
// the same plain-object shapes and report consumed capacity per call.
//
// Errors follow the SDK's names (ConditionalCheckFailedException, TransactionCanceledException),
// and tenantRepo maps them to the typed errors in errors.ts.

/** One stored item. pk and sk are declared so that they can be read with dot access. */
export interface AttributeMap {
  pk?: unknown;
  sk?: unknown;
  [name: string]: unknown;
}

import type { KeyPair } from './keys.ts';

/** An expression with its placeholder maps. Built by expressions.ts. */
export interface ExpressionInput {
  readonly expression: string;
  readonly names: Readonly<Record<string, string>>;
  readonly values: Readonly<Record<string, unknown>>;
}

export interface GetInput {
  table: string;
  key: KeyPair;
  consistent: boolean;
}

export interface GetOutput {
  item?: AttributeMap;
  consumed: number;
}

export interface PutInput {
  table: string;
  item: AttributeMap;
  condition?: ExpressionInput;
}

export interface UpdateInput {
  table: string;
  key: KeyPair;
  update: ExpressionInput;
  condition?: ExpressionInput;
}

export interface DeleteInput {
  table: string;
  key: KeyPair;
  condition?: ExpressionInput;
}

export interface QueryInput {
  table: string;
  pk: string;
  /** Sort-key condition, for example begins_with. Optional. */
  sortCondition?: ExpressionInput;
  /** Filter applied after the page is read (the TTL filter lives here). */
  filter?: ExpressionInput;
  forward: boolean;
  limit?: number;
  startKey?: KeyPair;
  consistent: boolean;
}

export interface QueryOutput {
  items: AttributeMap[];
  lastKey?: KeyPair;
  consumed: number;
}

export type WriteOp =
  | { kind: 'put'; input: PutInput }
  | { kind: 'update'; input: UpdateInput }
  | { kind: 'delete'; input: DeleteInput }
  | { kind: 'check'; table: string; key: KeyPair; condition: ExpressionInput };

export interface WriteOutput {
  consumed: number;
}

export interface BatchGetInput {
  table: string;
  keys: KeyPair[];
  consistent: boolean;
}

export interface BatchGetOutput {
  items: AttributeMap[];
  unprocessed: KeyPair[];
  consumed: number;
}

export interface BatchWriteInput {
  table: string;
  puts: AttributeMap[];
  deletes: KeyPair[];
}

export interface BatchWriteOutput {
  unprocessedPuts: AttributeMap[];
  unprocessedDeletes: KeyPair[];
  consumed: number;
}

export interface DataClient {
  get(input: GetInput): Promise<GetOutput>;
  put(input: PutInput): Promise<WriteOutput>;
  update(input: UpdateInput): Promise<WriteOutput>;
  delete(input: DeleteInput): Promise<WriteOutput>;
  query(input: QueryInput): Promise<QueryOutput>;
  transact(ops: WriteOp[]): Promise<WriteOutput>;
  batchGet(input: BatchGetInput): Promise<BatchGetOutput>;
  batchWrite(input: BatchWriteInput): Promise<BatchWriteOutput>;
}
