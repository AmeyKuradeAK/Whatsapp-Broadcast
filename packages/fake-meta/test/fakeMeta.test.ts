// Port of legacy-python/tests/test_fake_meta.py (routes, queues, token check, recording) plus
// checks for error injection, held status, paging and per-instance isolation.
import { afterEach, describe, expect, it } from 'vitest';
import {
  createFakeMeta,
  type FakeMeta,
  INJECTABLE_ERRORS,
  type InjectableError,
} from '../src/index.ts';

const V = 'v27.0';
const opened: FakeMeta[] = [];

async function start(options: Parameters<typeof createFakeMeta>[0] = {}): Promise<FakeMeta> {
  const fake = await createFakeMeta(options);
  opened.push(fake);
  return fake;
}

async function call(
  fake: FakeMeta,
  method: string,
  path: string,
  options: { json?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: any; headers: Headers }> {
  // biome-ignore lint/suspicious/noExplicitAny: test helper returns arbitrary Graph JSON bodies
  const headers: Record<string, string> = { ...options.headers };
  const init: RequestInit = { method, headers };
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(options.json);
  }
  const response = await fetch(`${fake.baseUrl}/${V}/${path}`, init);
  const text = await response.text();
  // biome-ignore lint/suspicious/noExplicitAny: arbitrary JSON parsed from the fake
  let body: any = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: response.status, body, headers: response.headers };
}

afterEach(async () => {
  while (opened.length > 0) {
    await opened.pop()?.close();
  }
});

