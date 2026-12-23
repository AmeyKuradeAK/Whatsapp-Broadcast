// Typed Graph API client for the Cloud API. Port of legacy-python/app/services/whatsapp.py.
//
// - One call = one HTTP request. The access token comes from an injected provider on every call,
//   so a rotated token needs no restart.
// - Retries happen only when @wbsaas/core classifies the error as THROTTLE (130429, 80007,
//   131056, or HTTP 429 with an unknown code). A 5xx or a timeout is never retried here, because a
//   resent send can deliver twice.
// - A non-JSON body becomes a retryable-looking 502 error, which the classifier treats as
//   TRANSIENT (not retried inline).
// - AUTH errors (code 190 or HTTP 401) call `onAuthFailure` with ids and codes only.
// - Nothing in this file logs. Errors carry Meta's text, never the Authorization header.

import { createHmac } from 'node:crypto';
import { classifyMetaError, type MetaErrorClass } from '@wbsaas/core';
import { MetaApiError, type MetaErrorBody } from './errors.ts';
import type { MetaAccountRef } from './paths.ts';

export type TokenProvider = (ref: MetaAccountRef) => Promise<string> | string;

export interface AuthFailureEvent {
  readonly phoneNumberId: string;
  readonly wabaId: string;
  readonly status: number;
  readonly code: number | null;
}

export interface MetaClientOptions {
  /** Host only, for example https://graph.facebook.com. */
  readonly baseUrl: string;
  /** Graph version, for example v27.0. */
  readonly graphVersion: string;
  readonly tokenProvider: TokenProvider;
  /** When set, every call carries `appsecret_proof`. */
  readonly appSecret?: string;
  /** Throttle retries after the first attempt. Default 1, as in the Python client. */
  readonly maxRetries?: number;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
  /** Backoff sleep in seconds. Replaced in tests. */
  readonly sleep?: (seconds: number) => Promise<void>;
  /** Returns a number in [0, 1). Replaced in tests for deterministic backoff. */
  readonly random?: () => number;
  readonly onAuthFailure?: (event: AuthFailureEvent) => void | Promise<void>;
}

export interface GraphRequest {
  readonly method: 'GET' | 'POST' | 'DELETE';
  /** Path under the version, starting with `/`, for example `/<id>/messages`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

export interface MetaClient {
  request(ref: MetaAccountRef, call: GraphRequest): Promise<unknown>;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_BACKOFF_SECONDS = 120;

function parseBody(text: string): { readonly value: unknown } | undefined {
  if (text.length === 0) {
    return undefined;
  }
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

function parseRetryAfter(header: string | null): number | null {
  if (header === null) {
    return null;
  }
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

function extractError(parsed: unknown): MetaErrorBody {
  if (typeof parsed !== 'object' || parsed === null || !('error' in parsed)) {
    return {};
  }
  const error = (parsed as { error: unknown }).error;
  if (typeof error !== 'object' || error === null) {
    return {};
  }
  const fields = error as Record<string, unknown>;
  const dataField = fields['error_data'];
  const details =
    typeof dataField === 'object' && dataField !== null
      ? (dataField as Record<string, unknown>)['details']
      : undefined;
  return {
    message: typeof fields['message'] === 'string' ? fields['message'] : undefined,
    type: typeof fields['type'] === 'string' ? fields['type'] : undefined,
    code: typeof fields['code'] === 'number' ? fields['code'] : undefined,
    error_subcode:
      typeof fields['error_subcode'] === 'number' ? fields['error_subcode'] : undefined,
    error_data: {
      details: typeof details === 'string' ? details : undefined,
    },
  };
}

/** Exponential backoff with jitter. `Retry-After` is a lower bound, capped at two minutes. */
export function retryDelaySeconds(
  attempt: number,
  deferSeconds: number,
  retryAfter: number | null,
  random: () => number,
): number {
  const base = Math.max(deferSeconds, 1) * 2 ** attempt;
  let delay = base * (1 + random() * 0.5);
  if (retryAfter !== null) {
    delay = Math.max(delay, retryAfter);
  }
  return Math.min(delay, MAX_BACKOFF_SECONDS);
}

export function createMetaClient(options: MetaClientOptions): MetaClient {
  const fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const sleep =
    options.sleep ?? ((seconds: number) => new Promise((r) => setTimeout(r, seconds * 1000)));
  const random = options.random ?? Math.random;
  const maxRetries = options.maxRetries ?? 1;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const root = `${options.baseUrl.replace(/\/+$/, '')}/${options.graphVersion}`;

  async function notifyAuthFailure(
    ref: MetaAccountRef,
    status: number,
    classification: MetaErrorClass,
    code: number | null,
  ): Promise<void> {
    if (classification.kind !== 'AUTH' || options.onAuthFailure === undefined) {
      return;
    }
    try {
      await options.onAuthFailure({
        phoneNumberId: ref.phoneNumberId,
        wabaId: ref.wabaId,
        status,
        code,
      });
    } catch {
      // An alert that fails must not hide the Meta error the caller needs.
    }
  }

  async function request(ref: MetaAccountRef, call: GraphRequest): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
      const token = await options.tokenProvider(ref);
      const url = new URL(`${root}${call.path}`);
      for (const [key, value] of Object.entries(call.query ?? {})) {
        url.searchParams.set(key, value);
      }
      if (options.appSecret !== undefined) {
        url.searchParams.set(
          'appsecret_proof',
          createHmac('sha256', options.appSecret).update(token).digest('hex'),
        );
      }
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      const init: RequestInit = {
        method: call.method,
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      };
      if (call.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(call.body);
      }

      const response = await fetchImpl(url, init);
      const text = await response.text();
      const parsed = parseBody(text);
      if (response.ok) {
        if (parsed === undefined) {
          throw new MetaApiError(502, {}, classifyMetaError(undefined, 502), null);
        }
        return parsed.value;
      }

      const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
      let status = response.status;
      let body: MetaErrorBody = {};
      if (parsed === undefined) {
        if (status < 500 && status !== 429) {
          status = 502;
        }
      } else {
        body = extractError(parsed.value);
      }
      const classification = classifyMetaError(body.code, status, body.error_subcode);
      await notifyAuthFailure(ref, status, classification, body.code ?? null);
      if (classification.kind !== 'THROTTLE' || attempt >= maxRetries) {
        throw new MetaApiError(status, body, classification, retryAfter);
      }
      await sleep(retryDelaySeconds(attempt, classification.deferSeconds, retryAfter, random));
    }
  }

  return { request };
}
