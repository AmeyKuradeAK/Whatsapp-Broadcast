// Tenant deletion registry. Every item family that lives under a tenant partition is listed here
// with the pattern a delete job must query. A test fails when an in-scope tenant entity is added
// without a registry entry, so a new family cannot be forgotten by tenant deletion.

import type { EntityType } from '../entities.ts';

export interface TenantKeyFamily {
  /** Entity types (the `t` attribute) stored under this family. */
  readonly entities: readonly EntityType[];
  /** Partition pattern. `T#<tid>` is the tenant partition; `T#<tid>#...` a sub-partition. */
  readonly partition: string;
  /** Sort key prefix (empty when the whole partition belongs to the family). */
  readonly sortPrefix: string;
}

export const TENANT_KEY_FAMILIES: readonly TenantKeyFamily[] = [
  { entities: ['tenant'], partition: 'T#<tid>', sortPrefix: 'META' },
  { entities: ['member'], partition: 'T#<tid>', sortPrefix: 'MEM#' },
  { entities: ['account'], partition: 'T#<tid>', sortPrefix: 'ACC#' },
  { entities: ['template'], partition: 'T#<tid>', sortPrefix: 'TPL#' },
  { entities: ['contact'], partition: 'T#<tid>', sortPrefix: 'C#' },
  { entities: ['bsuid_alias'], partition: 'T#<tid>', sortPrefix: 'BS#' },
  { entities: ['campaign'], partition: 'T#<tid>', sortPrefix: 'CMP#' },
  { entities: ['recipient', 'retry'], partition: 'T#<tid>#CMP#<cid>', sortPrefix: '' },
  {
    entities: ['budget_hour', 'budget_unique'],
    partition: 'T#<tid>#BUD#<portfolio>',
    sortPrefix: '',
  },
  { entities: ['dedupe'], partition: 'T#<tid>', sortPrefix: 'DD#' },
  { entities: ['suppression'], partition: 'T#<tid>', sortPrefix: 'SUP#' },
  { entities: ['notification'], partition: 'T#<tid>', sortPrefix: 'NTF#' },
  { entities: ['audit'], partition: 'T#<tid>', sortPrefix: 'AUD#' },
];

/** Entity types stored on platform partitions (USER#, ROUTE#, SESS#, LEASE#, PLATFORM, ACTIVE). */
export const PLATFORM_ENTITY_TYPES: readonly EntityType[] = [
  'tenant_listing',
  'user',
  'membership',
  'session',
  'route',
  'lease',
  'active',
  'unrouted',
];
