// Port of legacy-python/tests/test_whatsapp.py against createFakeMeta. Cases for mark-as-read,
// images, buttons, lists and raw uploads are not ported: those features are out of scope (inbound
// read receipts and template header media were dropped in rules section 0).
import { createHmac } from 'node:crypto';
import { createFakeMeta, type FakeMeta } from '@wbsaas/fake-meta';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type AuthFailureEvent,
  createMetaClient,
  createTemplate,
  deleteTemplate,
  getPhoneNumber,
  listTemplatesPage,
  type MetaAccountRef,
  MetaApiError,
  type MetaClientOptions,
  postMessage,
  sendTemplate,
  sendText,
  subscribeApp,
} from '../src/index.ts';

const TOKEN = 'test-token-not-logged';
let fake: FakeMeta;
let sleeps: number[];
let alerts: AuthFailureEvent[];
let token: string;
let ref: MetaAccountRef;

beforeEach(async () => {
  fake = await createFakeMeta();
  sleeps = [];
  alerts = [];
  token = TOKEN;
  ref = { phoneNumberId: fake.config.phoneNumberId, wabaId: fake.config.wabaId };
});

afterEach(async () => {
  await fake.close();
});

function clientFor(overrides: Partial<MetaClientOptions> = {}) {
  return createMetaClient({
    baseUrl: fake.baseUrl,
    graphVersion: 'v27.0',
    tokenProvider: () => token,
    maxRetries: 1,
    random: () => 0,
    sleep: async (seconds) => {
      sleeps.push(seconds);
    },
    onAuthFailure: (event) => {
      alerts.push(event);
    },
    ...overrides,
  });
}

async function expectError(promise: Promise<unknown>): Promise<MetaApiError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(MetaApiError);
    return error as MetaApiError;
  }
  throw new Error('expected the call to fail');
}

