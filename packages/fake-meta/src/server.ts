// Fake Meta Graph API and webhook sender for tests and local demos. It never talks to Meta.
// Port of legacy-python/tests/fake_meta.py with the outbound-only routes, plus signed webhooks,
// error injection and a held_for_quality_assessment switch. Each instance keeps its own state.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  type FakeIdentity,
  type InboundTextInput,
  inboundTextEnvelope,
  type StatusInput,
  statusEnvelope,
  type WebhookEnvelope,
} from './envelopes.ts';
import { findInjectableError, type GraphErrorBody, graphErrorBody } from './graphErrors.ts';
import { signPayload } from './signature.ts';

/** Route names the fake knows. `unknown` answers 404. */
export type FakeRoute =
  | 'debug_token'
  | 'phone'
  | 'waba'
  | 'object'
  | 'messages'
  | 'phone_numbers'
  | 'subscribed_apps_get'
  | 'subscribed_apps_post'
  | 'templates_get'
  | 'templates_post'
  | 'templates_delete'
  | 'unknown';

export type QueueableRoute = Exclude<FakeRoute, 'unknown'>;

export interface QueuedResponse {
  readonly status: number;
  readonly json?: unknown;
  readonly text?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface InjectedErrorRule {
  /** Graph error code from INJECTABLE_ERRORS. */
  readonly code: number;
  /** Only match sends to this `to` phone number. */
  readonly phone?: string;
  /** Only match template sends with this template name. */
  readonly template?: string;
  /** How many sends the rule answers. Default: every send. */
  readonly times?: number;
}

export interface FakeMetaOptions {
  readonly phoneNumberId?: string;
  readonly wabaId?: string;
  readonly appId?: string;
  readonly appSecret?: string;
  readonly displayPhoneNumber?: string;
  /** TCP port on 127.0.0.1. Default 0 (ephemeral). */
  readonly port?: number;
  /** Epoch milliseconds. Injected so webhook timestamps are deterministic in tests. */
  readonly clock?: () => number;
}

export interface FakeMetaConfig extends FakeIdentity {
  readonly appId: string;
  readonly appSecret: string;
}

export interface SentRecord {
  readonly messageId: string;
  readonly to: string | null;
  readonly recipient: string | null;
  readonly templateName: string | null;
  readonly payload: Record<string, unknown>;
}

export interface RecordedRequest {
  readonly route: FakeRoute;
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  /** Raw Authorization header, as the client sent it. Memory only, never logged. */
  readonly authorization: string | undefined;
  readonly body: string;
}

export interface TemplateRecord {
  readonly id: string;
  readonly name: string;
  readonly language: string;
  readonly category: string;
  readonly status: string;
  readonly components: unknown[];
}

export interface DeliveryResult {
  readonly status: number;
}

export interface FakeMeta {
  /** Base URL with no trailing slash, for example http://127.0.0.1:41234. */
  readonly baseUrl: string;
  readonly config: FakeMetaConfig;
  queueResponse(route: QueueableRoute, response: QueuedResponse): void;
  /** Reject requests whose Bearer token differs (code 190, HTTP 401). `null` accepts any token. */
  expectToken(token: string | null): void;
  injectError(rule: InjectedErrorRule): void;
  clearInjections(): void;
  /** Sends of this template return `message_status: held_for_quality_assessment`. */
  holdTemplate(name: string): void;
  releaseTemplate(name: string): void;
  /** Where `deliver` posts signed webhooks, for example a local sink. `null` clears it. */
  setWebhookTarget(url: string | null): void;
  /** Deliver each webhook this many extra times (duplicate switch). */
  setDuplicateDeliveries(extraCopies: number): void;
  /** Deliver webhooks in reverse order (reorder switch). */
  setReorderDeliveries(on: boolean): void;
  statusEvent(input: StatusInput): WebhookEnvelope;
  inboundTextEvent(input: InboundTextInput): WebhookEnvelope;
  /** Sign and POST each envelope to the webhook target. Returns the sink's HTTP statuses. */
  deliver(envelopes: readonly WebhookEnvelope[]): Promise<DeliveryResult[]>;
  sent(): readonly SentRecord[];
  requests(): readonly RecordedRequest[];
  calls(route: FakeRoute): readonly RecordedRequest[];
  templates(): readonly TemplateRecord[];
  close(): Promise<void>;
}

const VERSION = /^v\d+\.\d+$/;
const PAGE_SIZE = 25;
const REQUIRED_SCOPES = ['whatsapp_business_messaging', 'whatsapp_business_management'];
const DOC_PHONE_NUMBER_ID = '106540352242922';
const DOC_WABA_ID = '102290129340398';
const DOC_DISPLAY_NUMBER = '15550783881';

interface Response {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

interface Rule {
  readonly code: number;
  readonly phone: string | undefined;
  readonly template: string | undefined;
  remaining: number;
}

type Json = Record<string, unknown>;

function asObject(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : null;
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function parseJson(body: string): Json | null {
  if (body.length === 0) {
    return null;
  }
  try {
    return asObject(JSON.parse(body));
  } catch {
    return null;
  }
}

function templateNameOf(payload: Json): string | null {
  if (payload['type'] !== 'template') {
    return null;
  }
  return nonEmpty(asObject(payload['template'])?.['name']);
}

interface Routed {
  readonly route: FakeRoute;
  readonly id: string | null;
}

function routeOf(
  method: string,
  segments: readonly string[],
  phoneId: string,
  wabaId: string,
): Routed {
  const [first, second] = segments;
  if (segments.length === 1 && first === 'debug_token' && method === 'GET') {
    return { route: 'debug_token', id: first };
  }
  if (segments.length === 1 && first !== undefined && method === 'GET') {
    const route: FakeRoute = first === phoneId ? 'phone' : first === wabaId ? 'waba' : 'object';
    return { route, id: first };
  }
  if (segments.length === 2 && first !== undefined) {
    if (second === 'messages' && method === 'POST') {
      return { route: 'messages' as const, id: first };
    }
    if (second === 'phone_numbers' && method === 'GET') {
      return { route: 'phone_numbers' as const, id: first };
    }
    if (second === 'subscribed_apps') {
      if (method === 'GET') return { route: 'subscribed_apps_get' as const, id: first };
      if (method === 'POST') return { route: 'subscribed_apps_post' as const, id: first };
    }
    if (second === 'message_templates') {
      if (method === 'GET') return { route: 'templates_get' as const, id: first };
      if (method === 'POST') return { route: 'templates_post' as const, id: first };
      if (method === 'DELETE') return { route: 'templates_delete' as const, id: first };
    }
  }
  return { route: 'unknown', id: null };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function writeJson(res: ServerResponse, response: Response): void {
  res.writeHead(response.status, {
    ...response.headers,
    'content-type': 'application/json',
  });
  res.end(JSON.stringify(response.body ?? {}));
}

function writeQueued(res: ServerResponse, item: QueuedResponse): void {
  const headers = { ...item.headers };
  if (item.text !== undefined) {
    res.writeHead(item.status, { ...headers, 'content-type': 'text/plain' });
    res.end(item.text);
    return;
  }
  res.writeHead(item.status, { ...headers, 'content-type': 'application/json' });
  res.end(JSON.stringify(item.json ?? {}));
}

export async function createFakeMeta(options: FakeMetaOptions = {}): Promise<FakeMeta> {
  const config: FakeMetaConfig = {
    phoneNumberId: options.phoneNumberId ?? DOC_PHONE_NUMBER_ID,
    wabaId: options.wabaId ?? DOC_WABA_ID,
    appId: options.appId ?? '555000111',
    appSecret: options.appSecret ?? 'fake-app-secret',
    displayPhoneNumber: options.displayPhoneNumber ?? DOC_DISPLAY_NUMBER,
  };
  const clock = options.clock ?? Date.now;

  const requestLog: RecordedRequest[] = [];
  const sentLog: SentRecord[] = [];
  const templateList: TemplateRecord[] = [];
  const queues = new Map<QueueableRoute, QueuedResponse[]>();
  const rules: Rule[] = [];
  const held = new Set<string>();
  let expectedToken: string | null = null;
  let webhookTarget: string | null = null;
  let extraCopies = 0;
  let reorder = false;
  let wamidCounter = 0;
  let templateCounter = 0;

  const phoneBody = () => ({
    id: config.phoneNumberId,
    display_phone_number: config.displayPhoneNumber,
    verified_name: 'Test Business',
    quality_rating: 'GREEN',
    status: 'CONNECTED',
    code_verification_status: 'VERIFIED',
    whatsapp_business_manager_messaging_limit: 'TIER_250',
  });

  const wabaBody = () => ({
    id: config.wabaId,
    name: 'Test WABA',
    account_review_status: 'APPROVED',
    business_verification_status: 'verified',
  });

  function takeInjection(to: string | null, templateName: string | null): Rule | undefined {
    const index = rules.findIndex(
      (rule) =>
        (rule.phone === undefined || rule.phone === to) &&
        (rule.template === undefined || rule.template === templateName),
    );
    if (index < 0) {
      return undefined;
    }
    const rule = rules[index];
    if (rule === undefined) {
      return undefined;
    }
    rule.remaining -= 1;
    if (rule.remaining <= 0) {
      rules.splice(index, 1);
    }
    return rule;
  }

  function sendMessage(payload: Json | null): Response {
    if (payload === null) {
      return graphError(400, 100, 'Invalid parameter', 'The request body is not a JSON object.');
    }
    const to = nonEmpty(payload['to']);
    const recipient = nonEmpty(payload['recipient']);
    if (to === null && recipient === null) {
      return graphError(400, 100, 'Invalid parameter', 'The parameter to is required.');
    }
    const templateName = templateNameOf(payload);
    const rule = takeInjection(to, templateName);
    if (rule !== undefined) {
      const entry = findInjectableError(rule.code);
      if (entry === undefined) {
        throw new Error(`Injected code ${rule.code} is not in INJECTABLE_ERRORS`);
      }
      return {
        status: entry.httpStatus,
        body: graphErrorBody(entry.code, entry.title, entry.details),
      };
    }
    wamidCounter += 1;
    const messageId = `wamid.FAKE${String(wamidCounter).padStart(6, '0')}`;
    sentLog.push({ messageId, to, recipient, templateName, payload });
    const contacts =
      to !== null
        ? [{ input: to, wa_id: to.replace(/\D/g, '') }]
        : [{ input: recipient, user_id: recipient }];
    const message: Json = { id: messageId };
    if (templateName !== null) {
      message['message_status'] = held.has(templateName)
        ? 'held_for_quality_assessment'
        : 'accepted';
    }
    return {
      status: 200,
      body: { messaging_product: 'whatsapp', contacts, messages: [message] },
    };
  }

  function listTemplates(query: Readonly<Record<string, string>>, url: URL): Response {
    const name = query['name'];
    const matching =
      name === undefined ? templateList : templateList.filter((t) => t.name === name);
    const limit = Number.parseInt(query['limit'] ?? String(PAGE_SIZE), 10);
    const offset = Number.parseInt(query['after'] ?? '0', 10);
    const size = Number.isFinite(limit) && limit > 0 ? limit : PAGE_SIZE;
    const start = Number.isFinite(offset) && offset >= 0 ? offset : 0;
    const page = matching.slice(start, start + size);
    const paging: Json = { cursors: { before: String(start), after: String(start + size) } };
    if (start + size < matching.length) {
      const nextQuery = new URLSearchParams({
        limit: String(size),
        after: String(start + size),
      });
      paging['next'] = `${url.pathname}?${nextQuery.toString()}`;
    }
    return { status: 200, body: { data: page, paging } };
  }

  function createTemplate(payload: Json | null): Response {
    const name = nonEmpty(payload?.['name']);
    if (payload === null || name === null) {
      return graphError(400, 100, 'Invalid parameter', 'The parameter name is required.');
    }
    templateCounter += 1;
    const record: TemplateRecord = {
      id: `tmpl-${templateCounter}`,
      name,
      language: String(payload['language'] ?? ''),
      category: String(payload['category'] ?? 'UTILITY'),
      status: 'PENDING',
      components: Array.isArray(payload['components']) ? payload['components'] : [],
    };
    templateList.push(record);
    return {
      status: 200,
      body: { id: record.id, status: record.status, category: record.category },
    };
  }

  function graphError(status: number, code: number, title: string, details: string): Response {
    const body: GraphErrorBody = graphErrorBody(code, title, details);
    return { status, body };
  }

  function respond(
    route: FakeRoute,
    id: string,
    payload: Json | null,
    query: Readonly<Record<string, string>>,
    url: URL,
  ): Response {
    switch (route) {
      case 'messages':
        return sendMessage(payload);
      case 'phone':
        return { status: 200, body: phoneBody() };
      case 'waba':
        return { status: 200, body: wabaBody() };
      case 'object':
        return { status: 200, body: { id, status: 'APPROVED' } };
      case 'phone_numbers':
        return { status: 200, body: { data: [phoneBody()] } };
      case 'subscribed_apps_get':
        return {
          status: 200,
          body: {
            data: [
              {
                whatsapp_business_api_data: { id: config.appId, name: 'Test App' },
                subscribed_fields: ['messages'],
              },
            ],
          },
        };
      case 'subscribed_apps_post':
        return { status: 200, body: { success: true } };
      case 'templates_get':
        return listTemplates(query, url);
      case 'templates_post':
        return createTemplate(payload);
      case 'templates_delete': {
        const name = query['name'];
        for (let index = templateList.length - 1; index >= 0; index -= 1) {
          if (templateList[index]?.name === name) {
            templateList.splice(index, 1);
          }
        }
        return { status: 200, body: { success: true } };
      }
      case 'debug_token':
        return {
          status: 200,
          body: {
            data: {
              app_id: config.appId,
              type: 'SYSTEM_USER',
              is_valid: true,
              expires_at: 0,
              data_access_expires_at: 0,
              scopes: [...REQUIRED_SCOPES],
            },
          },
        };
      case 'unknown':
        return graphError(404, 100, 'Unsupported request', 'Unsupported get request.');
    }
  }

  function tokenRejected(authorization: string | undefined): boolean {
    if (expectedToken === null) {
      return false;
    }
    return (authorization ?? '').replace(/^Bearer /, '') !== expectedToken;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://fake.local');
    const method = req.method ?? 'GET';
    const segments = url.pathname.split('/').filter((part) => part.length > 0);
    const [version, ...rest] = segments;
    const body = await readBody(req);
    const query: Record<string, string> = Object.fromEntries(url.searchParams.entries());
    const authorization = req.headers['authorization'];
    const routed: Routed =
      version !== undefined && VERSION.test(version)
        ? routeOf(method, rest, config.phoneNumberId, config.wabaId)
        : { route: 'unknown', id: null };
    requestLog.push({
      route: routed.route,
      method,
      path: url.pathname,
      query,
      authorization,
      body,
    });

    if (routed.route === 'unknown') {
      writeJson(res, graphError(404, 100, 'Unsupported request', 'Unknown route.'));
      return;
    }
    const queued = queues.get(routed.route)?.shift();
    if (queued !== undefined) {
      writeQueued(res, queued);
      return;
    }
    if (tokenRejected(authorization)) {
      writeJson(res, {
        status: 401,
        body: graphErrorBody(190, 'Invalid OAuth access token.', 'Invalid token.'),
      });
      return;
    }
    writeJson(res, respond(routed.route, routed.id ?? '', parseJson(body), query, url));
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch(() => {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('fake meta internal error');
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  function identity(): FakeIdentity {
    return {
      phoneNumberId: config.phoneNumberId,
      wabaId: config.wabaId,
      displayPhoneNumber: config.displayPhoneNumber,
    };
  }

  async function deliver(envelopes: readonly WebhookEnvelope[]): Promise<DeliveryResult[]> {
    if (webhookTarget === null) {
      throw new Error('No webhook target is set; call setWebhookTarget first');
    }
    const ordered = reorder ? [...envelopes].reverse() : [...envelopes];
    const results: DeliveryResult[] = [];
    for (const envelope of ordered) {
      const raw = JSON.stringify(envelope);
      for (let copy = 0; copy <= extraCopies; copy += 1) {
        const response = await fetch(webhookTarget, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-hub-signature-256': signPayload(config.appSecret, raw),
          },
          body: raw,
        });
        await response.text();
        results.push({ status: response.status });
      }
    }
    return results;
  }

  return {
    baseUrl,
    config,
    queueResponse(route, response) {
      const queue = queues.get(route) ?? [];
      queue.push(response);
      queues.set(route, queue);
    },
    expectToken(token) {
      expectedToken = token;
    },
    injectError(rule) {
      if (findInjectableError(rule.code) === undefined) {
        throw new Error(`Error code ${rule.code} is not injectable`);
      }
      rules.push({
        code: rule.code,
        phone: rule.phone,
        template: rule.template,
        remaining: rule.times ?? Number.POSITIVE_INFINITY,
      });
    },
    clearInjections() {
      rules.length = 0;
    },
    holdTemplate(name) {
      held.add(name);
    },
    releaseTemplate(name) {
      held.delete(name);
    },
    setWebhookTarget(url) {
      webhookTarget = url;
    },
    setDuplicateDeliveries(copies) {
      if (!Number.isInteger(copies) || copies < 0) {
        throw new Error('setDuplicateDeliveries takes a whole number of 0 or more');
      }
      extraCopies = copies;
    },
    setReorderDeliveries(on) {
      reorder = on;
    },
    statusEvent(input) {
      return statusEnvelope(identity(), input, Math.floor(clock() / 1000));
    },
    inboundTextEvent(input) {
      return inboundTextEnvelope(identity(), input, Math.floor(clock() / 1000));
    },
    deliver,
    sent: () => [...sentLog],
    requests: () => [...requestLog],
    calls: (route) => requestLog.filter((entry) => entry.route === route),
    templates: () => [...templateList],
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
