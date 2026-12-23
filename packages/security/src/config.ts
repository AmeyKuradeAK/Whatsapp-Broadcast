// App-level configuration. Secrets never come from here: they are read from SSM
// through the loader below, so a config object can be logged safely.
//
// Errors name the setting, never its value.

import { type Clock, systemClock } from '@wbsaas/core';
import { z } from 'zod';

export const STAGES = ['local', 'test', 'pilot'] as const;
export type Stage = (typeof STAGES)[number];

/** SSM parameter names (SecureString unless noted). Shared by the loaders and the CDK stacks. */
export const SSM_PARAMETERS = {
  metaAppId: '/wbsaas/pilot/meta/app-id',
  metaAppSecret: '/wbsaas/pilot/meta/app-secret',
  metaVerifyToken: '/wbsaas/pilot/meta/verify-token',
  vaultMasterV1: '/wbsaas/pilot/vault/master-v1',
  proxySharedSecret: '/wbsaas/pilot/proxy/shared-secret',
  alertWebhook: '/wbsaas/pilot/ops/alert-webhook',
  /** String parameter (not secret). Platform kill switch, read through createPlatformSettings. */
  outboundEnabled: '/wbsaas/pilot/ops/outbound-enabled',
} as const;

const commaList = z.string().transform((value) =>
  value
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0),
);

const booleanFlag = z.enum(['true', 'false']).transform((value) => value === 'true');

const boundedInt = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

/** Every setting read from the environment, with its Python default. */
export const settingsSchema = z.object({
  STAGE: z.enum(STAGES).default('local'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  GRAPH_API_VERSION: z
    .string()
    .regex(/^v\d+\.\d+$/)
    .default('v27.0'),
  GRAPH_BASE_URL: z.url().default('https://graph.facebook.com'),
  ALLOW_UNSIGNED_WEBHOOKS: booleanFlag.default(false),
  DEFAULT_TEMPLATE_LANGUAGE: z
    .string()
    .regex(/^[a-z]{2,3}(_[A-Za-z]{2,4})?$/)
    .default('en_US'),
  OPT_OUT_KEYWORDS: commaList.default(['stop', 'unsubscribe', 'cancel', 'end', 'quit', 'optout']),
  BLOCK_MARKETING_TO_US_NUMBERS: booleanFlag.default(true),
  SEND_RATE_PER_SECOND: boundedInt(1, 80).default(5),
  PER_RECIPIENT_MIN_INTERVAL_SECONDS: boundedInt(0, 3600).default(6),
  DAILY_LIMIT_FALLBACK: boundedInt(1, 1_000_000).default(250),
  DAILY_LIMIT_SAFETY_MARGIN: z.coerce.number().min(0.1).max(1).default(0.8),
  SEND_WINDOW_START_HOUR: boundedInt(0, 23).default(9),
  SEND_WINDOW_END_HOUR: boundedInt(1, 24).default(21),
  SEND_WINDOW_TIMEZONE: z.string().min(1).default('Asia/Kolkata'),
  SENDING_LEASE_SECONDS: boundedInt(30, 900).default(120),
  UNKNOWN_RECONCILE_MINUTES: boundedInt(5, 1440).default(60),
  EVENT_MAX_ATTEMPTS: boundedInt(1, 20).default(8),
});

export type Settings = z.infer<typeof settingsSchema>;

/** Names of every setting. The docs test checks that each one is in .env.example and the README. */
export const SETTING_NAMES: readonly string[] = Object.keys(settingsSchema.shape);

export class ConfigError extends Error {
  readonly names: readonly string[];

  constructor(message: string, names: readonly string[]) {
    super(message);
    this.name = 'ConfigError';
    this.names = names;
  }
}

/** Parse the environment. Throws ConfigError listing the names that are invalid. */
export function loadSettings(env: Record<string, string | undefined>): Settings {
  const picked: Record<string, string | undefined> = {};
  for (const name of SETTING_NAMES) {
    const value = env[name];
    if (value !== undefined && value.trim() !== '') picked[name] = value.trim();
  }
  const parsed = settingsSchema.safeParse(picked);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))];
    throw new ConfigError(`Invalid configuration: ${names.join(', ')}`, names);
  }
  const settings = parsed.data;
  if (settings.STAGE === 'pilot' && settings.ALLOW_UNSIGNED_WEBHOOKS) {
    throw new ConfigError('ALLOW_UNSIGNED_WEBHOOKS is refused when STAGE=pilot', [
      'ALLOW_UNSIGNED_WEBHOOKS',
    ]);
  }
  if (settings.STAGE !== 'local' && !settings.GRAPH_BASE_URL.startsWith('https://')) {
    throw new ConfigError('GRAPH_BASE_URL must use https outside STAGE=local', ['GRAPH_BASE_URL']);
  }
  if (settings.SEND_WINDOW_END_HOUR <= settings.SEND_WINDOW_START_HOUR) {
    throw new ConfigError('The send window must end after it starts', [
      'SEND_WINDOW_START_HOUR',
      'SEND_WINDOW_END_HOUR',
    ]);
  }
  return settings;
}