describe('fake Meta routes (port of test_fake_meta.py)', () => {
  it('messages route returns unique wamids and records each send', async () => {
    const fake = await start();
    const phone = fake.config.phoneNumberId;
    const payload = { messaging_product: 'whatsapp', to: '15551230000', type: 'text' };
    const first = await call(fake, 'POST', `${phone}/messages`, { json: payload });
    const second = await call(fake, 'POST', `${phone}/messages`, { json: payload });
    expect(first.body.messages[0].id).not.toBe(second.body.messages[0].id);
    expect(first.body.contacts[0]).toEqual({ input: '15551230000', wa_id: '15551230000' });
    expect(fake.sent().map((s) => s.payload)).toEqual([payload, payload]);
  });

  it('tells the phone number and the WABA apart by id', async () => {
    const fake = await start();
    const phone = await call(fake, 'GET', fake.config.phoneNumberId);
    const waba = await call(fake, 'GET', fake.config.wabaId);
    expect(phone.body.quality_rating).toBe('GREEN');
    expect(phone.body.whatsapp_business_manager_messaging_limit).toBe('TIER_250');
    expect(waba.body.account_review_status).toBe('APPROVED');
    expect(fake.requests().map((r) => r.route)).toEqual(['phone', 'waba']);
  });

  it('serves other ids through the object route', async () => {
    const fake = await start();
    const object = await call(fake, 'GET', 'tmpl-77?fields=status');
    expect(object.status).toBe(200);
    expect(object.body.id).toBe('tmpl-77');
    expect(fake.calls('object')[0]?.query).toEqual({ fields: 'status' });
  });

  it('answers the WABA sub-routes: phone numbers and subscribed apps', async () => {
    const fake = await start();
    const waba = fake.config.wabaId;
    const numbers = await call(fake, 'GET', `${waba}/phone_numbers`);
    const subs = await call(fake, 'GET', `${waba}/subscribed_apps`);
    const subscribed = await call(fake, 'POST', `${waba}/subscribed_apps`);
    expect(numbers.body.data[0].id).toBe(fake.config.phoneNumberId);
    expect(subs.body.data[0].whatsapp_business_api_data.id).toBe(fake.config.appId);
    expect(subscribed.body).toEqual({ success: true });
  });

  it('creates, filters and deletes message templates', async () => {
    const fake = await start();
    const waba = fake.config.wabaId;
    const spec = {
      name: 'promo',
      language: 'en_US',
      category: 'MARKETING',
      components: [{ type: 'BODY', text: 'Hi' }],
    };
    const created = await call(fake, 'POST', `${waba}/message_templates`, { json: spec });
    expect(created.body.status).toBe('PENDING');
    const listed = await call(fake, 'GET', `${waba}/message_templates`);
    expect(listed.body.data.map((t: { name: string }) => t.name)).toEqual(['promo']);
    const filtered = await call(fake, 'GET', `${waba}/message_templates?name=other`);
    expect(filtered.body.data).toEqual([]);
    const deleted = await call(fake, 'DELETE', `${waba}/message_templates?name=promo`);
    expect(deleted.body).toEqual({ success: true });
    expect(fake.templates()).toEqual([]);
  });

  it('pages template lists with a next link only when more pages exist', async () => {
    const fake = await start();
    const waba = fake.config.wabaId;
    for (let index = 0; index < 60; index += 1) {
      await call(fake, 'POST', `${waba}/message_templates`, {
        json: { name: `t_${index}`, language: 'en_US', category: 'UTILITY' },
      });
    }
    const first = await call(fake, 'GET', `${waba}/message_templates?limit=25`);
    const second = await call(fake, 'GET', `${waba}/message_templates?limit=25&after=25`);
    const third = await call(fake, 'GET', `${waba}/message_templates?limit=25&after=50`);
    expect(first.body.data).toHaveLength(25);
    expect(first.body.paging.next).toContain('after=25');
    expect(second.body.paging.next).toContain('after=50');
    expect(third.body.data).toHaveLength(10);
    expect(third.body.paging.next).toBeUndefined();
  });

  it('answers debug_token with the required scopes', async () => {
    const fake = await start();
    const token = await call(fake, 'GET', 'debug_token?input_token=x');
    expect(token.body.data.is_valid).toBe(true);
    expect(token.body.data.scopes).toEqual([
      'whatsapp_business_messaging',
      'whatsapp_business_management',
    ]);
  });

  it('answers queued responses one shot, in first in first out order', async () => {
    const fake = await start();
    const phone = fake.config.phoneNumberId;
    fake.queueResponse('messages', { status: 500, json: { error: { code: 1 } } });
    fake.queueResponse('messages', {
      status: 400,
      text: 'plain',
      headers: { 'x-test': '1' },
    });
    const payload = { to: '15551230000', type: 'text' };
    const first = await call(fake, 'POST', `${phone}/messages`, { json: payload });
    const second = await call(fake, 'POST', `${phone}/messages`, { json: payload });
    const third = await call(fake, 'POST', `${phone}/messages`, { json: payload });
    expect(first.status).toBe(500);
    expect(second.status).toBe(400);
    expect(second.headers.get('x-test')).toBe('1');
    expect(third.status).toBe(200);
  });

  it('rejects other tokens when a token is expected', async () => {
    const fake = await start();
    fake.expectToken('good');
    const path = fake.config.phoneNumberId;
    const bad = await call(fake, 'GET', path, { headers: { authorization: 'Bearer bad' } });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe(190);
    const good = await call(fake, 'GET', path, { headers: { authorization: 'Bearer good' } });
    expect(good.status).toBe(200);
  });

  it('records method, path, query and authorization for every request', async () => {
    const fake = await start();
    const phone = fake.config.phoneNumberId;
    await call(fake, 'POST', `${phone}/messages`, {
      json: { to: '1' },
      headers: { authorization: 'Bearer abc' },
    });
    const recorded = fake.calls('messages')[0];
    expect(recorded?.method).toBe('POST');
    expect(recorded?.path).toBe(`/${V}/${phone}/messages`);
    expect(recorded?.authorization).toBe('Bearer abc');
    expect(JSON.parse(recorded?.body ?? '{}')).toEqual({ to: '1' });
  });

  it('answers unknown routes with a 404 Graph error', async () => {
    const fake = await start();
    const response = await call(fake, 'GET', `${fake.config.phoneNumberId}/unknown/route/x`);
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe(100);
  });
});

