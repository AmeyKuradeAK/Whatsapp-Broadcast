// The AWS SDK adapter for the DataClient contract. This is the only file in the repository that
// imports DynamoDB SDK clients (tools/repo-checks enforces it). Repositories above it map SDK
// error names to typed errors; this file only translates request and response shapes.
//
// The region is fixed to ap-south-1 and never read from the environment (rules section 1).

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchGetCommand,
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type {
  AttributeMap,
  BatchGetInput,
  BatchGetOutput,
  BatchWriteInput,
  BatchWriteOutput,
  DataClient,
  DeleteInput,
  ExpressionInput,
  GetInput,
  GetOutput,
  PutInput,
  QueryInput,
  QueryOutput,
  UpdateInput,
  WriteOp,
  WriteOutput,
} from './dataClient.ts';
import type { KeyPair } from './keys.ts';

export const DB_REGION = 'ap-south-1';
const PARTITION_NAME = '#pk';
const PARTITION_VALUE = ':pkValue';

type CapacityReport =
  { CapacityUnits?: number | undefined } | { CapacityUnits?: number | undefined }[] | undefined;

function units(report: CapacityReport): number {
  if (Array.isArray(report))
    return report.reduce((sum, part) => sum + (part.CapacityUnits ?? 0), 0);
  return report?.CapacityUnits ?? 0;
}

/** Expression fields for an SDK command. Empty name or value maps are omitted (the SDK rejects them). */
function exprFields(input?: ExpressionInput): {
  ConditionExpression?: string;
  ExpressionAttributeNames?: Record<string, string>;
  ExpressionAttributeValues?: Record<string, unknown>;
} {
  if (!input) return {};
  const fields: {
    ConditionExpression?: string;
    ExpressionAttributeNames?: Record<string, string>;
    ExpressionAttributeValues?: Record<string, unknown>;
  } = { ConditionExpression: input.expression };
  if (Object.keys(input.names).length > 0) fields.ExpressionAttributeNames = { ...input.names };
  if (Object.keys(input.values).length > 0) fields.ExpressionAttributeValues = { ...input.values };
  return fields;
}

function updateFields(update: ExpressionInput) {
  const fields: {
    UpdateExpression: string;
    ExpressionAttributeNames?: Record<string, string>;
    ExpressionAttributeValues?: Record<string, unknown>;
  } = { UpdateExpression: update.expression };
  if (Object.keys(update.names).length > 0) fields.ExpressionAttributeNames = { ...update.names };
  if (Object.keys(update.values).length > 0)
    fields.ExpressionAttributeValues = { ...update.values };
  return fields;
}

function keyOf(raw: unknown): KeyPair {
  const key = raw as { pk: unknown; sk: unknown };
  return { pk: String(key.pk), sk: String(key.sk) };
}

function toKey(key: KeyPair): { pk: string; sk: string } {
  return { pk: key.pk, sk: key.sk };
}

