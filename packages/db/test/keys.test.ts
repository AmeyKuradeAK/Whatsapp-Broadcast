import { describe, expect, it } from 'vitest';
import {
  epochKey,
  isPlatformPartition,
  isTenantPartition,
  KeyFormatError,
  platformKeys,
  sequenceKey,
  tenantKeys,
  tenantSubPartition,
} from '../src/index.ts';

const TID = 'K7M2Q9XW3ABC';

describe('tenant key families (plan 4.2)', () => {
  it('tenant settings, account, route-free items sit in T#<tid>', () => {
    expect(tenantKeys.meta(TID)).toEqual({ pk: `T#${TID}`, sk: 'META' });
    expect(tenantKeys.account(TID, 'A1')).toEqual({ pk: `T#${TID}`, sk: 'ACC#A1' });
    expect(tenantKeys.accountsPrefix(TID)).toEqual({ pk: `T#${TID}`, skPrefix: 'ACC#' });
  });

  it('template keys are account scoped (fixes the Python cross-account sync bug)', () => {
    expect(tenantKeys.template(TID, 'A1', 'order_update', 'en_US')).toEqual({
      pk: `T#${TID}`,
      sk: 'TPL#A1#order_update#en_US',
    });
    expect(tenantKeys.templatesPrefix(TID, 'A1')).toEqual({ pk: `T#${TID}`, skPrefix: 'TPL#A1#' });
  });

  it('contact keys use the HMAC-based contact key, never a phone number', () => {
    const ck = 'c_ABCDEFGHJKMNPQRSTVWXYZ';
    expect(tenantKeys.contact(TID, ck)).toEqual({ pk: `T#${TID}`, sk: `C#${ck}` });
    expect(tenantKeys.bsuidAlias(TID, 'US.123')).toEqual({ pk: `T#${TID}`, sk: 'BS#US.123' });
  });

  it('campaign, recipient and retry keys share one partition per campaign', () => {
    expect(tenantKeys.campaign(TID, '01ARZ3NDEKTSV4RRFFQ69G5FAV')).toEqual({
      pk: `T#${TID}`,
      sk: 'CMP#01ARZ3NDEKTSV4RRFFQ69G5FAV',
    });
    const cid = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    expect(tenantKeys.recipient(TID, cid, 7)).toEqual({
      pk: `T#${TID}#CMP#${cid}`,
      sk: 'R#00000007',
    });
    expect(tenantKeys.retry(TID, cid, 1_800_000_000, 7)).toEqual({
      pk: `T#${TID}#CMP#${cid}`,
      sk: 'Q#1800000000#00000007',
    });
    expect(tenantKeys.recipientsPrefix(TID, cid)).toEqual({
      pk: `T#${TID}#CMP#${cid}`,
      skPrefix: 'R#',
    });
  });

  it('budget buckets and unique markers share the portfolio partition', () => {
    expect(tenantKeys.budgetHour(TID, 'P1', '2026122403')).toEqual({
      pk: `T#${TID}#BUD#P1`,
      sk: 'H#2026122403',
    });
    expect(tenantKeys.budgetUnique(TID, 'P1', 'c_ABCDEFGHJKMNPQRSTVWXYZ')).toEqual({
      pk: `T#${TID}#BUD#P1`,
      sk: 'U#c_ABCDEFGHJKMNPQRSTVWXYZ',
    });
  });

  it('suppression, notification, audit and dedupe keys carry epoch seconds padded to 10 digits', () => {
    expect(tenantKeys.suppression(TID, 'c_X', 1_800_000_000).sk).toBe('SUP#c_X#1800000000');
    expect(tenantKeys.notification(TID, 5, 'ULID1').sk).toBe('NTF#0000000005#ULID1');
    expect(tenantKeys.audit(TID, 5, 'ULID1')).toEqual({
      pk: `T#${TID}`,
      sk: 'AUD#0000000005#ULID1',
    });
    expect(tenantKeys.dedupe(TID, 'abc123')).toEqual({ pk: `T#${TID}`, sk: 'DD#abc123' });
  });

  it('active-campaign discovery row uses the ACTIVE partition', () => {
    expect(tenantKeys.activeCampaign('A1', 'CMP1')).toEqual({ pk: 'ACTIVE', sk: 'A1#CMP1' });
  });
});

describe('platform key families', () => {
  it('user, membership, session, routes and lease', () => {
    expect(platformKeys.user('sub-1')).toEqual({ pk: 'USER#sub-1', sk: 'PROFILE' });
    expect(platformKeys.membership('sub-1', TID)).toEqual({ pk: 'USER#sub-1', sk: `MEM#${TID}` });
    expect(platformKeys.session('abc')).toEqual({ pk: 'SESS#abc', sk: 'SESS' });
    expect(platformKeys.routePhoneNumber('1234567890')).toEqual({
      pk: 'ROUTE#PN#1234567890',
      sk: 'ROUTE',
    });
    expect(platformKeys.routeWaba('999')).toEqual({ pk: 'ROUTE#WABA#999', sk: 'ROUTE' });
    expect(platformKeys.lease('ACC#A1')).toEqual({ pk: 'LEASE#ACC#A1', sk: 'LEASE' });
  });

  it('listing, unrouted and platform audit use the PLATFORM partition', () => {
    expect(platformKeys.tenantListing(TID)).toEqual({ pk: 'PLATFORM', sk: `TENANT#${TID}` });
    expect(platformKeys.unrouted(10, 'h1')).toEqual({ pk: 'PLATFORM', sk: 'UNR#0000000010#h1' });
    expect(platformKeys.audit(10, 'U1')).toEqual({ pk: 'PLATFORM', sk: 'AUD#0000000010#U1' });
  });
});

describe('key safety', () => {
  it('rejects a segment that could move an item into another family', () => {
    expect(() => tenantKeys.contact(TID, 'c_#X')).toThrow(KeyFormatError);
    expect(() => tenantKeys.template(TID, 'A1', 'name:bad', 'en')).toThrow(KeyFormatError);
    expect(() => tenantKeys.account(TID, '')).toThrow(KeyFormatError);
    expect(() => platformKeys.session('a b')).toThrow(KeyFormatError);
  });

  it('rejects out-of-range epoch and sequence values', () => {
    expect(() => epochKey(-1)).toThrow(KeyFormatError);
    expect(() => epochKey(1.5)).toThrow(KeyFormatError);
    expect(() => sequenceKey(10 ** 8)).toThrow(KeyFormatError);
  });

  it('tenant partition checks accept the tenant and its sub-partitions only', () => {
    expect(isTenantPartition(TID, `T#${TID}`)).toBe(true);
    expect(isTenantPartition(TID, tenantSubPartition(TID, 'CMP', 'x'))).toBe(true);
    expect(isTenantPartition(TID, 'T#OTHER0000000')).toBe(false);
    expect(isTenantPartition(TID, `T#${TID}X`)).toBe(false);
    expect(isTenantPartition(TID, 'USER#sub')).toBe(false);
  });

  it('platform partition checks accept platform families and reject tenant partitions', () => {
    expect(isPlatformPartition('PLATFORM')).toBe(true);
    expect(isPlatformPartition('ACTIVE')).toBe(true);
    expect(isPlatformPartition('ROUTE#PN#1')).toBe(true);
    expect(isPlatformPartition(`T#${TID}`)).toBe(false);
  });
});
