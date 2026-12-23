// Table definition shared by the CDK stacks and the test harness. Pure constants: importing this
// file loads no AWS SDK code (package export "./schema").

export const MAIN_TABLE = {
  name: 'wbsaas-pilot-main',
  partitionKey: 'pk',
  sortKey: 'sk',
  ttlAttribute: 'ttl',
  billingMode: 'PROVISIONED',
  readCapacityUnits: 22,
  writeCapacityUnits: 22,
  tableClass: 'STANDARD',
  /** No global or local secondary index in v1 (rules section 2). */
  indexes: [],
  /** No stream (rules section 2). */
  streamEnabled: false,
  /** Point-in-time recovery stays off in the pilot (plan 4.1, open question 3). */
  pointInTimeRecovery: false,
  deletionProtection: true,
} as const;

/** The table used by the few real-AWS integration tests. Created only with the user's yes. */
export const TEST_TABLE = {
  name: 'wbsaas-test',
  partitionKey: 'pk',
  sortKey: 'sk',
  ttlAttribute: 'ttl',
  billingMode: 'PROVISIONED',
  readCapacityUnits: 3,
  writeCapacityUnits: 3,
  tableClass: 'STANDARD',
  indexes: [],
  streamEnabled: false,
  pointInTimeRecovery: false,
  deletionProtection: false,
} as const;

/** Provisioned capacity of both tables. The free tier covers 25 RCU and 25 WCU per Region. */
export const PROVISIONED_TOTAL = {
  readCapacityUnits: MAIN_TABLE.readCapacityUnits + TEST_TABLE.readCapacityUnits,
  writeCapacityUnits: MAIN_TABLE.writeCapacityUnits + TEST_TABLE.writeCapacityUnits,
} as const;

/** Shape a table needs in order to be created in a test engine. */
export interface TableSpec {
  readonly name: string;
  readonly partitionKey: string;
  readonly sortKey: string;
  readonly ttlAttribute: string;
}