/** Build the real DataClient. Each call creates one SDK client; callers keep the result. */
export function createDynamoDataClient(): DataClient {
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region: DB_REGION }), {
    marshallOptions: { removeUndefinedValues: true },
  });

  const writeOutput = (consumed: CapacityReport): WriteOutput => ({ consumed: units(consumed) });

  return {
    async get(input: GetInput): Promise<GetOutput> {
      const out = await doc.send(
        new GetCommand({
          TableName: input.table,
          Key: toKey(input.key),
          ConsistentRead: input.consistent,
          ReturnConsumedCapacity: 'TOTAL',
        }),
      );
      const item = out.Item as AttributeMap | undefined;
      return item === undefined
        ? { consumed: units(out.ConsumedCapacity) }
        : { item, consumed: units(out.ConsumedCapacity) };
    },

    async put(input: PutInput): Promise<WriteOutput> {
      const out = await doc.send(
        new PutCommand({
          TableName: input.table,
          Item: input.item,
          ReturnConsumedCapacity: 'TOTAL',
          ...exprFields(input.condition),
        }),
      );
      return writeOutput(out.ConsumedCapacity);
    },

    async update(input: UpdateInput): Promise<WriteOutput> {
      const out = await doc.send(
        new UpdateCommand({
          TableName: input.table,
          Key: toKey(input.key),
          ReturnConsumedCapacity: 'TOTAL',
          ...updateFields(input.update),
          ...exprFields(input.condition),
        }),
      );
      return writeOutput(out.ConsumedCapacity);
    },

    async delete(input: DeleteInput): Promise<WriteOutput> {
      const out = await doc.send(
        new DeleteCommand({
          TableName: input.table,
          Key: toKey(input.key),
          ReturnConsumedCapacity: 'TOTAL',
          ...exprFields(input.condition),
        }),
      );
      return writeOutput(out.ConsumedCapacity);
    },

    async query(input: QueryInput): Promise<QueryOutput> {
      const names: Record<string, string> = { [PARTITION_NAME]: 'pk' };
      const values: Record<string, unknown> = { [PARTITION_VALUE]: input.pk };
      let keyCondition = `${PARTITION_NAME} = ${PARTITION_VALUE}`;
      if (input.sortCondition) {
        Object.assign(names, input.sortCondition.names);
        Object.assign(values, input.sortCondition.values);
        keyCondition += ` AND (${input.sortCondition.expression})`;
      }
      if (input.filter) {
        Object.assign(names, input.filter.names);
        Object.assign(values, input.filter.values);
      }
      const out = await doc.send(
        new QueryCommand({
          TableName: input.table,
          KeyConditionExpression: keyCondition,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
          ...(input.filter ? { FilterExpression: input.filter.expression } : {}),
          ScanIndexForward: input.forward,
          ConsistentRead: input.consistent,
          ReturnConsumedCapacity: 'TOTAL',
          ...(input.limit === undefined ? {} : { Limit: input.limit }),
          ...(input.startKey ? { ExclusiveStartKey: toKey(input.startKey) } : {}),
        }),
      );
      const lastKey = out.LastEvaluatedKey as KeyPair | undefined;
      return {
        items: (out.Items ?? []) as AttributeMap[],
        ...(lastKey ? { lastKey: { pk: lastKey.pk, sk: lastKey.sk } } : {}),
        consumed: units(out.ConsumedCapacity),
      };
    },

    async transact(ops: WriteOp[]): Promise<WriteOutput> {
      const items = ops.map((op) => {
        switch (op.kind) {
          case 'put':
            return {
              Put: {
                TableName: op.input.table,
                Item: op.input.item,
                ...exprFields(op.input.condition),
              },
            };
          case 'update':
            return {
              Update: {
                TableName: op.input.table,
                Key: toKey(op.input.key),
                ...updateFields(op.input.update),
                ...exprFields(op.input.condition),
              },
            };
          case 'delete':
            return {
              Delete: {
                TableName: op.input.table,
                Key: toKey(op.input.key),
                ...exprFields(op.input.condition),
              },
            };
          default:
            return {
              ConditionCheck: {
                TableName: op.table,
                Key: toKey(op.key),
                ConditionExpression: op.condition.expression,
                ...(Object.keys(op.condition.names).length > 0
                  ? { ExpressionAttributeNames: { ...op.condition.names } }
                  : {}),
                ...(Object.keys(op.condition.values).length > 0
                  ? { ExpressionAttributeValues: { ...op.condition.values } }
                  : {}),
              },
            };
        }
      });
      const out = await doc.send(
        new TransactWriteCommand({ TransactItems: items, ReturnConsumedCapacity: 'TOTAL' }),
      );
      return writeOutput(out.ConsumedCapacity);
    },

    async batchGet(input: BatchGetInput): Promise<BatchGetOutput> {
      const out = await doc.send(
        new BatchGetCommand({
          RequestItems: {
            [input.table]: {
              Keys: input.keys.map(toKey),
              ConsistentRead: input.consistent,
            },
          },
          ReturnConsumedCapacity: 'TOTAL',
        }),
      );
      const keys = out.UnprocessedKeys?.[input.table]?.Keys ?? [];
      return {
        items: (out.Responses?.[input.table] ?? []) as AttributeMap[],
        unprocessed: keys.map(keyOf),
        consumed: units(out.ConsumedCapacity),
      };
    },

    async batchWrite(input: BatchWriteInput): Promise<BatchWriteOutput> {
      const requests = [
        ...input.puts.map((item) => ({ PutRequest: { Item: item } })),
        ...input.deletes.map((key) => ({ DeleteRequest: { Key: toKey(key) } })),
      ];
      const out = await doc.send(
        new BatchWriteCommand({
          RequestItems: { [input.table]: requests },
          ReturnConsumedCapacity: 'TOTAL',
        }),
      );
      const leftover = out.UnprocessedItems?.[input.table] ?? [];
      return {
        unprocessedPuts: leftover.flatMap((request) =>
          request.PutRequest?.Item ? [request.PutRequest.Item as AttributeMap] : [],
        ),
        unprocessedDeletes: leftover.flatMap((request) =>
          request.DeleteRequest?.Key ? [keyOf(request.DeleteRequest.Key)] : [],
        ),
        consumed: units(out.ConsumedCapacity),
      };
    },
  };
}
