import { describe, expect, it } from 'vitest';
import { createDynamoDataClient, DB_REGION } from '../src/index.ts';

describe('SDK adapter (no network call is made here)', () => {
  it('pins the region to ap-south-1 and builds a client with the full storage contract', () => {
    expect(DB_REGION).toBe('ap-south-1');
    const client = createDynamoDataClient();
    for (const method of [
      'get',
      'put',
      'update',
      'delete',
      'query',
      'transact',
      'batchGet',
      'batchWrite',
    ]) {
      expect(typeof (client as unknown as Record<string, unknown>)[method]).toBe('function');
    }
  });
});
