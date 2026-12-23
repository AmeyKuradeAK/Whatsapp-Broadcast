// Shared setup for the service tests: an isolated in-memory table, a manual clock, a real vault
// (test key source), a fake Meta server on an ephemeral port, and small helpers for tenants,
// members and connected accounts.
import { createManualClock, type ManualClock } from '@wbsaas/core';
import {
  type Actor,
  createDb,
  type DataClient,
  type Db,
  MAIN_TABLE,
  type TenantContext,
  tenantContext,
} from '@wbsaas/db';
import { createFakeMeta, type FakeMeta } from '@wbsaas/fake-meta';
import { createVault, LocalDevKeyProvider, type Vault } from '@wbsaas/security';
import { createTestDdb, type TestDdb } from '@wbsaas/testing';
import {
  addMember,
  type ConnectedAccount,
  connectAccount,
  createTenant,
  type GraphSettings,
  type Role,
  type ServiceDeps,
} from '../src/index.ts';

export const START = new Date('2026-12-24T03:30:00.000Z');
export const OPERATOR: Actor = { kind: 'system', id: 'operator' };
export const OWNER_SUB = 'owner-sub-0001';
export const MEMBER_SUB = 'member-sub-0001';

export interface Harness {
  readonly ddb: TestDdb;
  readonly clock: ManualClock;
  readonly db: Db;
  readonly vault: Vault;
  readonly deps: ServiceDeps;
  readonly fake: FakeMeta;
  readonly graph: GraphSettings;
  /** Every sleep the services asked for (pacing), in milliseconds. */
  readonly sleeps: number[];
  close(): Promise<void>;
}

export interface HarnessOptions {
  /** Wraps the storage client, for failure injection. */
  readonly wrapClient?: (client: DataClient) => DataClient;
}

export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const clock = createManualClock(START);
  const ddb = createTestDdb({
    table: { name: MAIN_TABLE.name, ttlAttribute: MAIN_TABLE.ttlAttribute },
    now: () => clock.now().getTime(),
  });
  const storage = options.wrapClient ? options.wrapClient(ddb.client) : ddb.client;
  const sleeps: number[] = [];
  const db = createDb(storage, {
    clock: clock.now,
    random: () => 0.5,
    sleep: async () => {},
  });
  const vault = createVault(new LocalDevKeyProvider('test'));
  const deps: ServiceDeps = {
    db,
    vault,
    clock: clock.now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  };
  const fake = await createFakeMeta({ displayPhoneNumber: '15550783881' });
  const graph: GraphSettings = {
    baseUrl: fake.baseUrl,
    graphVersion: 'v27.0',
    maxRetries: 0,
    timeoutMs: 5000,
    sleep: async () => {},
  };
  return {
    ddb,
    clock,
    db,
    vault,
    deps,
    fake,
    graph,
    sleeps,
    close: () => fake.close(),
  };
}

export interface TenantFixture {
  readonly tid: string;
  readonly owner: TenantContext;
}

/** Creates a tenant with one owner. Returns the owner's context. */
export async function makeTenant(h: Harness, name = 'Demo Kitchen'): Promise<TenantFixture> {
  const { tenantId } = await createTenant(h.deps, OPERATOR, {
    name,
    country: 'IN',
    defaultCountryCode: '+91',
    timezone: 'Asia/Kolkata',
  });
  await addMember(h.deps, OPERATOR, {
    tenantId,
    sub: OWNER_SUB,
    email: 'owner@example.com',
    name: 'Owner',
    role: 'owner',
  });
  return { tid: tenantId, owner: userCtx(tenantId, OWNER_SUB) };
}

export function userCtx(tid: string, sub: string): TenantContext {
  return tenantContext({ tenantId: tid, actor: { kind: 'user', id: sub } });
}

export async function addRole(
  h: Harness,
  tid: string,
  sub: string,
  role: Role,
): Promise<TenantContext> {
  await addMember(h.deps, OPERATOR, {
    tenantId: tid,
    sub,
    email: `${sub}@example.com`,
    name: 'Team member',
    role,
  });
  return userCtx(tid, sub);
}

/** Connects the fake account's WABA and phone number for a tenant owner. */
export async function connectFake(
  h: Harness,
  owner: TenantContext,
  token = 'EAAG-test-token-A',
): Promise<ConnectedAccount> {
  return connectAccount(
    h.deps,
    owner,
    { wabaId: h.fake.config.wabaId, accessToken: token },
    h.graph,
  );
}

/** The account id the connect flow derives from a phone number id. */
export function accountIdFor(phoneNumberId: string): string {
  return `acc_${phoneNumberId}`;
}
