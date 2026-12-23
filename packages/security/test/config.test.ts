// Port of legacy-python/tests/test_config.py: defaults, startup validation and pilot refusals.
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  createPlatformSettings,
  loadSettings,
  loadStartupSecrets,
  type ParamReader,
  SETTING_NAMES,
  SSM_PARAMETERS,
} from '../src/index.ts';

function fakeReader(values: Record<string, string | undefined>): ParamReader & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async get(name: string) {
      calls.push(name);
      return values[name];
    },
  };
}

describe('loadSettings defaults', () => {
  it('loads with an empty environment (zero tenants is valid)', () => {
    const settings = loadSettings({});
    expect(settings.STAGE).toBe('local');
    expect(settings.ALLOW_UNSIGNED_WEBHOOKS).toBe(false);
  });

  it('keeps the Python defaults for sending and secure settings', () => {
    const s = loadSettings({});
    expect(s.GRAPH_API_VERSION).toBe('v27.0');
    expect(s.GRAPH_BASE_URL).toBe('https://graph.facebook.com');
    expect(s.DEFAULT_TEMPLATE_LANGUAGE).toBe('en_US');
    expect(s.OPT_OUT_KEYWORDS).toEqual(['stop', 'unsubscribe', 'cancel', 'end', 'quit', 'optout']);
    expect(s.BLOCK_MARKETING_TO_US_NUMBERS).toBe(true);
    expect(s.SEND_RATE_PER_SECOND).toBe(5);
    expect(s.PER_RECIPIENT_MIN_INTERVAL_SECONDS).toBe(6);
    expect(s.DAILY_LIMIT_FALLBACK).toBe(250);
    expect(s.DAILY_LIMIT_SAFETY_MARGIN).toBe(0.8);
    expect(s.SEND_WINDOW_START_HOUR).toBe(9);
    expect(s.SEND_WINDOW_END_HOUR).toBe(21);
    expect(s.SEND_WINDOW_TIMEZONE).toBe('Asia/Kolkata');
    expect(s.SENDING_LEASE_SECONDS).toBe(120);
    expect(s.UNKNOWN_RECONCILE_MINUTES).toBe(60);
    expect(s.EVENT_MAX_ATTEMPTS).toBe(8);
    expect(s.LOG_LEVEL).toBe('info');
  });

  it('reads values from the environment and trims them', () => {
    const s = loadSettings({ SEND_RATE_PER_SECOND: ' 7 ', OPT_OUT_KEYWORDS: 'Stop, Halt ' });
    expect(s.SEND_RATE_PER_SECOND).toBe(7);
    expect(s.OPT_OUT_KEYWORDS).toEqual(['stop', 'halt']);
  });

  it('does not expose a platform kill switch in the environment', () => {
    expect(SETTING_NAMES).not.toContain('OUTBOUND_ENABLED');
    expect(SETTING_NAMES).not.toContain('MAX_MESSAGE_LENGTH');
  });
});

describe('loadSettings validation', () => {
  it('names the invalid setting and never its value', () => {
    let caught: unknown;
    try {
      loadSettings({ SEND_RATE_PER_SECOND: 'fast-secret-looking-value' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    const error = caught as ConfigError;
    expect(error.names).toEqual(['SEND_RATE_PER_SECOND']);
    expect(error.message).toContain('SEND_RATE_PER_SECOND');
    expect(error.message).not.toContain('fast-secret-looking-value');
  });

  it('rejects a malformed Graph version', () => {
    expect(() => loadSettings({ GRAPH_API_VERSION: '27' })).toThrow(ConfigError);
  });

  it('rejects an empty send window', () => {
    expect(() => loadSettings({ SEND_WINDOW_START_HOUR: '21', SEND_WINDOW_END_HOUR: '9' })).toThrow(
      /send window/,
    );
  });

  it('refuses unsigned webhooks when STAGE=pilot', () => {
    expect(() => loadSettings({ STAGE: 'pilot', ALLOW_UNSIGNED_WEBHOOKS: 'true' })).toThrow(
      /refused when STAGE=pilot/,
    );
  });

  it('allows unsigned webhooks only in local stages', () => {
    expect(
      loadSettings({ STAGE: 'local', ALLOW_UNSIGNED_WEBHOOKS: 'true' }).ALLOW_UNSIGNED_WEBHOOKS,
    ).toBe(true);
  });

  it('requires https for the Graph base URL outside STAGE=local', () => {
    expect(() =>
      loadSettings({ STAGE: 'test', GRAPH_BASE_URL: 'http://graph.example.test' }),
    ).toThrow(/https/);
    expect(
      loadSettings({ STAGE: 'local', GRAPH_BASE_URL: 'http://127.0.0.1:4010' }).GRAPH_BASE_URL,
    ).toBe('http://127.0.0.1:4010');
  });
});

describe('loadStartupSecrets', () => {
  it('reads the three Meta values from SSM', async () => {
    const reader = fakeReader({
      [SSM_PARAMETERS.metaAppId]: '1234567890',
      [SSM_PARAMETERS.metaAppSecret]: 'app-secret-value',
      [SSM_PARAMETERS.metaVerifyToken]: 'verify-token-value',
    });
    const secrets = await loadStartupSecrets(reader);
    expect(secrets).toEqual({
      metaAppId: '1234567890',
      metaAppSecret: 'app-secret-value',
      metaVerifyToken: 'verify-token-value',
    });
  });

  it.each([SSM_PARAMETERS.metaAppId, SSM_PARAMETERS.metaAppSecret, SSM_PARAMETERS.metaVerifyToken])(
    'refuses to start when %s is missing, naming only the parameter',
    async (missingName) => {
      const values: Record<string, string> = {
        [SSM_PARAMETERS.metaAppId]: '1',
        [SSM_PARAMETERS.metaAppSecret]: 'x',
        [SSM_PARAMETERS.metaVerifyToken]: 'y',
      };
      delete values[missingName];
      await expect(loadStartupSecrets(fakeReader(values))).rejects.toThrow(missingName);
    },
  );
});

describe('createPlatformSettings (kill switch)', () => {
  it('is off when the parameter is absent (fail closed)', async () => {
    const settings = createPlatformSettings({ reader: fakeReader({}) });
    expect(await settings.outboundEnabled()).toBe(false);
  });

  it('is on only for the exact string true', async () => {
    const on = createPlatformSettings({
      reader: fakeReader({ [SSM_PARAMETERS.outboundEnabled]: 'true' }),
    });
    const notExact = createPlatformSettings({
      reader: fakeReader({ [SSM_PARAMETERS.outboundEnabled]: 'yes' }),
    });
    expect(await on.outboundEnabled()).toBe(true);
    expect(await notExact.outboundEnabled()).toBe(false);
  });

  it('is off when the reader throws', async () => {
    const broken: ParamReader = {
      async get() {
        throw new Error('network');
      },
    };
    expect(await createPlatformSettings({ reader: broken }).outboundEnabled()).toBe(false);
  });

  it('caches for 60 seconds and then picks up a flipped value', async () => {
    let nowMs = 0;
    let value = 'false';
    const reader: ParamReader = {
      async get() {
        return value;
      },
    };
    const settings = createPlatformSettings({
      reader,
      now: () => new Date(nowMs),
    });
    expect(await settings.outboundEnabled()).toBe(false);
    value = 'true';
    nowMs += 59_000;
    expect(await settings.outboundEnabled()).toBe(false);
    nowMs += 1_000;
    expect(await settings.outboundEnabled()).toBe(true);
  });
});
