import { type DataClient, MAIN_TABLE, type TenantContext, tenantKeys } from '@wbsaas/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  connectAccount,
  disconnectAccount,
  ForbiddenError,
  getAccountItem,
  listNotificationsFor,
  NumberAlreadyConnectedError,
  PhoneNumberChoiceRequiredError,
  TokenInvalidError,
  WabaNotAccessibleError,
} from '../../src/index.ts';
import {
  accountIdFor,
  addRole,
  connectFake,
  createHarness,
  type Harness,
  MEMBER_SUB,
  makeTenant,
  userCtx,
} from '../helpers.ts';

const TOKEN_A = 'EAAG-secret-token-AAAA-0001';
const TOKEN_B = 'EAAG-secret-token-BBBB-0002';

/** Storage guard: when `failAudit` is set, any transaction that writes an audit row fails. */
let failAudit = false;
function auditGuard(client: DataClient): DataClient {
  return new Proxy(client, {
    get(target, prop) {
      if (prop === 'transact') {
        return async (ops: Parameters<DataClient['transact']>[0]) => {
          const writesAudit = ops.some((op) => op.kind === 'put' && op.input.item['t'] === 'audit');
          if (failAudit && writesAudit) throw new Error('audit store unavailable');
          return target.transact(ops);
        };
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

let h: Harness;

beforeEach(async () => {
  failAudit = false;
  h = await createHarness({ wrapClient: auditGuard });
});

afterEach(async () => {
  await h.close();
});

async function tokenCiphertexts(): Promise<string[]> {
  return h.ddb.inspect.snapshot(MAIN_TABLE.name).map((item) => JSON.stringify(item));
}

describe('connect by paste', () => {
  it('connects one number, stores the token only as ciphertext and subscribes the app', async () => {
    const owner = await makeTenant(h);
    const connected = await connectFake(h, owner.owner, TOKEN_A);

    expect(connected).toMatchObject({
      accountId: accountIdFor(h.fake.config.phoneNumberId),
      phoneNumberId: h.fake.config.phoneNumberId,
      wabaId: h.fake.config.wabaId,
      webhookSubscribed: true,
    });
    const dump = (await tokenCiphertexts()).join('\n');
    expect(dump).not.toContain(TOKEN_A);
    expect(dump).not.toContain(Buffer.from(TOKEN_A).toString('base64'));

    const account = await getAccountItem(h.deps, owner.owner, connected.accountId);
    expect(account.tokenRef?.ciphertext).toBeTruthy();
    expect(
      await h.vault.open(
        { tenantId: owner.tid, accountId: connected.accountId },
        {
          ciphertext: account.tokenRef?.ciphertext ?? '',
          nonce: account.tokenRef?.nonce ?? '',
          keyVersion: account.tokenRef?.keyVersion ?? '',
        },
      ),
    ).toBe(TOKEN_A);
  });

  it('a ciphertext moved to another tenant fails to decrypt', async () => {
    const a = await makeTenant(h, 'Tenant A');
    const b = await makeTenant(h, 'Tenant B');
    const connected = await connectFake(h, a.owner, TOKEN_A);
    const account = await getAccountItem(h.deps, a.owner, connected.accountId);
    const sealed = {
      ciphertext: account.tokenRef?.ciphertext ?? '',
      nonce: account.tokenRef?.nonce ?? '',
      keyVersion: account.tokenRef?.keyVersion ?? '',
    };
    await expect(
      h.vault.open({ tenantId: b.tid, accountId: connected.accountId }, sealed),
    ).rejects.toMatchObject({
      code: 'DECRYPT_FAILED',
    });
    await expect(
      h.vault.open({ tenantId: a.tid, accountId: connected.accountId }, sealed),
    ).resolves.toBe(TOKEN_A);
  });

  it('two tenants claiming the same number at once: exactly one wins and the loser writes nothing', async () => {
    const a = await makeTenant(h, 'Tenant A');
    const b = await makeTenant(h, 'Tenant B');
    const results = await Promise.allSettled([
      connectFake(h, a.owner, TOKEN_A),
      connectFake(h, b.owner, TOKEN_B),
    ]);
    const winners = results.filter((r) => r.status === 'fulfilled');
    const losers = results.filter((r) => r.status === 'rejected');
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]).toMatchObject({ reason: expect.any(NumberAlreadyConnectedError) });

    const winnerTid = results[0]?.status === 'fulfilled' ? a.tid : b.tid;
    const loserTid = winnerTid === a.tid ? b.tid : a.tid;
    const accountId = accountIdFor(h.fake.config.phoneNumberId);
    expect(
      await h.db.tenant(userCtx(loserTid, 'x')).get(tenantKeys.account(loserTid, accountId)),
    ).toBeUndefined();
    expect(
      await h.db.tenant(userCtx(winnerTid, 'x')).get(tenantKeys.account(winnerTid, accountId)),
    ).toBeDefined();
  });

  it('the same tenant may reconnect its number and the token is replaced', async () => {
    const owner = await makeTenant(h);
    await connectFake(h, owner.owner, TOKEN_A);
    const again = await connectFake(h, owner.owner, TOKEN_B);
    const account = await getAccountItem(h.deps, owner.owner, again.accountId);
    const opened = await h.vault.open(
      { tenantId: owner.tid, accountId: again.accountId },
      {
        ciphertext: account.tokenRef?.ciphertext ?? '',
        nonce: account.tokenRef?.nonce ?? '',
        keyVersion: account.tokenRef?.keyVersion ?? '',
      },
    );
    expect(opened).toBe(TOKEN_B);
  });

  it('a disconnected number can be claimed by another tenant', async () => {
    const a = await makeTenant(h, 'Tenant A');
    const b = await makeTenant(h, 'Tenant B');
    const connected = await connectFake(h, a.owner, TOKEN_A);
    await disconnectAccount(h.deps, a.owner, connected.accountId);
    await expect(connectFake(h, b.owner, TOKEN_B)).resolves.toMatchObject({
      webhookSubscribed: true,
    });
  });

  it('a rejected token returns TOKEN_INVALID and writes nothing', async () => {
    const owner = await makeTenant(h);
    h.fake.expectToken('a-different-token');
    await expect(connectFake(h, owner.owner, TOKEN_A)).rejects.toBeInstanceOf(TokenInvalidError);
    expect(await tokenCiphertexts()).not.toContainEqual(expect.stringContaining(TOKEN_A));
    expect(
      await h.deps.db.tenant(owner.owner).query(`T#${owner.tid}`, { skPrefix: 'ACC#' }),
    ).toEqual({ items: [] });
  });

  it('a WABA Meta does not return for this token is WABA_NOT_ACCESSIBLE', async () => {
    const owner = await makeTenant(h);
    h.fake.queueResponse('phone_numbers', {
      status: 400,
      json: {
        error: { message: 'Unsupported get request', type: 'GraphMethodException', code: 100 },
      },
    });
    await expect(connectFake(h, owner.owner, TOKEN_A)).rejects.toBeInstanceOf(
      WabaNotAccessibleError,
    );
  });

  it('with several numbers and no choice, returns the masked choices; the chosen number then connects', async () => {
    const owner = await makeTenant(h);
    const two = {
      data: [
        {
          id: '111122223333',
          display_phone_number: '+91 98765 43210',
          verified_name: 'Kitchen North',
          quality_rating: 'GREEN',
          whatsapp_business_manager_messaging_limit: 'TIER_1K',
        },
        {
          id: '444455556666',
          display_phone_number: '+91 98000 11122',
          verified_name: 'Kitchen South',
          quality_rating: 'YELLOW',
          whatsapp_business_manager_messaging_limit: 'TIER_250',
        },
      ],
    };
    h.fake.queueResponse('phone_numbers', { status: 200, json: two });
    const choice = await connectFake(h, owner.owner, TOKEN_A).catch((error: unknown) => error);
    expect(choice).toBeInstanceOf(PhoneNumberChoiceRequiredError);
    const shown = JSON.stringify((choice as PhoneNumberChoiceRequiredError).choices);
    expect(shown).not.toContain('98765 43210');
    expect(shown).toContain('3210');

    h.fake.queueResponse('phone_numbers', { status: 200, json: two });
    const picked = await connectAccount(
      h.deps,
      owner.owner,
      { wabaId: h.fake.config.wabaId, accessToken: TOKEN_A, phoneNumberId: '444455556666' },
      h.graph,
    );
    expect(picked).toMatchObject({
      phoneNumberId: '444455556666',
      qualityRating: 'YELLOW',
      messagingLimit: 'TIER_250',
    });
  });

  it('a failed subscribe keeps the account connected, marks it unsubscribed and notifies the owner', async () => {
    const owner = await makeTenant(h);
    h.fake.queueResponse('subscribed_apps_post', {
      status: 400,
      json: { error: { message: 'Permission denied', type: 'OAuthException', code: 200 } },
    });
    const connected = await connectFake(h, owner.owner, TOKEN_A);
    expect(connected.webhookSubscribed).toBe(false);
    const account = await getAccountItem(h.deps, owner.owner, connected.accountId);
    expect(account).toMatchObject({ status: 'connected', webhookSubscribed: false });
    const notes = await listNotificationsFor(h.deps, owner.owner);
    expect(notes.map((n) => n.kind)).toEqual(['webhook_subscribe_failed']);
  });

  it('an audit write that fails aborts the connect: no account and no route', async () => {
    const owner = await makeTenant(h);
    failAudit = true;
    await expect(connectFake(h, owner.owner, TOKEN_A)).rejects.toThrow('audit store unavailable');
    failAudit = false;
    expect(
      await h.deps.db.tenant(owner.owner).query(`T#${owner.tid}`, { skPrefix: 'ACC#' }),
    ).toEqual({ items: [] });
    await expect(connectFake(h, owner.owner, TOKEN_A)).resolves.toBeDefined();
  });

  it('a member cannot connect or disconnect', async () => {
    const owner = await makeTenant(h);
    const connected = await connectFake(h, owner.owner, TOKEN_A);
    const member = await addRole(h, owner.tid, MEMBER_SUB, 'member');
    await expect(connectFake(h, member, TOKEN_B)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(disconnectAccount(h.deps, member, connected.accountId)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('refuses a tenant actor that is not a user', async () => {
    const owner = await makeTenant(h);
    const worker: TenantContext = { ...owner.owner, actor: { kind: 'worker', id: 'worker-1' } };
    await expect(connectFake(h, worker, TOKEN_A)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('a bad WABA id or an empty token is refused before any call', async () => {
    const owner = await makeTenant(h);
    await expect(
      connectAccount(h.deps, owner.owner, { wabaId: 'abc', accessToken: TOKEN_A }, h.graph),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      connectAccount(
        h.deps,
        owner.owner,
        { wabaId: h.fake.config.wabaId, accessToken: '   ' },
        h.graph,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(h.fake.requests()).toHaveLength(0);
  });
});

describe('connect is audited', () => {
  it('writes an account.connect row with no token in it', async () => {
    const owner = await makeTenant(h);
    await connectFake(h, owner.owner, TOKEN_A);
    const rows = h.ddb.inspect.snapshot(MAIN_TABLE.name).filter((item) => item['t'] === 'audit');
    expect(rows.map((row) => row['action'])).toContain('account.connect');
    expect(JSON.stringify(rows)).not.toContain(TOKEN_A);
  });
});
