// Port of test_optout.py and test_suppression.py: exact-match keywords, one confirmation, the
// user_preferences stops and resumes, and category-aware suppression. Plus the two-tenant STOP case.

import type { UserPreference } from '@wbsaas/meta';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_OPT_OUT_KEYWORDS,
  findContactByPhone,
  getTenantItem,
  handleInboundKeyword,
  handleUserPreferences,
  isOptOutKeyword,
  isSuppressed,
  listSuppressionLog,
  normalizeKeywordText,
  optOutKeywordsFor,
  recordOptIn,
  setMarketingBlock,
  suppressContact,
  upsertContact,
} from '../src/index.ts';
import { createHarness, type Harness, makeTenant, type TenantFixture } from './helpers.ts';

const PHONE = '+919876543210';
const OTHER_PHONE = '+919876543211';

let h: Harness;
let owner: TenantFixture;

beforeEach(async () => {
  h = await createHarness();
  owner = await makeTenant(h, 'Indian Kitchen');
});

afterEach(async () => {
  await h.close();
});

async function optedInContact(fx: TenantFixture, phone = PHONE): Promise<string> {
  const { contactKey } = await upsertContact(h.deps, fx.owner, { phoneE164: phone, name: 'Asha' });
  await recordOptIn(h.deps, fx.owner, contactKey, {
    source: 'web form',
    consentText: 'I agree',
    consentAt: '2026-12-20T10:00:00.000Z',
    categories: ['marketing', 'utility'],
  });
  return contactKey;
}

describe('keywords (exact match)', () => {
  const keywords = new Set(DEFAULT_OPT_OUT_KEYWORDS.map(normalizeKeywordText));

  it.each(['STOP', ' stop ', 'Stop!', 'stop.', 'S T O P'.replace(/ /g, ''), 'Unsubscribe'])(
    'matches %j',
    (text) => {
      expect(isOptOutKeyword(text, keywords)).toBe(true);
    },
  );

  it.each(['stop talking nonsense', 'please stop', 'stopping', ''])('does not match %j', (text) => {
    expect(isOptOutKeyword(text, keywords)).toBe(false);
  });

  it('a tenant list can add words but the platform minimum always stays', async () => {
    await h.db
      .tenant(owner.owner)
      .update({ pk: `T#${owner.tid}`, sk: 'META' }, { set: { optOutKeywords: ['bye'] } });
    const tenant = await getTenantItem(h.deps, owner.owner);
    const set = optOutKeywordsFor(tenant);
    expect(set.has('stop')).toBe(true);
    expect(set.has('bye')).toBe(true);
    expect(set.has('unsubscribe')).toBe(false);
  });
});

describe('STOP keyword', () => {
  it('suppresses every category and sends exactly one confirmation', async () => {
    await optedInContact(owner);
    let sent = 0;
    const send = async () => {
      sent += 1;
    };
    expect(
      await handleInboundKeyword(h.deps, owner.owner, {
        phoneE164: PHONE,
        text: 'STOP',
        sendConfirmation: send,
      }),
    ).toBe('confirmed');
    expect(
      await handleInboundKeyword(h.deps, owner.owner, {
        phoneE164: PHONE,
        text: 'stop',
        sendConfirmation: send,
      }),
    ).toBe('already_confirmed');
    expect(sent).toBe(1);

    const contact = await findContactByPhone(h.deps, owner.owner, PHONE);
    expect(contact?.optIn.status).toBe('opted_out');
    expect(isSuppressed(contact!, 'utility')).toBe(true);
    expect(isSuppressed(contact!, 'marketing')).toBe(true);
  });

  it('a failed confirmation releases the claim, so the next delivery sends it once', async () => {
    await optedInContact(owner);
    let attempts = 0;
    const flaky = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('send failed');
    };
    await expect(
      handleInboundKeyword(h.deps, owner.owner, {
        phoneE164: PHONE,
        text: 'STOP',
        sendConfirmation: flaky,
      }),
    ).rejects.toThrow('send failed');
    expect(
      await handleInboundKeyword(h.deps, owner.owner, {
        phoneE164: PHONE,
        text: 'STOP',
        sendConfirmation: flaky,
      }),
    ).toBe('confirmed');
    expect(attempts).toBe(2);
  });

  it('a STOP from a sender with no contact is ignored: no error and no new contact', async () => {
    const outcome = await handleInboundKeyword(h.deps, owner.owner, {
      phoneE164: OTHER_PHONE,
      text: 'STOP',
      sendConfirmation: async () => {
        throw new Error('must not send');
      },
    });
    expect(outcome).toBe('unknown_sender');
    expect(await findContactByPhone(h.deps, owner.owner, OTHER_PHONE)).toBeUndefined();
  });

  it('a sentence that contains STOP is not an opt-out', async () => {
    await optedInContact(owner);
    expect(
      await handleInboundKeyword(h.deps, owner.owner, {
        phoneE164: PHONE,
        text: 'stop talking nonsense',
        sendConfirmation: async () => {},
      }),
    ).toBe('not_keyword');
    expect((await findContactByPhone(h.deps, owner.owner, PHONE))?.optIn.status).toBe('opted_in');
  });

  it('STOP in tenant A leaves the same phone in tenant B unchanged', async () => {
    const other = await makeTenant(h, 'Other shop');
    await optedInContact(owner);
    await optedInContact(other);
    await handleInboundKeyword(h.deps, owner.owner, {
      phoneE164: PHONE,
      text: 'STOP',
      sendConfirmation: async () => {},
    });

    const inOther = await findContactByPhone(h.deps, other.owner, PHONE);
    expect(inOther?.optIn.status).toBe('opted_in');
    expect(inOther?.optOut).toBeNull();
    expect(await listSuppressionLog(h.deps, other.owner)).toEqual([]);
  });
});

