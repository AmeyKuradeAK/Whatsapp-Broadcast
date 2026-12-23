import { describe, expect, it } from 'vitest';
import { createLogger, REDACTED, redact, redactString, withLogContext } from '../src/index.ts';

// Built at run time so the file holds no literal token-shaped value.
const FAKE_TOKEN = `EAA${'a'.repeat(40)}`;
const FIXED_NOW = new Date('2026-12-24T03:30:00.000Z');

function capture() {
  const lines: string[] = [];
  const logger = createLogger({
    sink: (line) => lines.push(line),
    now: () => FIXED_NOW,
  });
  return {
    lines,
    logger,
    parsed: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe('redactString', () => {
  it('removes an access-token-shaped value', () => {
    expect(redactString(`token is ${FAKE_TOKEN} here`)).toBe(`token is ${REDACTED} here`);
  });

  it('masks an E.164 number but keeps the last four digits', () => {
    expect(redactString('sent to +919876543210')).toBe('sent to +********3210');
  });

  it('leaves ordinary text alone', () => {
    expect(redactString('template promo_offer ok')).toBe('template promo_offer ok');
  });
});

describe('redact (deep)', () => {
  it('removes fields named like secrets, whatever the value', () => {
    expect(
      redact({ appSecret: 'x', accessToken: 'y', cookie: 'z', sessionId: 'w', csrf: 'v' }),
    ).toEqual({
      appSecret: REDACTED,
      accessToken: REDACTED,
      cookie: REDACTED,
      sessionId: REDACTED,
      csrf: REDACTED,
    });
  });

  it('removes message text and template bodies', () => {
    expect(redact({ text: 'hello', body: 'promo', messageText: 'x', caption: 'c' })).toEqual({
      text: REDACTED,
      body: REDACTED,
      messageText: REDACTED,
      caption: REDACTED,
    });
  });

  it('masks phone-number fields but not Meta ids', () => {
    expect(redact({ phone: '+919876543210', phoneNumberId: '123456789012345' })).toEqual({
      phone: '+********3210',
      phoneNumberId: '123456789012345',
    });
  });

  it('keeps counts, ids and states readable', () => {
    const input = { tenantId: 'AAAAAAAAAAAA', count: 3, state: 'sent', nested: { ok: true } };
    expect(redact(input)).toEqual(input);
  });

  it('reduces an Error to its name and redacted message', () => {
    expect(redact(new Error(`bad ${FAKE_TOKEN}`))).toEqual({
      name: 'Error',
      message: `bad ${REDACTED}`,
    });
  });

  it('stops at a bounded depth', () => {
    let deep: Record<string, unknown> = { leaf: 'x' };
    for (let i = 0; i < 10; i += 1) deep = { next: deep };
    expect(JSON.stringify(redact(deep))).toContain('[TRUNCATED]');
  });
});

describe('createLogger', () => {
  it('writes one JSON line with level, time, message and fields', () => {
    const { logger, lines, parsed } = capture();
    logger.info('campaign started', { campaignId: 'C1', count: 4 });
    expect(lines).toHaveLength(1);
    expect(parsed()[0]).toEqual({
      time: '2026-12-24T03:30:00.000Z',
      level: 'info',
      msg: 'campaign started',
      campaignId: 'C1',
      count: 4,
    });
  });

  it('redacts fields and the message before writing', () => {
    const { logger, lines } = capture();
    logger.error(`failed with ${FAKE_TOKEN}`, {
      token: FAKE_TOKEN,
      to: '+919876543210',
      text: 'hi',
    });
    const record = JSON.parse(lines[0] ?? '{}') as { msg: unknown; token: unknown; text: unknown };
    expect(record.msg).toBe(`failed with ${REDACTED}`);
    expect(record.token).toBe(REDACTED);
    expect(record.text).toBe(REDACTED);
    expect(lines[0]).not.toContain(FAKE_TOKEN);
    expect(lines[0]).not.toContain('919876543210');
  });

  it('drops records below the configured level', () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'warn',
      sink: (line) => lines.push(line),
      now: () => FIXED_NOW,
    });
    logger.info('quiet');
    logger.debug('quieter');
    logger.warn('loud');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ level: 'warn', msg: 'loud' });
  });

  it('adds tenantId, accountId and requestId bound with withLogContext, across awaits', async () => {
    const { logger, parsed } = capture();
    await withLogContext({ tenantId: 'AAAAAAAAAAAA', requestId: 'req-1' }, async () => {
      await Promise.resolve();
      logger.info('inside');
      await withLogContext({ accountId: 'ACC1' }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        logger.info('nested');
      });
    });
    logger.info('outside');
    const [inside, nested, outside] = parsed();
    expect(inside).toMatchObject({ tenantId: 'AAAAAAAAAAAA', requestId: 'req-1' });
    expect(inside).not.toHaveProperty('accountId');
    expect(nested).toMatchObject({
      tenantId: 'AAAAAAAAAAAA',
      accountId: 'ACC1',
      requestId: 'req-1',
    });
    expect(outside).not.toHaveProperty('tenantId');
  });
});
