// Key builders for every in-scope key family (plan 4.2). Pure functions: they take ids and return
// {pk, sk}. Tenant families take the tenant id explicitly; tenantRepo binds it to the active
// tenant context so services never type a tenant id by hand.
//
// Segments are checked against SEGMENT so a '#' or ':' inside an id can never move an item into
// another partition or family.

import { KeyFormatError } from './errors.ts';

export interface KeyPair {
  pk: string;
  sk: string;
}

/** A key prefix for a Query (partition plus sort key prefix). */
export interface KeyPrefix {
  pk: string;
  skPrefix: string;
}

const SEGMENT = /^[A-Za-z0-9_.-]{1,512}$/;
/** Lease scopes are ACC#<account> or JOB#<name>; the '#' is part of the scope, not a separator error. */
const LEASE_SCOPE = /^(?:ACC|JOB)#[A-Za-z0-9_.-]{1,512}$/;
const TIMESTAMP_DIGITS = 10;
const SEQUENCE_DIGITS = 8;
const MAX_EPOCH = 10 ** TIMESTAMP_DIGITS - 1;
const MAX_SEQUENCE = 10 ** SEQUENCE_DIGITS - 1;

/** Checks one key segment and returns it. Throws KeyFormatError otherwise. */
export function segment(value: string): string {
  if (!SEGMENT.test(value)) throw new KeyFormatError();
  return value;
}

/** Zero-padded epoch seconds (10 digits), so keys sort by time as strings. */
export function epochKey(epochSeconds: number): string {
  if (!Number.isInteger(epochSeconds) || epochSeconds < 0 || epochSeconds > MAX_EPOCH) {
    throw new KeyFormatError();
  }
  return String(epochSeconds).padStart(TIMESTAMP_DIGITS, '0');
}

/** Zero-padded sequence number (8 digits). */
export function sequenceKey(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 0 || sequence > MAX_SEQUENCE) {
    throw new KeyFormatError();
  }
  return String(sequence).padStart(SEQUENCE_DIGITS, '0');
}

/** The partition of one tenant: "T#<tid>". */
export function tenantPartition(tenantId: string): string {
  return `T#${segment(tenantId)}`;
}

/** A tenant-scoped sub-partition: "T#<tid>#<scope>" (campaign recipients, budgets, history). */
export function tenantSubPartition(tenantId: string, ...scope: string[]): string {
  return [tenantPartition(tenantId), ...scope.map(segment)].join('#');
}

