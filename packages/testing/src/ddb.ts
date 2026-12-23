// Test harness: one isolated in-memory table per call. Callers pass the table definition from
// packages/db/src/schema.ts (MAIN_TABLE), so this package does not depend on @wbsaas/db. A test
// file calls createTestDdb once in its setup and gets its own table, so tests never share items.
//
// The real-DynamoDB tests live in packages/db/test/aws and are skipped unless
// WBSAAS_REAL_AWS_TESTS=1 is set. This harness never talks to AWS.

import {
  createMemoryDataClient,
  type MemoryDataClient,
  type MemoryInspector,
} from './memoryDdb.ts';

export interface TestTableSpec {
  readonly name: string;
  readonly ttlAttribute?: string;
}

export interface TestDdb {
  /** Storage client to inject into packages/db (createDb). */
  readonly client: MemoryDataClient;
  readonly tableName: string;
  readonly engine: 'memory';
  /** Test-only inspection: item counts and deep snapshots for leak tests. */
  readonly inspect: MemoryInspector;
}

export interface CreateTestDdbOptions {
  table: TestTableSpec;
  now?: () => number;
}

export function createTestDdb(options: CreateTestDdbOptions): TestDdb {
  const engine = createMemoryDataClient({
    tables: [options.table],
    ...(options.now ? { now: options.now } : {}),
  });
  return {
    client: engine,
    tableName: options.table.name,
    engine: 'memory',
    inspect: engine,
  };
}
