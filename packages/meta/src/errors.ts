import type { MetaErrorClass } from '@wbsaas/core';

/** The `error` object of a Graph API error response (only the fields we read). */
export interface MetaErrorBody {
  readonly message?: string | undefined;
  readonly type?: string | undefined;
  readonly code?: number | undefined;
  readonly error_subcode?: number | undefined;
  readonly error_data?: { readonly details?: string | undefined } | undefined;
}

/**
 * A Graph API call that failed. The message carries status, code and Meta's text, never the
 * access token (the Authorization header is not copied anywhere).
 */
export class MetaApiError extends Error {
  readonly status: number;
  readonly code: number | null;
  readonly subcode: number | null;
  readonly details: string | null;
  readonly classification: MetaErrorClass;
  readonly retryAfterSeconds: number | null;

  constructor(
    status: number,
    body: MetaErrorBody,
    classification: MetaErrorClass,
    retryAfterSeconds: number | null,
  ) {
    super(
      `Meta API request failed: HTTP ${status}, code=${body.code ?? 'none'}, ` +
        `type=${body.type ?? 'none'}, message=${body.message ?? 'none'}`,
    );
    this.name = 'MetaApiError';
    this.status = status;
    this.code = body.code ?? null;
    this.subcode = body.error_subcode ?? null;
    this.details = body.error_data?.details ?? null;
    this.classification = classification;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** A 2xx response whose body does not have the shape the caller expects. */
export class MetaResponseError extends Error {
  readonly path: string;

  constructor(path: string, issues: readonly string[]) {
    super(`Unexpected Meta response for ${path}: ${issues.join('; ')}`);
    this.name = 'MetaResponseError';
    this.path = path;
  }
}
