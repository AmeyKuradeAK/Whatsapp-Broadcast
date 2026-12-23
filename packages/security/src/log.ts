// Structured JSON logger. Every line carries the tenant, account and request ids bound with
// withLogContext (AsyncLocalStorage). Tokens, secrets, message text and phone numbers are
// redacted before a line is written, so a caller cannot log them by mistake.

import { AsyncLocalStorage } from 'node:async_hooks';
import { type Clock, maskPhone, systemClock } from '@wbsaas/core';

export interface LogContext {
  tenantId?: string;
  accountId?: string;
  requestId?: string;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export const REDACTED = '[REDACTED]';

const contextStore = new AsyncLocalStorage<LogContext>();

/** Run `fn` with the given ids on every log line it writes, including async work it starts. */
export function withLogContext<T>(context: LogContext, fn: () => T): T {
  return contextStore.run({ ...contextStore.getStore(), ...context }, fn);
}

export function currentLogContext(): LogContext {
  return contextStore.getStore() ?? {};
}

/** Field names whose values are always removed. */
const SECRET_KEY =
  /token|secret|password|authorization|cookie|csrf|ciphertext|nonce|signature|session|api[-_]?key|credential/i;
/** Field names that carry message or template text. */
const MESSAGE_KEY = /^(text|body|caption|message|messagetext|content|header|footer)$/i;
/** Field names that carry a phone number (Meta ids such as phoneNumberId are not phone numbers). */
const PHONE_KEY = /phone|msisdn|e164/i;
const META_ID_KEY = /id$/i;

const ACCESS_TOKEN_VALUE = /EAA[A-Za-z0-9]{20,}/g;
const PHONE_VALUE = /\+\d{8,15}\b/g;
const MAX_DEPTH = 6;

/** Redact one string: access tokens are removed, E.164-looking numbers are masked. */
export function redactString(value: string): string {
  return value
    .replace(ACCESS_TOKEN_VALUE, REDACTED)
    .replace(PHONE_VALUE, (match) => maskPhone(match));
}

/** Deep redaction for any value that is about to be logged. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return '[TRUNCATED]';
  if (typeof value === 'string') return redactString(value);
  if (value instanceof Error) return { name: value.name, message: redactString(value.message) };
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_KEY.test(key) || MESSAGE_KEY.test(key)) {
        out[key] = REDACTED;
      } else if (PHONE_KEY.test(key) && !META_ID_KEY.test(key) && typeof item === 'string') {
        out[key] = maskPhone(item);
      } else {
        out[key] = redact(item, depth + 1);
      }
    }
    return out;
  }
  return value;
}

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface LoggerOptions {
  level?: LogLevel;
  /** Receives one JSON line per record. Defaults to stdout. */
  sink?: (line: string) => void;
  now?: Clock;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const threshold = RANK[options.level ?? 'info'];
  const sink = options.sink ?? ((line: string) => process.stdout.write(`${line}\n`));
  const now = options.now ?? systemClock;

  function emit(level: LogLevel, message: string, fields: Record<string, unknown> = {}): void {
    if (RANK[level] < threshold) return;
    const record = {
      time: now().toISOString(),
      level,
      msg: redactString(message),
      ...(redact(fields) as Record<string, unknown>),
      ...(redact(currentLogContext()) as Record<string, unknown>),
    };
    sink(JSON.stringify(record));
  }

  return {
    debug: (message, fields) => emit('debug', message, fields),
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
  };
}