describe('sending', () => {
  it('sends a text message with the Cloud API payload', async () => {
    await sendText(clientFor(), ref, { recipient: { phone: '15551234567' }, body: 'Hello' });
    expect(fake.sent()[0]?.payload).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '15551234567',
      type: 'text',
      text: { preview_url: false, body: 'Hello' },
    });
  });

  it('raises the OAuth error code and status (401, code 190)', async () => {
    fake.queueResponse('messages', {
      status: 401,
      json: { error: { code: 190, type: 'OAuthException', message: 'Authentication Error' } },
    });
    const error = await expectError(
      sendText(clientFor({ maxRetries: 0 }), ref, {
        recipient: { phone: '15551234567' },
        body: 'Hello',
      }),
    );
    expect(error.status).toBe(401);
    expect(error.code).toBe(190);
  });

  it('raises a non-200 response with its status', async () => {
    fake.queueResponse('messages', { status: 400, json: { error: { code: 100, message: 'Bad' } } });
    const error = await expectError(
      sendText(clientFor({ maxRetries: 0 }), ref, {
        recipient: { phone: '15551234567' },
        body: 'Hello',
      }),
    );
    expect(error.status).toBe(400);
  });

  it('lets a timeout through without retrying it', async () => {
    const timeout = new DOMException('The operation timed out.', 'TimeoutError');
    const client = clientFor({
      fetch: async () => {
        throw timeout;
      },
    });
    await expect(
      sendText(client, ref, { recipient: { phone: '15551234567' }, body: 'Hello' }),
    ).rejects.toBe(timeout);
    expect(sleeps).toEqual([]);
  });

  it('reads the access token on every request, so a rotated token needs no restart', async () => {
    const client = clientFor();
    await sendText(client, ref, { recipient: { phone: '15550001' }, body: 'one' });
    token = 'rotated-token';
    await sendText(client, ref, { recipient: { phone: '15550001' }, body: 'two' });
    const auth = fake.calls('messages').map((r) => r.authorization);
    expect(auth).toEqual([`Bearer ${TOKEN}`, 'Bearer rotated-token']);
  });

  it('takes the Graph version and the token from the options', async () => {
    const client = clientFor({ graphVersion: 'v99.0', tokenProvider: () => 'override' });
    await postMessage(client, ref, { messaging_product: 'whatsapp', to: '1' });
    const recorded = fake.calls('messages')[0];
    expect(recorded?.authorization).toBe('Bearer override');
    expect(recorded?.path.startsWith('/v99.0/')).toBe(true);
  });

  it('turns a non-JSON 502 into a 502 error with no code and no retry', async () => {
    fake.queueResponse('messages', { status: 502, text: '<html>Bad Gateway</html>' });
    const error = await expectError(
      sendText(clientFor(), ref, { recipient: { phone: '15551230000' }, body: 'Hello' }),
    );
    expect(error.status).toBe(502);
    expect(error.code).toBeNull();
    expect(sleeps).toEqual([]);
    expect(fake.calls('messages')).toHaveLength(1);
  });

  it('turns a non-JSON success body into a 502 error', async () => {
    fake.queueResponse('messages', { status: 200, text: 'not json' });
    const error = await expectError(
      sendText(clientFor(), ref, { recipient: { phone: '15551230000' }, body: 'Hello' }),
    );
    expect(error.status).toBe(502);
  });

  it('retries a throttle error and then succeeds', async () => {
    fake.queueResponse('messages', { status: 400, json: errorBody(131056) });
    const result = await sendText(clientFor(), ref, {
      recipient: { phone: '15551230000' },
      body: 'Hello',
    });
    expect(result).toMatchObject({ messages: [{ id: expect.stringMatching(/^wamid\./) }] });
    expect(fake.calls('messages')).toHaveLength(2);
    expect(sleeps).toHaveLength(1);
    expect(sleeps[0] ?? 0).toBeGreaterThanOrEqual(6);
  });

  it('uses Retry-After as a lower bound for the backoff', async () => {
    fake.queueResponse('messages', {
      status: 429,
      json: errorBody(130429),
      headers: { 'Retry-After': '45' },
    });
    await sendText(clientFor(), ref, { recipient: { phone: '15551230000' }, body: 'Hello' });
    expect(sleeps).toEqual([45]);
  });

  it('gives up on throttle errors after the configured retries', async () => {
    for (let index = 0; index < 3; index += 1) {
      fake.queueResponse('messages', { status: 429, json: errorBody(130429) });
    }
    const error = await expectError(
      sendText(clientFor({ maxRetries: 2 }), ref, {
        recipient: { phone: '15551230000' },
        body: 'Hello',
      }),
    );
    expect(error.code).toBe(130429);
    expect(fake.calls('messages')).toHaveLength(3);
    expect(sleeps).toHaveLength(2);
    expect(sleeps[1] ?? 0).toBeGreaterThan(sleeps[0] ?? 0);
  });

  it('does not retry a 500', async () => {
    fake.queueResponse('messages', { status: 500, json: errorBody(2, 'oops') });
    const error = await expectError(
      sendText(clientFor(), ref, { recipient: { phone: '15551230000' }, body: 'Hello' }),
    );
    expect(error.status).toBe(500);
    expect(fake.calls('messages')).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('does not retry a non-throttle error', async () => {
    fake.queueResponse('messages', { status: 400, json: errorBody(131050) });
    const error = await expectError(
      sendText(clientFor(), ref, { recipient: { phone: '15551230000' }, body: 'Hello' }),
    );
    expect(error.code).toBe(131050);
    expect(fake.calls('messages')).toHaveLength(1);
  });

  it('exposes the error code and subcode', async () => {
    fake.queueResponse('messages', {
      status: 401,
      json: { error: { code: 190, error_subcode: 463, message: 'expired' } },
    });
    const error = await expectError(
      sendText(clientFor({ maxRetries: 0 }), ref, {
        recipient: { phone: '15551230000' },
        body: 'Hello',
      }),
    );
    expect([error.code, error.subcode]).toEqual([190, 463]);
  });

  it('raises an alert with ids and codes on a 190 error, never the token', async () => {
    fake.queueResponse('messages', { status: 401, json: errorBody(190) });
    await expectError(
      sendText(clientFor({ maxRetries: 0 }), ref, {
        recipient: { phone: '15551230000' },
        body: 'Hello',
      }),
    );
    expect(alerts).toEqual([
      {
        phoneNumberId: ref.phoneNumberId,
        wabaId: ref.wabaId,
        status: 401,
        code: 190,
      },
    ]);
    expect(JSON.stringify(alerts)).not.toContain(TOKEN);
  });

  it('raises an alert on a 401 with no error code', async () => {
    fake.queueResponse('messages', { status: 401, json: {} });
    await expectError(
      sendText(clientFor({ maxRetries: 0 }), ref, {
        recipient: { phone: '15551230000' },
        body: 'Hello',
      }),
    );
    expect(alerts).toHaveLength(1);
  });

  it('does not alert on other errors', async () => {
    fake.queueResponse('messages', { status: 400, json: errorBody(131050) });
    await expectError(
      sendText(clientFor(), ref, { recipient: { phone: '15551230000' }, body: 'Hello' }),
    );
    expect(alerts).toEqual([]);
  });

  it('never puts the token in a thrown error', async () => {
    fake.queueResponse('messages', { status: 400, json: errorBody(131050) });
    const error = await expectError(
      sendText(clientFor(), ref, { recipient: { phone: '15551230000' }, body: 'Hello' }),
    );
    expect(String(error)).not.toContain(TOKEN);
    expect(error.stack ?? '').not.toContain(TOKEN);
    expect(JSON.stringify(error)).not.toContain(TOKEN);
  });

  it('adds appsecret_proof when an app secret is configured', async () => {
    await postMessage(clientFor({ appSecret: 'app-secret-x' }), ref, { to: '1', type: 'text' });
    const recorded = fake.calls('messages')[0];
    const proof = createHmac('sha256', 'app-secret-x').update(TOKEN).digest('hex');
    expect(recorded?.query).toEqual({ appsecret_proof: proof });
  });
});

