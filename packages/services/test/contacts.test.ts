// Port of the Python contact cases (test_contacts.py): upsert by phone and BSUID, opt-in evidence,
// CSV import with per-row reasons and an attestation record. Plus the two-tenant independence case.

import { createDb, type DataClient, MAIN_TABLE, tenantKeys } from '@wbsaas/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  contactKeyFor,
  findContactByPhone,
  InvalidInputError,
  importContacts,
  listContacts,
  recordOptIn,
  upsertContact,
} from '../src/index.ts';
import {
  addRole,
  createHarness,
  type Harness,
  MEMBER_SUB,
  makeTenant,
  type TenantFixture,
} from './helpers.ts';

const PHONE = '+919876543210';
const ROW_OK =
  '+919876543210,Asha,web form,I agree to offers,2026-12-20T10:00:00Z,marketing,form-17';
const HEADER =
  'phone,name,opt_in_source,opt_in_consent_text,opt_in_timestamp,categories,evidence_ref';

let h: Harness;
let owner: TenantFixture;

beforeEach(async () => {
  h = await createHarness();
  owner = await makeTenant(h, 'Indian Kitchen');
});

afterEach(async () => {
  await h.close();
});

function csv(...rows: string[]): string {
  return [HEADER, ...rows].join('\n');
}

describe('upsert by phone and BSUID', () => {
  it('creates a contact, finds it by phone again and does not duplicate it', async () => {
    const first = await upsertContact(h.deps, owner.owner, { phoneE164: PHONE, name: 'Asha' });
    const second = await upsertContact(h.deps, owner.owner, { phoneE164: PHONE });
    expect(first.created).toBe(true);
    expect(second).toMatchObject({ contactKey: first.contactKey, created: false });
    expect(first.contactKey).toMatch(/^c_[A-Za-z0-9]{22}$/);
    expect(first.contactKey).not.toContain('9876543210');
    expect(await findContactByPhone(h.deps, owner.owner, PHONE)).toMatchObject({ name: 'Asha' });
  });

  it('writes a BSUID alias when a BSUID is seen with a phone number', async () => {
    const { contactKey } = await upsertContact(h.deps, owner.owner, {
      phoneE164: PHONE,
      bsuid: 'US.abc123',
    });
    const alias = await h.db.tenant(owner.owner).get(tenantKeys.bsuidAlias(owner.tid, 'US.abc123'));
    expect(alias).toMatchObject({ contactKey });
  });

  it('refuses a phone number that is not E.164', async () => {
    await expect(
      upsertContact(h.deps, owner.owner, { phoneE164: '98765 43210' }),
    ).rejects.toBeInstanceOf(InvalidInputError);
  });

  it('the same phone number in two tenants gives two unrelated contacts', async () => {
    const other = await makeTenant(h, 'Other shop');
    const a = await contactKeyFor(h.deps, owner.owner, PHONE);
    const b = await contactKeyFor(h.deps, other.owner, PHONE);
    expect(a).not.toBe(b);
    await upsertContact(h.deps, owner.owner, { phoneE164: PHONE });
    expect(await findContactByPhone(h.deps, other.owner, PHONE)).toBeUndefined();
  });
});