describe('user_preferences (marketing only)', () => {
  const pref = (value: 'stop' | 'resume', seconds: number, wa = '919876543210'): UserPreference =>
    ({
      wa_id: wa,
      detail: 'x',
      category: 'marketing_messages',
      value,
      timestamp: seconds,
    }) as unknown as UserPreference;

  it('a stop blocks marketing only, and a resume restores it', async () => {
    await optedInContact(owner);
    await handleUserPreferences(h.deps, owner.owner, [pref('stop', 1_800_000_000)]);
    const stopped = await findContactByPhone(h.deps, owner.owner, PHONE);
    expect(isSuppressed(stopped!, 'marketing')).toBe(true);
    expect(isSuppressed(stopped!, 'utility')).toBe(false);

    await handleUserPreferences(h.deps, owner.owner, [pref('resume', 1_800_000_100)]);
    const resumed = await findContactByPhone(h.deps, owner.owner, PHONE);
    expect(isSuppressed(resumed!, 'marketing')).toBe(false);
    expect(resumed?.optIn.categories).toContain('marketing');
  });

  it('a replayed or out-of-order event changes nothing', async () => {
    await optedInContact(owner);
    await handleUserPreferences(h.deps, owner.owner, [pref('stop', 1_800_000_200)]);
    await handleUserPreferences(h.deps, owner.owner, [pref('resume', 1_800_000_100)]);
    const contact = await findContactByPhone(h.deps, owner.owner, PHONE);
    expect(isSuppressed(contact!, 'marketing')).toBe(true);
  });

  it('a resume does not lift a keyword STOP', async () => {
    await optedInContact(owner);
    await handleInboundKeyword(h.deps, owner.owner, {
      phoneE164: PHONE,
      text: 'STOP',
      sendConfirmation: async () => {},
    });
    await handleUserPreferences(h.deps, owner.owner, [pref('resume', 1_800_000_500)]);
    expect(isSuppressed((await findContactByPhone(h.deps, owner.owner, PHONE))!, 'utility')).toBe(
      true,
    );
  });

  it('a stop for an unknown phone records the contact; a BSUID-only preference creates nothing', async () => {
    await handleUserPreferences(h.deps, owner.owner, [pref('stop', 1_800_000_000, '919800000001')]);
    const created = await findContactByPhone(h.deps, owner.owner, '+919800000001');
    expect(created?.optOut?.scope).toBe('marketing');

    await handleUserPreferences(h.deps, owner.owner, [
      {
        user_id: 'US.only-bsuid',
        category: 'marketing_messages',
        value: 'stop',
        timestamp: 1_800_000_000,
      } as unknown as UserPreference,
    ]);
    expect(await findContactByPhone(h.deps, owner.owner, PHONE)).toBeUndefined();
  });

  it('other categories and values are ignored', async () => {
    await optedInContact(owner);
    await handleUserPreferences(h.deps, owner.owner, [
      {
        wa_id: '919876543210',
        category: 'other',
        value: 'stop',
        timestamp: 1_800_000_000,
      } as unknown as UserPreference,
    ]);
    expect(isSuppressed((await findContactByPhone(h.deps, owner.owner, PHONE))!, 'marketing')).toBe(
      false,
    );
  });
});

describe('suppression log and marketing block', () => {
  it('a suppression writes one log row for its tenant and nothing for another', async () => {
    const key = await optedInContact(owner);
    const other = await makeTenant(h, 'Other shop');
    expect(
      await suppressContact(h.deps, owner.owner, key, {
        reason: 'user_opt_out',
        scope: 'all',
        source: 'keyword',
      }),
    ).toBe(true);
    expect(await listSuppressionLog(h.deps, owner.owner)).toHaveLength(1);
    expect(await listSuppressionLog(h.deps, other.owner)).toEqual([]);
  });

  it('a suppression for a missing contact returns false', async () => {
    expect(
      await suppressContact(h.deps, owner.owner, 'c_ABCDEFGHJKMNPQRSTVWXYZ', {
        reason: 'x',
        scope: 'all',
        source: 'keyword',
      }),
    ).toBe(false);
  });

  it('a marketing block applies until its time and not after', async () => {
    const key = await optedInContact(owner);
    expect(await setMarketingBlock(h.deps, owner.owner, key, '2027-01-01T00:00:00.000Z')).toBe(
      true,
    );
    const contact = await findContactByPhone(h.deps, owner.owner, PHONE);
    expect(isSuppressed(contact!, 'marketing', new Date('2026-12-30T00:00:00Z'))).toBe(true);
    expect(isSuppressed(contact!, 'marketing', new Date('2027-01-02T00:00:00Z'))).toBe(false);
    expect(isSuppressed(contact!, 'utility', new Date('2026-12-30T00:00:00Z'))).toBe(false);
  });

  it('setting a block on a missing contact returns false', async () => {
    expect(
      await setMarketingBlock(
        h.deps,
        owner.owner,
        'c_ABCDEFGHJKMNPQRSTVWXYZ',
        '2027-01-01T00:00:00.000Z',
      ),
    ).toBe(false);
  });

  it('refuses an unknown suppression scope', async () => {
    const key = await optedInContact(owner);
    await expect(
      suppressContact(h.deps, owner.owner, key, {
        reason: 'x',
        scope: 'everything' as 'all',
        source: 'keyword',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