describe('template send payload', () => {
  it('builds the same payload as the Python client', async () => {
    const components = [{ type: 'body', parameters: [{ type: 'text', text: 'Asha' }] }];
    await sendTemplate(clientFor(), ref, {
      recipient: { phone: '15551230000' },
      templateName: 'welcome_offer',
      language: 'en_US',
      components,
      bizOpaqueCallbackData: 'camp1:rec1',
    });
    expect(fake.sent()[0]?.payload).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '15551230000',
      type: 'template',
      template: {
        name: 'welcome_offer',
        language: { code: 'en_US' },
        components,
      },
      biz_opaque_callback_data: 'camp1:rec1',
    });
  });

  it('omits the optional fields when they are not given', async () => {
    await sendTemplate(clientFor(), ref, {
      recipient: { phone: '15551230000' },
      templateName: 'hello_world',
      language: 'en_US',
    });
    const body = fake.sent()[0]?.payload ?? {};
    expect(body).not.toHaveProperty('biz_opaque_callback_data');
    expect(body['template']).not.toHaveProperty('components');
  });

  it('sends to a BSUID with recipient and no to', async () => {
    const result = await sendTemplate(clientFor(), ref, {
      recipient: { bsuid: 'US.13491208655302741918' },
      templateName: 'hello_world',
      language: 'en_US',
    });
    expect(fake.sent()[0]?.payload).toHaveProperty('recipient', 'US.13491208655302741918');
    expect(fake.sent()[0]?.payload).not.toHaveProperty('to');
    expect(result.contacts[0]?.userId).toBe('US.13491208655302741918');
  });

  it('reports held_for_quality_assessment and keeps the message accepted', async () => {
    fake.holdTemplate('promo');
    const result = await sendTemplate(clientFor(), ref, {
      recipient: { phone: '15551230000' },
      templateName: 'promo',
      language: 'en_US',
    });
    expect(result.messageStatus).toBe('held_for_quality_assessment');
    expect(result.held).toBe(true);
    expect(result.wamid).toMatch(/^wamid\./);
  });

  it('reports accepted for a template that is not held', async () => {
    const result = await sendTemplate(clientFor(), ref, {
      recipient: { phone: '15551230000' },
      templateName: 'promo',
      language: 'en_US',
    });
    expect(result.messageStatus).toBe('accepted');
    expect(result.held).toBe(false);
  });
});

describe('Graph wrappers', () => {
  it('posts a payload unchanged', async () => {
    const payload = { messaging_product: 'whatsapp', to: '1', type: 'text', text: { body: 'x' } };
    await postMessage(clientFor(), ref, payload);
    expect(fake.sent()[0]?.payload).toEqual(payload);
  });

  it('creates, lists and deletes templates through the account paths', async () => {
    const client = clientFor();
    const created = await createTemplate(client, ref, {
      name: 'promo',
      language: 'en_US',
      category: 'MARKETING',
    });
    expect(created.status).toBe('PENDING');
    const listed = await listTemplatesPage(client, ref, { limit: 10 });
    expect(listed.templates.map((t) => t.name)).toEqual(['promo']);
    expect(fake.calls('templates_get')[0]?.query).toEqual({ limit: '10' });
    expect(await deleteTemplate(client, ref, 'promo')).toBe(true);
    expect(fake.calls('templates_delete')[0]?.query).toEqual({ name: 'promo' });
  });

  it('raises a classified error from a GET', async () => {
    fake.queueResponse('phone', { status: 400, json: errorBody(100, 'Unsupported get request') });
    const error = await expectError(getPhoneNumber(clientFor({ maxRetries: 0 }), ref));
    expect(error.code).toBe(100);
  });

  it('subscribes the app to the Messaging account', async () => {
    expect(await subscribeApp(clientFor(), ref)).toBe(true);
    expect(fake.calls('subscribed_apps_post')).toHaveLength(1);
  });
});

function errorBody(code: number, message = 'error') {
  return { error: { code, message, type: 'OAuthException', fbtrace_id: 'FAKE-TRACE' } };
}