describe('error injection', () => {
  it.each(INJECTABLE_ERRORS.map((entry) => [entry.code, entry] as const))(
    'code %i returns its documented Graph error body',
    async (code: number, entry: InjectableError) => {
      const fake = await start();
      fake.injectError({ code, phone: '15551230000', times: 1 });
      const response = await call(fake, 'POST', `${fake.config.phoneNumberId}/messages`, {
        json: { messaging_product: 'whatsapp', to: '15551230000', type: 'text' },
      });
      expect(response.status).toBe(entry.httpStatus);
      expect(response.body.error.code).toBe(code);
      expect(response.body.error.message).toBe(`(#${code}) ${entry.title}`);
      expect(response.body.error.type).toBe('OAuthException');
      expect(response.body.error.fbtrace_id).toBe('FAKE-TRACE');
      expect(response.body.error.error_data).toEqual({
        messaging_product: 'whatsapp',
        details: entry.details,
      });
    },
  );

  it('matches by template name and stops after the given number of sends', async () => {
    const fake = await start();
    const phone = fake.config.phoneNumberId;
    fake.injectError({ code: 132015, template: 'promo', times: 1 });
    const template = {
      messaging_product: 'whatsapp',
      to: '15551230000',
      type: 'template',
      template: { name: 'promo', language: { code: 'en_US' } },
    };
    const first = await call(fake, 'POST', `${phone}/messages`, { json: template });
    const second = await call(fake, 'POST', `${phone}/messages`, { json: template });
    const other = await call(fake, 'POST', `${phone}/messages`, {
      json: { ...template, template: { name: 'other', language: { code: 'en_US' } } },
    });
    expect(first.body.error.code).toBe(132015);
    expect(second.status).toBe(200);
    expect(other.status).toBe(200);
  });

  it('refuses to inject a code outside the table', async () => {
    const fake = await start();
    expect(() => fake.injectError({ code: 999999 })).toThrow(/not injectable/);
  });

  it('returns held_for_quality_assessment for held templates and accepted after release', async () => {
    const fake = await start();
    const phone = fake.config.phoneNumberId;
    const template = {
      messaging_product: 'whatsapp',
      to: '15551230000',
      type: 'template',
      template: { name: 'promo', language: { code: 'en_US' } },
    };
    fake.holdTemplate('promo');
    const held = await call(fake, 'POST', `${phone}/messages`, { json: template });
    fake.releaseTemplate('promo');
    const released = await call(fake, 'POST', `${phone}/messages`, { json: template });
    expect(held.body.messages[0].message_status).toBe('held_for_quality_assessment');
    expect(released.body.messages[0].message_status).toBe('accepted');
  });

  it('answers a send to a BSUID with user_id and no wa_id', async () => {
    const fake = await start();
    const response = await call(fake, 'POST', `${fake.config.phoneNumberId}/messages`, {
      json: { messaging_product: 'whatsapp', recipient: 'US.13491208655302741918', type: 'text' },
    });
    expect(response.body.contacts).toEqual([
      { input: 'US.13491208655302741918', user_id: 'US.13491208655302741918' },
    ]);
  });

  it('refuses a send with neither to nor recipient', async () => {
    const fake = await start();
    const response = await call(fake, 'POST', `${fake.config.phoneNumberId}/messages`, {
      json: { messaging_product: 'whatsapp', type: 'text' },
    });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe(100);
  });
});

describe('instance isolation', () => {
  it('two instances share no outbox, templates or injections', async () => {
    const one = await start();
    const two = await start();
    one.injectError({ code: 131050, phone: '15551230000' });
    await call(one, 'POST', `${one.config.phoneNumberId}/messages`, {
      json: { to: '15551230000', type: 'text' },
    });
    await call(one, 'POST', `${one.config.wabaId}/message_templates`, {
      json: { name: 'only_one', language: 'en_US' },
    });
    const twoSend = await call(two, 'POST', `${two.config.phoneNumberId}/messages`, {
      json: { to: '15551230000', type: 'text' },
    });
    // The injected send on `one` is answered with an error, so it is not in its outbox.
    expect(one.sent()).toHaveLength(0);
    expect(one.templates()).toHaveLength(1);
    expect(two.sent()).toHaveLength(1);
    expect(two.templates()).toEqual([]);
    expect(twoSend.status).toBe(200);
  });
});