export const tenantKeys = {
  /** Tenant settings: T#<tid> / META. */
  meta: (tid: string): KeyPair => ({ pk: tenantPartition(tid), sk: 'META' }),
  /** Member list row (duplicate of the membership, written in the same transaction): T#<tid> / MEM#<sub>. */
  member: (tid: string, sub: string): KeyPair => ({
    pk: tenantPartition(tid),
    sk: `MEM#${segment(sub)}`,
  }),
  /** WhatsApp account: T#<tid> / ACC#<accId>. One item per phone number. */
  account: (tid: string, accId: string): KeyPair => ({
    pk: tenantPartition(tid),
    sk: `ACC#${segment(accId)}`,
  }),
  accountsPrefix: (tid: string): KeyPrefix => ({ pk: tenantPartition(tid), skPrefix: 'ACC#' }),
  /** Template: T#<tid> / TPL#<accId>#<name>#<lang>. Account scoped. */
  template: (tid: string, accId: string, name: string, language: string): KeyPair => ({
    pk: tenantPartition(tid),
    sk: `TPL#${segment(accId)}#${segment(name)}#${segment(language)}`,
  }),
  templatesPrefix: (tid: string, accId: string): KeyPrefix => ({
    pk: tenantPartition(tid),
    skPrefix: `TPL#${segment(accId)}#`,
  }),
  /** Contact: T#<tid> / C#<contactKey>. The key is HMAC based, never the phone number. */
  contact: (tid: string, contactKey: string): KeyPair => ({
    pk: tenantPartition(tid),
    sk: `C#${segment(contactKey)}`,
  }),
  contactsPrefix: (tid: string): KeyPrefix => ({ pk: tenantPartition(tid), skPrefix: 'C#' }),
  /** BSUID alias: T#<tid> / BS#<bsuid>, points at the contact key. */
  bsuidAlias: (tid: string, bsuid: string): KeyPair => ({
    pk: tenantPartition(tid),
    sk: `BS#${segment(bsuid)}`,
  }),
  /** Campaign: T#<tid> / CMP#<ulid>. */
  campaign: (tid: string, campaignId: string): KeyPair => ({
    pk: tenantPartition(tid),
    sk: `CMP#${segment(campaignId)}`,
  }),
  campaignsPrefix: (tid: string): KeyPrefix => ({ pk: tenantPartition(tid), skPrefix: 'CMP#' }),
  /** Recipient: T#<tid>#CMP#<cid> / R#<seq8>. One partition per campaign. */
  recipient: (tid: string, campaignId: string, seq: number): KeyPair => ({
    pk: tenantSubPartition(tid, 'CMP', campaignId),
    sk: `R#${sequenceKey(seq)}`,
  }),
  recipientsPrefix: (tid: string, campaignId: string): KeyPrefix => ({
    pk: tenantSubPartition(tid, 'CMP', campaignId),
    skPrefix: 'R#',
  }),
  /** Retry queue item (sparse): T#<tid>#CMP#<cid> / Q#<epoch10>#<seq8>. */
  retry: (tid: string, campaignId: string, dueEpoch: number, seq: number): KeyPair => ({
    pk: tenantSubPartition(tid, 'CMP', campaignId),
    sk: `Q#${epochKey(dueEpoch)}#${sequenceKey(seq)}`,
  }),
  /** Dedupe marker for handlers that are not naturally idempotent: T#<tid> / DD#<hash>. */
  dedupe: (tid: string, eventHash: string): KeyPair => ({
    pk: tenantPartition(tid),
    sk: `DD#${segment(eventHash)}`,
  }),
  /** Suppression log row: T#<tid> / SUP#<contactKey>#<epoch10>. */
  suppression: (tid: string, contactKey: string, epoch: number): KeyPair => ({
    pk: tenantPartition(tid),
    sk: `SUP#${segment(contactKey)}#${epochKey(epoch)}`,
  }),
  suppressionsPrefix: (tid: string): KeyPrefix => ({ pk: tenantPartition(tid), skPrefix: 'SUP#' }),
  /** Dashboard notification: T#<tid> / NTF#<epoch10>#<ulid>. */
  notification: (tid: string, epoch: number, ulid: string): KeyPair => ({
    pk: tenantPartition(tid),
    sk: `NTF#${epochKey(epoch)}#${segment(ulid)}`,
  }),
  notificationsPrefix: (tid: string): KeyPrefix => ({ pk: tenantPartition(tid), skPrefix: 'NTF#' }),
  /** Audit row: T#<tid> / AUD#<epoch10>#<ulid>. Platform audit uses platformKeys.audit. */
  audit: (tid: string, epoch: number, ulid: string): KeyPair => ({
    pk: tenantPartition(tid),
    sk: `AUD#${epochKey(epoch)}#${segment(ulid)}`,
  }),
  /** Hourly unique-recipient budget bucket: T#<tid>#BUD#<portfolio> / H#<yyyymmddhh>. */
  budgetHour: (tid: string, portfolioId: string, hourKey: string): KeyPair => ({
    pk: tenantSubPartition(tid, 'BUD', portfolioId),
    sk: `H#${segment(hourKey)}`,
  }),
  budgetBucketsPrefix: (tid: string, portfolioId: string): KeyPrefix => ({
    pk: tenantSubPartition(tid, 'BUD', portfolioId),
    skPrefix: 'H#',
  }),
  /** Unique-recipient marker: T#<tid>#BUD#<portfolio> / U#<contactKey>. */
  budgetUnique: (tid: string, portfolioId: string, contactKey: string): KeyPair => ({
    pk: tenantSubPartition(tid, 'BUD', portfolioId),
    sk: `U#${segment(contactKey)}`,
  }),
  /** Worker discovery row for an active campaign: ACTIVE / <accId>#<cid>. Platform-wide pk. */
  activeCampaign: (accId: string, campaignId: string): KeyPair => ({
    pk: 'ACTIVE',
    sk: `${segment(accId)}#${segment(campaignId)}`,
  }),
};

