import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAIN_TABLE, PROVISIONED_TOTAL, TEST_TABLE } from '../src/schema.ts';

describe('table definition (plan 4.1, rules section 2)', () => {
  it('main table: one table, 22 RCU and 22 WCU, Standard class, TTL on ttl, no index, no stream', () => {
    expect(MAIN_TABLE.name).toBe('wbsaas-pilot-main');
    expect(MAIN_TABLE.partitionKey).toBe('pk');
    expect(MAIN_TABLE.sortKey).toBe('sk');
    expect(MAIN_TABLE.ttlAttribute).toBe('ttl');
    expect(MAIN_TABLE.readCapacityUnits).toBe(22);
    expect(MAIN_TABLE.writeCapacityUnits).toBe(22);
    expect(MAIN_TABLE.billingMode).toBe('PROVISIONED');
    expect(MAIN_TABLE.tableClass).toBe('STANDARD');
    expect(MAIN_TABLE.indexes).toEqual([]);
    expect(MAIN_TABLE.streamEnabled).toBe(false);
    expect(MAIN_TABLE.pointInTimeRecovery).toBe(false);
  });

  it('test table is 3 and 3 and the two tables together stay inside the 25/25 free tier', () => {
    expect(TEST_TABLE.name).toBe('wbsaas-test');
    expect(TEST_TABLE.readCapacityUnits).toBe(3);
    expect(TEST_TABLE.writeCapacityUnits).toBe(3);
    expect(PROVISIONED_TOTAL).toEqual({ readCapacityUnits: 25, writeCapacityUnits: 25 });
  });

  it('the ./schema subpath loads no SDK code (it is imported by infrastructure)', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/schema.ts', import.meta.url)),
      'utf8',
    );
    expect(source).not.toMatch(/^\s*import\s/m);
  });
});
