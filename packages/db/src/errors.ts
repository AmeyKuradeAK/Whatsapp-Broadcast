// Typed errors for the data layer. Messages name the operation and the rule that failed. They
// never include item contents, keys with personal data, or secrets.

export class DbError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DbError';
    this.code = code;
  }
}

/** A repository call ran with no tenant context bound (see tenantContext.ts). */
export class NoTenantContextError extends DbError {
  constructor() {
    super('NO_TENANT_CONTEXT', 'No tenant context is active for this data access');
    this.name = 'NoTenantContextError';
  }
}

/** A key does not carry the active tenant, or a tenant key was used on the platform repo. */
export class KeyScopeError extends DbError {
  constructor(scope: 'tenant' | 'platform') {
    super('KEY_SCOPE', `Key is outside the ${scope} partition space`);
    this.name = 'KeyScopeError';
  }
}

/** A key segment is empty or contains a character that would break the key layout. */
export class KeyFormatError extends DbError {
  constructor() {
    super('KEY_FORMAT', 'A key segment is malformed');
    this.name = 'KeyFormatError';
  }
}

/** A conditional write (put, update, delete) was rejected by its condition. */
export class ConditionFailedError extends DbError {
  readonly operation: string;

  constructor(operation: string) {
    super('CONDITION_FAILED', `Condition failed for ${operation}`);
    this.name = 'ConditionFailedError';
    this.operation = operation;
  }
}

/** One write in a transaction failed its condition. `index` is its position in the batch. */
export class TransactionConditionFailedError extends DbError {
  readonly index: number;

  constructor(index: number) {
    super('TRANSACTION_CONDITION_FAILED', `Transaction write ${index} failed its condition`);
    this.name = 'TransactionConditionFailedError';
    this.index = index;
  }
}

/** An item does not match its entity schema (see entities.ts). `names` lists field paths only. */
export class ItemValidationError extends DbError {
  readonly names: readonly string[];

  constructor(names: readonly string[]) {
    super('ITEM_INVALID', `Item does not match its schema: ${names.join(', ') || 'unknown type'}`);
    this.name = 'ItemValidationError';
    this.names = names;
  }
}

/** The table rejected a request for a reason that is not a condition (throttling, validation). */
export class StorageError extends DbError {
  readonly reason: string;

  constructor(reason: string) {
    super('STORAGE', `Storage rejected the request: ${reason}`);
    this.name = 'StorageError';
    this.reason = reason;
  }
}

/** True when the error is the storage engine's conditional-check failure. */
export function isConditionalCheckFailed(error: unknown): boolean {
  return error instanceof Error && error.name === 'ConditionalCheckFailedException';
}

/** Reasons of a canceled transaction, or undefined when the error is not one. */
export function transactionCancellationCodes(error: unknown): string[] | undefined {
  if (!(error instanceof Error) || error.name !== 'TransactionCanceledException') return undefined;
  const reasons = (error as Error & { CancellationReasons?: { Code?: string }[] })
    .CancellationReasons;
  return (reasons ?? []).map((reason) => reason.Code ?? 'None');
}