describe('opt-in evidence', () => {
  it('stores the evidence and merges categories', async () => {
    const { contactKey } = await upsertContact(h.deps, owner.owner, { phoneE164: PHONE });
    const stored = await recordOptIn(h.deps, owner.owner, contactKey, {
      source: 'web form',
      consentText: 'I agree',
      consentAt: '2026-12-20T10:00:00.000Z',
      categories: ['marketing'],
      evidenceRef: 'form-1',
    });
    expect(stored).toBe(true);
    const contact = await findContactByPhone(h.deps, owner.owner, PHONE);
    expect(contact?.optIn).toMatchObject({
      status: 'opted_in',
      source: 'web form',
      categories: ['marketing'],
      evidenceRef: 'form-1',
    });
  });

  it('returns false for a missing contact and needs at least one valid category', async () => {
    expect(
      await recordOptIn(h.deps, owner.owner, 'c_ABCDEFGHJKMNPQRSTVWXYZ', {
        source: 's',
        consentText: 't',
        consentAt: '2026-12-20T10:00:00.000Z',
        categories: ['marketing'],
      }),
    ).toBe(false);
    const { contactKey } = await upsertContact(h.deps, owner.owner, { phoneE164: PHONE });
    await expect(
      recordOptIn(h.deps, owner.owner, contactKey, {
        source: 's',
        consentText: 't',
        consentAt: '2026-12-20T10:00:00.000Z',
        categories: [],
      }),
    ).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe('CSV import (consent evidence)', () => {
  it('accepts good rows, reports each bad row with a reason, and writes an attestation row', async () => {
    const result = await importContacts(
      h.deps,
      owner.owner,
      csv(
        ROW_OK,
        '+919876543211,Ravi,web form,,2026-12-20T10:00:00Z,marketing,',
        'not-a-phone,Meera,web form,text,2026-12-20T10:00:00Z,utility,',
        '+919876543212,=cmd(),web form,text,2026-12-20T10:00:00Z,utility,',
      ),
      { attested: true },
    );
    expect(result.accepted).toBe(1);
    expect(result.rejected).toEqual([
      { row: 3, reason: 'MISSING_CONSENT_EVIDENCE' },
      { row: 4, reason: 'INVALID_PHONE' },
      { row: 5, reason: 'FORMULA_CELL', column: 'name' },
    ]);
    expect(await findContactByPhone(h.deps, owner.owner, PHONE)).toBeDefined();
    expect(await findContactByPhone(h.deps, owner.owner, '+919876543211')).toBeUndefined();

    const audit = h.ddb.inspect
      .snapshot(MAIN_TABLE.name)
      .find((item) => item['action'] === 'contacts.import');
    expect(audit).toMatchObject({ actor: 'owner-sub-0001', details: { accepted: 1, rejected: 3 } });
    expect(JSON.stringify(audit)).toMatch(/"fileSha256":"[0-9a-f]{64}"/);
  });

  it('refuses to import without the attestation box', async () => {
    await expect(
      importContacts(h.deps, owner.owner, csv(ROW_OK), { attested: false }),
    ).rejects.toBeInstanceOf(InvalidInputError);
    expect(await findContactByPhone(h.deps, owner.owner, PHONE)).toBeUndefined();
  });

  it('an attestation write that fails aborts the import before any contact is written', async () => {
    let failing = true;
    const wrapped = new Proxy(h.ddb.client, {
      get(target, prop) {
        if (prop === 'transact') {
          return async (ops: Parameters<DataClient['transact']>[0]) => {
            if (failing && ops.some((op) => op.kind === 'put' && op.input.item['t'] === 'audit')) {
              throw new Error('audit store unavailable');
            }
            return target.transact(ops);
          };
        }
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    const deps = {
      ...h.deps,
      db: createDb(wrapped, { clock: h.clock.now, sleep: async () => {} }),
    };
    await expect(
      importContacts(deps, owner.owner, csv(ROW_OK), { attested: true }),
    ).rejects.toThrow('audit store unavailable');
    failing = false;
    expect(await findContactByPhone(deps, owner.owner, PHONE)).toBeUndefined();
  });

  it('uses the tenant default country code for national numbers', async () => {
    const result = await importContacts(
      h.deps,
      owner.owner,
      csv('98765 43210,Asha,web form,text,2026-12-20T10:00:00Z,utility,'),
      { attested: true },
    );
    expect(result.accepted).toBe(1);
    expect(await findContactByPhone(h.deps, owner.owner, PHONE)).toBeDefined();
  });

  it('paces writes to ten rows per second', async () => {
    const rows = Array.from(
      { length: 12 },
      (_, i) =>
        `+9198765432${String(10 + i)},Name ${i},web form,text,2026-12-20T10:00:00Z,utility,`,
    );
    const result = await importContacts(h.deps, owner.owner, csv(...rows), { attested: true });
    expect(result.accepted).toBe(12);
    expect(h.sleeps).toEqual([1000]);
  });

  it('a member may import; a user with no membership may not', async () => {
    await addRole(h, owner.tid, MEMBER_SUB, 'member');
    await expect(
      importContacts(
        h.deps,
        { ...owner.owner, actor: { kind: 'user', id: MEMBER_SUB } },
        csv(ROW_OK),
        { attested: true },
      ),
    ).resolves.toMatchObject({ accepted: 1 });
    await expect(
      importContacts(
        h.deps,
        { ...owner.owner, actor: { kind: 'user', id: 'stranger' } },
        csv(ROW_OK),
        { attested: true },
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('listing', () => {
  it('pages contacts and filters by opt-in status on each page', async () => {
    const a = await upsertContact(h.deps, owner.owner, { phoneE164: PHONE });
    await recordOptIn(h.deps, owner.owner, a.contactKey, {
      source: 's',
      consentText: 't',
      consentAt: '2026-12-20T10:00:00.000Z',
      categories: ['utility'],
    });
    await upsertContact(h.deps, owner.owner, { phoneE164: '+919876543211' });
    const opted = await listContacts(h.deps, owner.owner, { filter: { optIn: 'opted_in' } });
    expect(opted.items.map((c) => c.phoneE164)).toEqual([PHONE]);
    const all = await listContacts(h.deps, owner.owner, { limit: 1 });
    expect(all.items).toHaveLength(1);
    expect(all.lastKey).toBeDefined();
  });
});