export const platformKeys = {
  /** Platform user profile: USER#<sub> / PROFILE. */
  user: (sub: string): KeyPair => ({ pk: `USER#${segment(sub)}`, sk: 'PROFILE' }),
  /** Membership of one user in one tenant: USER#<sub> / MEM#<tid>. */
  membership: (sub: string, tid: string): KeyPair => ({
    pk: `USER#${segment(sub)}`,
    sk: `MEM#${segment(tid)}`,
  }),
  membershipsPrefix: (sub: string): KeyPrefix => ({ pk: `USER#${segment(sub)}`, skPrefix: 'MEM#' }),
  /** Server-side session: SESS#<id> / SESS. */
  session: (sessionId: string): KeyPair => ({ pk: `SESS#${segment(sessionId)}`, sk: 'SESS' }),
  /** Route by Meta phone number id: ROUTE#PN#<phoneNumberId> / ROUTE. Conditional put, unique. */
  routePhoneNumber: (phoneNumberId: string): KeyPair => ({
    pk: `ROUTE#PN#${segment(phoneNumberId)}`,
    sk: 'ROUTE',
  }),
  /** Route by WhatsApp Business account id: ROUTE#WABA#<wabaId> / ROUTE. */
  routeWaba: (wabaId: string): KeyPair => ({ pk: `ROUTE#WABA#${segment(wabaId)}`, sk: 'ROUTE' }),
  /** Lease for one account or job: LEASE#<scope> / LEASE. Scope is e.g. ACC#<id> or JOB#<name>. */
  lease: (scope: string): KeyPair => {
    if (!LEASE_SCOPE.test(scope)) throw new KeyFormatError();
    return { pk: `LEASE#${scope}`, sk: 'LEASE' };
  },
  /** Platform listing row for admin screens: PLATFORM / TENANT#<tid>. */
  tenantListing: (tid: string): KeyPair => ({ pk: 'PLATFORM', sk: `TENANT#${segment(tid)}` }),
  /** Unrouted webhook entry (quarantine): PLATFORM / UNR#<epoch10>#<hash>. */
  unrouted: (epoch: number, hash: string): KeyPair => ({
    pk: 'PLATFORM',
    sk: `UNR#${epochKey(epoch)}#${segment(hash)}`,
  }),
  /** Platform-level audit row: PLATFORM / AUD#<epoch10>#<ulid>. */
  audit: (epoch: number, ulid: string): KeyPair => ({
    pk: 'PLATFORM',
    sk: `AUD#${epochKey(epoch)}#${segment(ulid)}`,
  }),
};

/** Partition prefixes that only the platform repo may use. Tenant partitions start with "T#". */
export const PLATFORM_PARTITION_PREFIXES = ['USER#', 'SESS#', 'ROUTE#', 'LEASE#'] as const;
export const PLATFORM_PARTITIONS = ['PLATFORM', 'ACTIVE'] as const;

export function isPlatformPartition(pk: string): boolean {
  return (
    (PLATFORM_PARTITIONS as readonly string[]).includes(pk) ||
    PLATFORM_PARTITION_PREFIXES.some((prefix) => pk.startsWith(prefix))
  );
}

/** True when `pk` is the tenant's own partition or one of its sub-partitions. */
export function isTenantPartition(tenantId: string, pk: string): boolean {
  const base = tenantPartition(tenantId);
  return pk === base || pk.startsWith(`${base}#`);
}