/** Reads one SSM String or SecureString value. Resolves undefined when the parameter is absent. */
export interface ParamReader {
  get(name: string): Promise<string | undefined>;
}

export interface StartupSecrets {
  metaAppId: string;
  metaAppSecret: string;
  metaVerifyToken: string;
}

/**
 * Read the app-level Meta values at startup. Refuses to start when one is missing, and names
 * only the parameter, never its content.
 */
export async function loadStartupSecrets(reader: ParamReader): Promise<StartupSecrets> {
  const values = await Promise.all([
    reader.get(SSM_PARAMETERS.metaAppId),
    reader.get(SSM_PARAMETERS.metaAppSecret),
    reader.get(SSM_PARAMETERS.metaVerifyToken),
  ]);
  const [metaAppId, metaAppSecret, metaVerifyToken] = values;
  const missing: string[] = [];
  if (!metaAppId?.trim()) missing.push(SSM_PARAMETERS.metaAppId);
  if (!metaAppSecret?.trim()) missing.push(SSM_PARAMETERS.metaAppSecret);
  if (!metaVerifyToken?.trim()) missing.push(SSM_PARAMETERS.metaVerifyToken);
  if (missing.length > 0 || !metaAppId || !metaAppSecret || !metaVerifyToken) {
    throw new ConfigError(`Missing startup parameters: ${missing.join(', ')}`, missing);
  }
  return { metaAppId, metaAppSecret, metaVerifyToken };
}

/** Platform kill switch. Fails closed: a missing, unreadable or non-"true" value means off. */
export interface PlatformSettings {
  outboundEnabled(): Promise<boolean>;
}

export interface PlatformSettingsOptions {
  /** Reader without its own cache (ttlMs 0), because this module caches the value itself. */
  reader: ParamReader;
  /** Cache lifetime. Default 60 seconds, so a flipped switch takes effect within a minute. */
  ttlMs?: number;
  now?: Clock;
}

export function createPlatformSettings(options: PlatformSettingsOptions): PlatformSettings {
  const ttlMs = options.ttlMs ?? 60_000;
  const now = options.now ?? systemClock;
  let cached: { value: boolean; expiresAt: number } | undefined;

  return {
    async outboundEnabled(): Promise<boolean> {
      const nowMs = now().getTime();
      if (cached && cached.expiresAt > nowMs) return cached.value;
      let value = false;
      try {
        const raw = await options.reader.get(SSM_PARAMETERS.outboundEnabled);
        value = raw?.trim() === 'true';
      } catch {
        value = false;
      }
      cached = { value, expiresAt: nowMs + ttlMs };
      return value;
    },
  };
}
