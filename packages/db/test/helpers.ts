// Shared setup for the db tests: an isolated in-memory table, a manual clock and a repository.
import { createManualClock, type ManualClock } from '@wbsaas/core';
import { createTestDdb, type TestDdb } from '@wbsaas/testing';
import {
  createDb,
  type DataClient,
  type Db,
  MAIN_TABLE,
  type TenantContext,
  tenantContext,
} from '../src/index.ts';

export const TID = 'K7M2Q9XW3ABC';
export const OTHER_TID = 'Z9Z9Z9Z9Z9Z9';
export const START = new Date('2026-12-24T03:30:00.000Z');
export const CONTACT_KEY = 'c_ABCDEFGHJKMNPQRSTVWXYZ';
export const CAMPAIGN_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

export interface Fixture {
  ddb: TestDdb;
  clock: ManualClock;
  db: Db;
  sleeps: number[];
}

export function setup(client?: (engine: TestDdb) => DataClient): Fixture {
  const clock = createManualClock(START);
  const ddb = createTestDdb({
    table: { name: MAIN_TABLE.name, ttlAttribute: MAIN_TABLE.ttlAttribute },
    now: () => clock.now().getTime(),
  });
  const sleeps: number[] = [];
  const db = createDb(client ? client(ddb) : ddb.client, {
    clock: clock.now,
    random: () => 0.5,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { ddb, clock, db, sleeps };
}

export function ctx(tenantId: string = TID): TenantContext {
  return tenantContext({ tenantId, actor: { kind: 'system', id: 'test' } });
}

export function tenantMeta(tenantId: string = TID) {
  return {
    pk: `T#${tenantId}`,
    sk: 'META',
    v: 1,
    t: 'tenant',
    name: 'Demo tenant',
    status: 'active',
    country: 'IN',
    defaultCountryCode: '+91',
    timezone: 'Asia/Kolkata',
    pepper: { ciphertext: 'c2VhbGVk', nonce: 'bm9uY2U=', keyVersion: 'v1' },
    sendingEnabled: false,
    createdAt: '2026-12-24T03:30:00.000Z',
  };
}

export function contactItem(tenantId: string = TID, contactKey: string = CONTACT_KEY) {
  return {
    pk: `T#${tenantId}`,
    sk: `C#${contactKey}`,
    v: 1,
    t: 'contact',
    phoneE164: '+919876543210',
    tags: [],
    optIn: { status: 'none', source: 'csv', at: '2026-12-24T03:30:00.000Z', categories: [] },
    optOut: null,
    createdAt: '2026-12-24T03:30:00.000Z',
  };
}

export function recipientItem(tenantId: string = TID, seq = 1) {
  return {
    pk: `T#${tenantId}#CMP#${CAMPAIGN_ID}`,
    sk: `R#${String(seq).padStart(8, '0')}`,
    v: 1,
    t: 'recipient',
    contactKey: CONTACT_KEY,
    state: 'queued',
    attempts: 0,
    errors: [],
  };
}
