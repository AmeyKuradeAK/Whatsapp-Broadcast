# Implementation Plan: WhatsApp outbound (template) messaging

Source: `c:\Dev-Drive\Whatsapp-Broadcast-\.agents\tasks\whatsapp-outbound-audit-plan.md` (read in full). Base: branch `whatsapp-outbound` at `fddd997`, worktree `c:\Dev-Drive\Whatsapp-Broadcast-\.worktrees\whatsapp-outbound`. FEAT artifacts: `c:\Dev-Drive\Whatsapp-Broadcast-\.worktrees\whatsapp-outbound-gates\task-whatsapp-outbound\`.

## 0. Facts found while exploring (they change the plan)

- Only Python 3.15.2 is installed, with no pytest. The pinned `pydantic==2.5.3` has no cp315 wheel, so the dependency upgrade is mandatory, not optional. I created a probe venv and it installed and ran fine on 3.15: fastapi 0.168.3, uvicorn 0.58.0, pydantic 2.14.4, pydantic-settings 2.16.4, aiohttp 3.14.5, httpx 0.29.0, motor 3.7.1, pymongo 4.20.3, python-multipart 0.0.37, pytest 9.2.0, pytest-asyncio 1.5.0, pytest-cov 7.1.0, mongomock-motor 0.0.36, pip-audit. These are starting pins. Re-run `pip-audit` and pin what it passes.
- Baseline: with those versions and the four required env vars set, the existing suite is **25 passed**. With no env vars, all three test modules fail at collection, because `Settings` requires `WHATSAPP_API_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID` and `WEBHOOK_VERIFY_TOKEN` (the audit's "environment-dependent tests"). `test_webhook.py` also breaks if a developer `.env` sets `WHATSAPP_APP_SECRET`.
- `mongomock-motor` (`AsyncMongoMockClient`) works on 3.15: compound unique index raises `DuplicateKeyError`, `find_one_and_update` with `$set`/`$inc` and `ReturnDocument.AFTER` works, and returns `None` when nothing matches. This is the Mongo test double. If a feature turns out unsupported (for example `partialFilterExpression` or TTL options), fall back to sparse indexes and write the fallback in the test docstring.
- `Database` keeps its client in class attributes `_client` and `_db`. A test fixture can replace both with an `AsyncMongoMockClient`. Existing `MessageHandler()` builds a real `Database()`, so an autouse fixture in `tests/conftest.py` must install the mock or tests would wait on a real Mongo.
- Existing tests constrain the code:
  - `test_webhook.py` replaces `webhook.message_handler` with an object exposing `process_message(message, value)` and `process_status(status)`. It uses `TestClient(app)` without a lifespan, and asserts the handler was called when the POST returns.
  - `test_message_handler.py` replaces `handler.db` with a fake that has only `claim_message` and `save_message`. It calls `handle_text_message(message, from_number)` and `handle_interactive_message(message, from_number)` directly. Unknown text must still reply with text containing `type 'menu'`.
  - `test_whatsapp.py` sets `service._send_request = lambda payload: ...` (one positional arg), sets `service._session` to a fake with `.post(...)`, and expects a raw `asyncio.TimeoutError` and `WhatsAppAPIError(.status, .error)`.
  These signatures stay stable. Only the `FakeDatabase` in `test_message_handler.py` gets two no-op methods (`complete_message`, `release_message`). No assertion changes.
- `.worktrees/` is already in `.git/info/exclude`. `.worktrees\whatsapp-outbound-gates\` is the artifact root only, not a git worktree.

## 1. Decisions for the open points (recorded in README and the final report, each swappable)

| Open point | Choice | How it stays swappable |
|---|---|---|
| Queue/hosting | MongoDB-backed worker, separate process `python -m app.workers.campaign_worker`, plus a `campaign-worker` service in compose. No Redis. Single active worker enforced by a Mongo lease lock. | The worker only talks to `campaigns.py` (claim, complete). A different queue replaces that module. |
| v1 template scope | Body text, optional text or image header, quick-reply and URL buttons. Anything else is rejected at create time with a clear error. | A single `SUPPORTED_COMPONENTS` list in `templates.py`. |
| Languages | English default (`en_US`). Language is a property of each template and is part of the unique key `(name, language)`. Contact `language` picks the variant if one exists, else the campaign's default language. | Config `DEFAULT_TEMPLATE_LANGUAGE`. |
| Admin interface | REST `/admin/*` with `X-API-Key` (`ADMIN_API_KEY`, constant-time compare, router returns 503 if unset) plus CLI `python -m app.cli`. | Both call the same service functions. |
| Send windows/scheduling | `schedule_at` plus a daily send window (default 09:00 to 21:00 in `SEND_WINDOW_TIMEZONE`, default `Asia/Kolkata`, per-contact `timezone` override). | Config only. |
| Alerting | `alerts.send_alert()` writes a log line plus an optional POST to `ALERT_WEBHOOK_URL` (Slack-compatible `{"text": ...}`). Never raises. | Replace one function. |
| Kill switch | `OUTBOUND_ENABLED=false` by default. The worker does nothing and `send` commands refuse until it is `true`. | Config. |
| Phone format | Strict E.164 (`+` and digits) unless `DEFAULT_COUNTRY_CODE` is set. | Config. |

## 2. Audit finding map (#1 to #25)

| # | Fixed in | Where (files) | Test |
|---|---|---|---|
| 1 Outbound IDs not stored | FEAT-006 + FEAT-007 | `outbound.py` writes outbound `messages` doc before and after send; `status.py` keys on wamid | `test_outbound_send.py`, `test_status.py` |
| 2 Status data dropped, no ordering | FEAT-002 + FEAT-007 | `models/states.py` rank, `status.py` history, errors, pricing | `test_states.py`, `test_status.py` |
| 3 No `button` handler | FEAT-007 | `message_handler.py` (+ explicit ignore branch for reaction, sticker, contacts, order, system, unsupported) | `test_flow_handover.py` |
| 4 Keyword-only flow, dead-end fallback | FEAT-007 | `flow.py`, `message_handler.py`: campaign-attributed or first-contact replies get welcome + menu once. Plain unknown text keeps the existing "type 'menu'" reply (existing test) | `test_flow_handover.py`, existing `test_message_handler.py` |
| 5 No opt-in/opt-out | FEAT-002 + FEAT-006 + FEAT-007 | `suppression.py`, `contacts.py`, `optout.py`, eligibility gate in `outbound.py` | `test_suppression.py`, `test_contacts.py`, `test_optout.py` |
| 6 Failures swallowed, claim before work | FEAT-002 + FEAT-004 + FEAT-007 | lease-based `claim_message`/`complete_message`/`release_message`; handler re-raises; `events.py` ledger; webhook returns 503 only if the event could not be persisted | `test_database.py`, `test_events.py`, `test_webhook.py` |
| 7 Inline sequential processing | FEAT-004 | persist raw event, ack 200, process in a background task, sweeper for stale events | `test_events.py` |
| 8 `change.field` ignored | FEAT-004 (+ handlers in 005, 006, 007) | `events.py` dispatch table | `test_events.py` |
| 9 BSUID | FEAT-002 + FEAT-007 | contact keyed on `bsuid` and/or phone; handler accepts `from_user_id`; replies use phone if present else BSUID as `recipient` | `test_contacts.py`, `test_flow_handover.py` |
| 10 App secret optional | FEAT-001 + FEAT-004 | `ALLOW_UNSIGNED_WEBHOOKS` flag; startup fails without `WHATSAPP_APP_SECRET` unless flag | `test_webhook.py`, `test_main.py` |
| 11 Starts without DB; health 200 | FEAT-004 | lifespan raises on DB failure; `/health` 503 when disconnected | `test_main.py` |
| 12 CORS `*` + credentials | FEAT-004 | origins from `ADMIN_ALLOWED_ORIGINS` (default none), no credentials | `test_main.py` |
| 13 Mongo exposed, no auth | FEAT-004 | compose: no host port, root credentials from env, `MONGODB_URL` from env | `docker compose config` if docker exists, else file review noted in findings |
| 14 PII in logs and storage | FEAT-002 + FEAT-004 + FEAT-007 | `utils/privacy.py` masking; no message text in logs; inbound docs store minimal fields with `expires_at` TTL; webhook event payload TTL | `test_privacy.py`, `test_database.py` |
| 15 Retry by HTTP status only | FEAT-003 | `meta_errors.py` classifier; `_send_request` retries only throttle codes with jitter; no blind retry on 5xx or timeout | `test_meta_errors.py`, `test_whatsapp.py` |
| 16 `send_template` minimal | FEAT-003 + FEAT-006 | `send_template(..., biz_opaque_callback_data)`; `outbound.py` payload builder with named and positional params, E.164 | `test_outbound_payload.py` |
| 17 Unused settings | FEAT-001 | remove `MAX_MESSAGE_LENGTH`, `RATE_LIMIT_MESSAGES`, `SESSION_TIMEOUT`; add the real send limits | `test_config.py` |
| 18 Token cached at init | FEAT-003 | token read from `settings` on every request; 190/401 raises alert | `test_whatsapp.py` |
| 19 Old dependencies | FEAT-001 | upgrade after `pip-audit`; `requirements-dev.txt`; remove duplicate `httpx` | `pip-audit` output recorded; full suite |
| 20 Dockerfile healthcheck | FEAT-004 | healthcheck uses `urllib.request` and checks status; image gets non-root as before | review (docker absent) |
| 21 `/health` leaks `str(e)` | FEAT-004 | generic message | `test_main.py` |
| 22 Indexes, utcnow, created_at overwrite | FEAT-002 | `ensure_indexes()`, tz-aware `clock.utcnow()`, `$setOnInsert` | `test_database.py` |
| 23 Demo `buttons`, starter help/info text | FEAT-007 | remove `buttons` demo and the starter "Built by BotDev" text; `help` and `info` describe this bot. Keeps `menu`, `hi` | `test_message_handler.py` (existing greeting tests unchanged) |
| 24 `response.json` on non-JSON | FEAT-003 | parse failure becomes a retryable 5xx `WhatsAppAPIError` with empty error dict | `test_whatsapp.py` |
| 25 README and API version | FEAT-008 | README rewritten for outbound, API version left configurable (`v26.0` default) and listed in the report as "to confirm against the live account via preflight" | review |

## 3. Phase map

| Plan phase | FEAT |
|---|---|
| 1 Harden inbound | 001, 002, 003, 004, 007 |
| 2 Data model | 002 |
| 3 Template management | 003 (client), 005 |
| 4 Send service | 003 (classifier), 006 |
| 5 Queue, limits, scheduling | 006 |
| 6 Status webhooks and reporting | 002 (state machine), 006 (account events), 007 (status, reporting) |
| 7 Reply handover | 007 |
| 8 Admin interface and CLI incl. preflight | 005 (preflight logic), 008 (REST + CLI wiring) |
| 9 Tests and docs | in every FEAT; docs in 008 |

## 4. Parallelism (file-disjoint analysis)

```
FEAT-001 -> FEAT-002 -> FEAT-003        serial, worktree whatsapp-outbound (touch shared files)
                           |
        +------------+-----+------+------------+
        v            v            v            v
     FEAT-004     FEAT-005     FEAT-006     FEAT-007      parallel, one worktree + branch each
     (inbound     (templates   (send,       (contacts,
      pipeline)    + preflight) worker)      status, flow)
        +------------+-----+------+------------+
                           v
              integrate (merge 4 branches, run suite)
                           v
                       FEAT-008 (admin API, CLI, docs)   serial
                           v
                 review/fix loop -> merge -> report
```

Track branches fork from the head of `whatsapp-outbound` after FEAT-003. Each runs in `c:\Dev-Drive\Whatsapp-Broadcast-\.worktrees\whatsapp-outbound-<track>` on branch `whatsapp-outbound-<track>`, with `<track>` one of `inbound`, `templates`, `send`, `contacts`. All use the same virtualenv (section 6).

| Track | Owns (nobody else edits these) |
|---|---|
| FEAT-004 inbound | `app/routers/webhook.py`, `app/main.py`, `app/services/events.py`, `app/utils/logger.py`, `deployment/Dockerfile`, `deployment/docker-compose.yml`, `tests/test_webhook.py`, `tests/test_events.py`, `tests/test_main.py` |
| FEAT-005 templates | `app/services/templates.py`, `app/services/preflight.py`, `tests/test_templates.py`, `tests/test_preflight.py`, `tests/fixtures/meta/template_*.json` |
| FEAT-006 send | `app/services/outbound.py`, `app/services/rate_limiter.py`, `app/services/campaigns.py`, `app/services/account_events.py`, `app/workers/__init__.py`, `app/workers/campaign_worker.py`, `tests/test_outbound_payload.py`, `tests/test_outbound_send.py`, `tests/test_rate_limiter.py`, `tests/test_campaigns.py`, `tests/test_campaign_worker.py`, `tests/test_account_events.py` |
| FEAT-007 contacts | `app/services/contacts.py`, `app/services/optout.py`, `app/services/status.py`, `app/services/flow.py`, `app/services/reporting.py`, `app/services/message_handler.py`, `tests/test_contacts.py`, `tests/test_optout.py`, `tests/test_status.py`, `tests/test_flow_handover.py`, `tests/test_reporting.py`, `tests/test_message_handler.py` |

The foundation (001 to 003) edits everything shared up front: `config.py`, `.env.example`, `requirements*.txt`, `database.py`, `whatsapp.py`, `tests/conftest.py`, `tests/fake_meta.py`, stub modules (`templates.py`, `account_events.py`, `optout.py` get a no-op function with the final name and signature, owned and overwritten by their track), the `message_handler.py` claim/complete/release change, and the `FakeDatabase` update. After that no file is written by two tracks. Merge conflicts are not expected. If git reports one, the integrate step resolves it in favor of the file owner.

Tracks talk only through three agreed surfaces, all fixed in section 5: Mongo document fields, the foundation modules, and the dispatch table in `events.py` (dotted-path strings resolved lazily, so track 004 does not import the others).

Within a track, items are serial. FEAT-008 starts only after the integrate step. If the workflow engine cannot run branches in parallel, run 004, 005, 006, 007 in that order in their own worktrees. The result is the same.

## 5. Shared contract (written by the foundation, used by every track)

**Collections** (names in `app/models/schemas.py` as `COL_*`): `messages`, `users` (kept, unused), `contacts`, `suppressions`, `templates`, `campaigns`, `campaign_recipients`, `webhook_events`, `account_state`, `worker_locks`.

Key fields (all timestamps are tz-aware UTC from `app.utils.clock.utcnow()`):
- `contacts`: `phone_e164` (unique, partial), `bsuid` (unique, partial), `name`, `country`, `language`, `timezone`, `attributes`, `opt_in{status: opted_in|pending|opted_out, categories[marketing|utility|authentication], source, consent_text, timestamp, evidence_ref}`, `opt_out{timestamp, reason, channel, scope: all|marketing}`, `suppressed` (bool), `suppressed_reason`, `marketing_blocked_until`, `last_inbound_at`, `last_outbound_at`, `last_campaign_wamid`, `welcomed_for_wamid`, `undeliverable_count`.
- `messages`: inbound docs keep `message_id`, `from`, `type`, `timestamp`, `data` (reduced), plus `direction="inbound"`, `expires_at`. Outbound docs: `direction="outbound"`, `client_ref="<campaign_id>:<recipient_id>"` (unique, partial), `wamid` (unique, partial), `to`, `template{name, language, category}`, `campaign_id`, `recipient_id`, `status`, `status_history[]`, `errors[]`, `pricing`, `counts_toward_limit`, `sent_at`.
- `campaign_recipients`: `campaign_id`, `contact_id`, `phone_e164`, `params`, `state`, `skip_reason`, `attempts`, `next_attempt_at`, `lease_until`, `claim_token`, `send_started_at`, `wamid`, `error{code, title, details, kind}`, `reply{at, payload}`. Unique `(campaign_id, contact_id)`.
- `webhook_events`: `event_id` (sha256 of raw body, unique), `state` (`received|processing|done|failed|dead`), `attempts`, `lease_until`, `last_error` (type name only), `payload`, `expires_at`.
- `account_state` (one doc, `_id="primary"`): `messaging_limit`, `quality_rating`, `circuit{open, reason, code, opened_at}`, `last_synced_at`.

**Recipient states** (`app/models/states.py`): `queued, sending, accepted, sent, delivered, read, failed, deferred, skipped, unknown, cancelled`. Message status rank: `accepted(0) < sent(1) < delivered(2) < read(3)`. `failed` is terminal except it never overwrites `delivered` or `read`. `read` without `delivered` is valid. A lower rank never overwrites a higher one. Functions: `next_message_status(current, incoming) -> Optional[str]` and `can_transition(from_state, to_state) -> bool`.

**Foundation function signatures** (names fixed so tracks can code against them before merging):
- `app.utils.phone`: `normalize_e164(raw: str, default_country_code: str = "") -> str` (raises `ValueError`), `to_wa_id(e164: str) -> str`.
- `app.utils.privacy`: `mask_phone(value: str) -> str`.
- `app.utils.clock`: `utcnow() -> datetime`.
- `app.services.database.Database`: `collection(name) -> Collection`, `ensure_indexes()`, `claim_message(message_id) -> bool` (true for new or expired-lease), `complete_message(message_id)`, `release_message(message_id)`. Existing method signatures stay.
- `app.services.suppression`: `suppress_contact(contact_id, reason, scope="all", source="")`, `is_suppressed(contact) -> bool`, `set_marketing_block(contact_id, until)`.
- `app.services.alerts`: `async send_alert(severity: str, title: str, detail: str = "") -> None`.
- `app.services.meta_errors`: `classify_meta_error(code: Optional[int], http_status: Optional[int] = None, subcode: Optional[int] = None) -> MetaErrorClass`, a frozen dataclass `(kind, retryable, defer_seconds, suppress, pause_all, alert, resync_templates)`. `kind` is one of `THROTTLE, DEFER_24H, OPT_OUT, UNDELIVERABLE, PAUSE_ALL, TEMPLATE_PAUSED, TEMPLATE_DISABLED, TEMPLATE_RESYNC, BUILDER_BUG, WINDOW_CLOSED, AUTH, TRANSIENT, FATAL`, mapped from section 3.3 of the audit.
- `app.services.whatsapp.WhatsAppService`: `post_message(payload) -> dict`, `send_template(to, template_name, language_code, components=None, biz_opaque_callback_data=None) -> dict`, `graph_get(path, params=None) -> dict`, `graph_post(path, json=None, data=None, headers=None) -> dict`, `graph_delete(path, params=None) -> dict`. Constructor takes optional `base_url`, `token`, `api_version`. `WhatsAppAPIError` gains `.code`, `.subcode`. Timeouts and `aiohttp.ClientError` propagate unchanged (the worker treats `aiohttp.ClientConnectorError` as "never sent", all others as "maybe sent").
- Dispatch targets in `events.py` (stubs provided): `app.services.templates.handle_template_event(field: str, value: dict)`, `app.services.account_events.handle_account_event(field: str, value: dict)`, `app.services.optout.handle_user_preferences(value: dict)`, `MessageHandler.process_message(message, value)` and `MessageHandler.process_status(status)`.
- Worker entry: `python -m app.workers.campaign_worker` (module has `main()` and `if __name__ == "__main__"`).
- Test fixtures (`tests/conftest.py`): `mongo` (autouse, installs `AsyncMongoMockClient` into `Database._client/_db` and awaits `ensure_indexes()`), `fake_meta` (an aiohttp `TestServer` from `tests/fake_meta.py`, with `settings.WHATSAPP_API_BASE_URL` pointed at it). `FakeMeta` routes: `POST /{v}/{phone}/messages`, `GET /{v}/{phone}`, `GET /{v}/{waba}`, `GET /{v}/{waba}/phone_numbers`, `GET /{v}/{waba}/subscribed_apps`, `POST /{v}/{waba}/subscribed_apps`, `GET|POST /{v}/{waba}/message_templates`, `DELETE /{v}/{waba}/message_templates`, `GET /{v}/debug_token`, `POST /{v}/{app}/uploads`, `POST /{v}/upload:{id}`. Behavior is injected with `fake_meta.queue_response(route, status, json)` and `fake_meta.set_handler(route, coro)`. Tracks never edit the file.

## 6. Environment

- Virtualenv outside every worktree: `c:\Dev-Drive\Whatsapp-Broadcast-\.worktrees\venv`, created by FEAT-001 with `python -m venv`. Interpreter: `c:\Dev-Drive\Whatsapp-Broadcast-\.worktrees\venv\Scripts\python.exe` (below: `$PY`).
- Test command, run from a worktree root: `& $PY -m pytest -q`. Install: `& $PY -m pip install -r requirements.txt -r requirements-dev.txt`.
- `tzdata` goes in `requirements.txt` (Windows has no IANA database, and `zoneinfo` needs it).
- No test touches the network or a real Mongo. No real credentials anywhere.

---

# Implementation Plan (ordered checklist)

## Foundation (serial, worktree `whatsapp-outbound`)

- [ ] 1. Set up the environment and test infrastructure (FEAT-001).
      Create the shared venv. Rewrite `requirements.txt` (runtime only, upgraded pins, add `tzdata`, drop the duplicate `httpx`) and create `requirements-dev.txt` (pytest, pytest-asyncio, pytest-cov, mongomock-motor, black, flake8, mypy, pip-audit). Run `pip-audit -r requirements.txt` and fix what it reports. Add `pytest.ini` (`testpaths = tests`, `asyncio_mode = strict`). In `app/config.py`: switch to `model_config = SettingsConfigDict(env_file=".env", case_sensitive=True, extra="ignore")`; give the four formerly required fields `""` defaults and move the check into `validate_whatsapp_configuration()` (add WABA id and verify token to it, so startup still fails on missing values); remove the three unused settings; add every new setting from section 1 and the list in `context.json` (`WHATSAPP_APP_ID`, `ALLOW_UNSIGNED_WEBHOOKS`, `ADMIN_API_KEY`, `ADMIN_ALLOWED_ORIGINS`, `TEST_SEND_ALLOWLIST`, `OUTBOUND_ENABLED`, send limits, window, retention, event retry knobs, `ALERT_WEBHOOK_URL`, `OPT_OUT_KEYWORDS`, `MONGO_ROOT_USERNAME`, `MONGO_ROOT_PASSWORD`). Extend `.env.example` with the same names and comments, no values. Create `tests/conftest.py` with a session-level `os.environ.setdefault` for the four fake credentials, before `app` imports. Add `tests/test_config.py` (startup validation, defaults, kill switch default false).
      Files: `requirements.txt`, `requirements-dev.txt`, `pytest.ini`, `app/config.py`, `.env.example`, `tests/conftest.py`, `tests/test_config.py`
      Verify: `& $PY -m pytest -q` run with no WHATSAPP_* env vars set shows all 25 old tests plus the new ones pass (the baseline failure is gone). `& $PY -m pip_audit -r requirements.txt` reports no known vulnerabilities, or lists each leftover with a reason in `findings`.

- [ ] 2. Build the data model and database layer (FEAT-002). Depends on 1.
      Create `app/utils/{clock,phone,privacy}.py`, `app/models/{schemas,states}.py`, `app/services/{suppression,alerts}.py`, and no-op stubs `app/services/templates.py` (`handle_template_event`), `app/services/account_events.py` (`handle_account_event`), `app/services/optout.py` (`handle_user_preferences`). Rework `app/services/database.py`: `collection()`, `ensure_indexes()` for every collection in section 5 (unique, partial, and TTL indexes per the contract), tz-aware timestamps, `$setOnInsert` for `created_at`, lease-based `claim_message`, new `complete_message` and `release_message`, `update_message_status` stays and gets a wamid-keyed variant. Call `ensure_indexes()` from `connect()`. Update `MessageHandler.process_message`: call `complete_message` after routing, `release_message` and re-raise on failure. Add the two no-op methods to `FakeDatabase` in `tests/test_message_handler.py`. Extend `tests/conftest.py` with the autouse `mongo` fixture.
      Files: `app/utils/clock.py`, `app/utils/phone.py`, `app/utils/privacy.py`, `app/models/schemas.py`, `app/models/states.py`, `app/services/database.py`, `app/services/suppression.py`, `app/services/alerts.py`, `app/services/templates.py`, `app/services/account_events.py`, `app/services/optout.py`, `app/services/message_handler.py`, `tests/conftest.py`, `tests/test_message_handler.py`, `tests/test_database.py`, `tests/test_states.py`, `tests/test_phone.py`, `tests/test_privacy.py`, `tests/test_suppression.py`, `tests/test_alerts.py`
      Verify: `& $PY -m pytest -q` passes. New tests cover the unique constraints, a claim that is repeatable after lease expiry and blocked while the lease is live, the status state machine (`delivered` then late `sent` stays `delivered`, `read` without `delivered`, `failed` after `read` ignored), E.164 normalization failures, and alert failures never raising.

- [ ] 3. Rework the Meta client and add the error classifier plus the fake Meta server (FEAT-003). Depends on 2.
      In `app/services/whatsapp.py`: read the token per request, add `post_message`, `graph_get/post/delete`, constructor overrides, `.code/.subcode` on `WhatsAppAPIError`, non-JSON response handling (retryable 5xx error), retry only when the classifier says THROTTLE (jittered, honors `Retry-After`), no blind retry on 5xx or timeout, `send_template` with `biz_opaque_callback_data`. Keep `_send_request(payload, url=None)` and the raw `asyncio.TimeoutError`. Raise an alert on code 190 or HTTP 401. Create `app/services/meta_errors.py` with the table from audit section 3.3. Create `tests/fake_meta.py` and the `fake_meta` fixture.
      Files: `app/services/whatsapp.py`, `app/services/meta_errors.py`, `tests/fake_meta.py`, `tests/conftest.py`, `tests/test_meta_errors.py`, `tests/test_whatsapp.py`, `tests/test_fake_meta.py`
      Verify: `& $PY -m pytest -q` passes. `test_meta_errors.py` has one parametrized case for every code in the audit table (130429, 80007, 131056, 131047, 131049, 131050, 131048, 131026, 131042, 132000, 132001, 132007, 132012, 132015, 132016, 190, 368) plus unknown codes, 5xx without code, and `None`.

## Parallel tracks (each in its own worktree, section 4)

- [ ] 4. Inbound pipeline and hardening (FEAT-004), worktree `whatsapp-outbound-inbound`.
      `events.py`: store the raw event first (`webhook_events`, unique by hash, duplicate delivery of the same body is acknowledged without re-processing unless the earlier attempt failed), then process in a FastAPI `BackgroundTasks` job with a lease. Dispatch on `change.field` through a table of dotted-path strings (`messages` -> handler, `statuses` inside `messages`, `message_template_status_update`, `message_template_quality_update` -> templates, `phone_number_quality_update`, `account_update`, `account_alerts`, `business_capability_update` -> account_events, `user_preferences` -> optout). Retry failures with attempt count up to `EVENT_MAX_ATTEMPTS`, then `dead` plus an alert. `reprocess_pending()` sweeper started from the app lifespan every `EVENT_RETRY_INTERVAL_SECONDS`. If persisting the event fails, return 503 so Meta redelivers. Switch `main.py` to a lifespan, fail startup when the DB is unreachable or the app secret is missing without `ALLOW_UNSIGNED_WEBHOOKS`, `/health` returns 503 when disconnected with a generic body, CORS from config without credentials. `webhook.py`: signature required unless the flag is set, keep the module-level `message_handler` and the call shape `process_message(message, value)` / `process_status(status)`. Log masking uses `mask_phone`. Dockerfile healthcheck via `urllib`. Compose: remove the Mongo port, add root credentials from env, `MONGODB_URL` from env, add a `campaign-worker` service running `python -m app.workers.campaign_worker`.
      Files: `app/routers/webhook.py`, `app/main.py`, `app/services/events.py`, `app/utils/logger.py`, `deployment/Dockerfile`, `deployment/docker-compose.yml`, `tests/test_webhook.py`, `tests/test_events.py`, `tests/test_main.py`
      Verify: `& $PY -m pytest -q` passes. New tests: the same body posted twice is processed once; a handler that raises on the first attempt leaves the event `failed`, and `reprocess_pending()` completes it without a second reply; a simulated crash (event left in `processing` with an expired lease) is picked up; a failed persist returns 503; unsigned requests are rejected unless the flag is set; `/health` 503 and generic body. All existing webhook tests still pass.

- [ ] 5. Template management and the preflight service (FEAT-005), worktree `whatsapp-outbound-templates`.
      `templates.py`: `sync_templates()` (paginated `GET /{waba}/message_templates`, upsert by `(name, language)`), `create_template(spec)` (validates the v1 component set, example values, name rule, builds the Meta body incl. named and positional parameters, quick-reply and URL buttons, text and image header), `upload_header_media(path)` (Resumable Upload), `get_template_status`, `delete_template`, variable extraction (`variables[]`, `parameter_format`), `handle_template_event(field, value)` updating status and quality and alerting on `PAUSED/DISABLED/REJECTED` (overwrites the stub). `preflight.py`: `run_preflight() -> PreflightReport` of `Check(name, status PASS|FAIL|WARN|SKIP, detail)` covering every item in the brief: env set (token, WABA id, phone id, app id, app secret, verify token; names only, never values), `debug_token` validity, expiry and scopes (`whatsapp_business_messaging`, `whatsapp_business_management`), phone number id belongs to the WABA, phone status, quality rating, `whatsapp_business_manager_messaging_limit`, WABA `account_review_status` and business verification where exposed, payment status reported as WARN "not exposed by the API, check WhatsApp Manager", `subscribed_apps` containing this app and its subscribed fields compared with the required list, template list with status, category, language and quality. A failed call degrades to FAIL with the Meta error code, never a crash. `report.exit_code` is non-zero on any FAIL. Confirm each Graph field name against Meta's current docs with `web_fetch` while coding and record the check in `findings`.
      Files: `app/services/templates.py`, `app/services/preflight.py`, `tests/test_templates.py`, `tests/test_preflight.py`, `tests/fixtures/meta/template_status_update.json`, `tests/fixtures/meta/template_quality_update.json`
      Verify: `& $PY -m pytest -q` passes. Preflight tests run against `fake_meta` for an all-green account, an expired token, a wrong phone-WABA pair, a WABA with no subscription, missing scopes, a throttled Graph call, and missing env vars.

- [ ] 6. Send service, rate limiting, campaign worker and account events (FEAT-006), worktree `whatsapp-outbound-send`.
      `outbound.py`: `build_template_payload(contact, template, params, campaign_id, recipient_id)` (positional and named, header image link, button URL suffix parameters, `biz_opaque_callback_data="<campaign_id>:<recipient_id>"`); `check_eligibility(contact, template, now) -> (bool, reason)` (opted in for the template category, not suppressed or opted out, `marketing_blocked_until` passed, template `APPROVED` and not paused, language present, parameter count matches, E.164 valid, marketing to `+1` numbers blocked by `BLOCK_MARKETING_TO_US_NUMBERS`); `send_template_message(...)` (write outbound doc with `sending` before the call, write `wamid` and `message_status` after, classify errors via `classify_meta_error`, apply suppression on 131050 and repeated 131026, `set_marketing_block` on 131049, trip the circuit and alert on 131048, 131042, 190, 368). `rate_limiter.py`: global token bucket, per-recipient 6 s pacing, daily unique-recipient budget (`messaging_limit` from `account_state`, else `DAILY_LIMIT_FALLBACK`, times `DAILY_LIMIT_SAFETY_MARGIN`, counted over a moving 24 h across campaigns from outbound docs with `counts_toward_limit`), backoff `4^X` with jitter, send window and timezone. `campaigns.py`: create, `enqueue_audience` (idempotent via the unique index), `dry_run` (counts, skip reasons, estimated budget fit, never calls Meta), start, pause, cancel, `claim_next_recipient` (atomic `find_one_and_update`, honors `next_attempt_at`, `lease_until`, `claim_token`), `mark_send_started`, `recover_stale_leases` (a stale `sending` row with no `send_started_at` goes back to `queued`; one with it set goes to `unknown`, never auto-resent), `reconcile_unknown` (a status webhook carrying the opaque data sets `wamid`; after `UNKNOWN_RECONCILE_MINUTES` the row stays `unknown` for an operator). `account_events.py`: `handle_account_event` stores quality and tier changes, opens or closes the circuit, alerts. `campaign_worker.py`: loop with the Mongo lease lock, kill switch, circuit check, graceful stop, `main()`.
      Files: `app/services/outbound.py`, `app/services/rate_limiter.py`, `app/services/campaigns.py`, `app/services/account_events.py`, `app/workers/__init__.py`, `app/workers/campaign_worker.py`, `tests/test_outbound_payload.py`, `tests/test_outbound_send.py`, `tests/test_rate_limiter.py`, `tests/test_campaigns.py`, `tests/test_campaign_worker.py`, `tests/test_account_events.py`
      Verify: `& $PY -m pytest -q` passes. Required tests: payload builder against Meta's documented positional and named examples; eligibility blocks a contact without opt-in for the template category; rate limiter and daily budget with an injected clock; worker idempotency (two workers racing on one recipient send exactly once; a crash simulated before `send_started_at` re-queues and sends once; a crash simulated after the HTTP call but before the `wamid` write ends in `unknown` with exactly one request recorded by `fake_meta`, and a later status webhook resolves it; no recipient is lost); throttle, 131049, 131050, 5xx and timeout paths against `fake_meta`; circuit breaker pauses everything; kill switch.

- [ ] 7. Contacts, opt-in/out, status tracking, reply handover and reporting (FEAT-007), worktree `whatsapp-outbound-contacts`.
      `contacts.py`: upsert by phone or BSUID, `record_opt_in(...)`, `import_csv(text_or_path, source_hint)` returning `ImportResult(accepted, rejected[{row, reason}])` (rejects rows with no `opt_in_source`, `opt_in_consent_text`, `opt_in_timestamp`, or categories, or with an invalid phone), `last_inbound_at` update. `optout.py`: keyword detection from `OPT_OUT_KEYWORDS` (case and whitespace insensitive, exact match, so "stop talking nonsense" does not trigger), `apply_opt_out(contact, channel)` that suppresses and sends exactly one confirmation, `handle_user_preferences(value)` for stop and resume (overwrites the stub). `status.py`: `process_status(status)` using the state machine, writes outbound `messages` and `campaign_recipients`, stores errors, pricing and timestamps, deduplicates replays by `(wamid, status)`, applies the error classifier to `failed` events, resolves `unknown` recipients via `biz_opaque_callback_data`. `flow.py`: extract `WELCOME_MESSAGE`, `MENU_OPTIONS`, `send_main_menu` from the handler (names re-exported from `message_handler` so existing imports keep working), plus `route_selection`. `message_handler.py`: keep the public methods used by the tests; add the `button` branch (payload to flow action; `stop` payload opts out), identity by phone or BSUID, campaign attribution via `context.id` -> outbound wamid, welcome + menu once for campaign-attributed or first-contact replies, STOP keyword check before the keyword switch, explicit ignore branches for reaction, sticker, contacts, order, system, unsupported, removal of the `buttons` demo and starter text, reduced stored data and no message text or full numbers in logs. `reporting.py`: `campaign_report(campaign_id)` with counts by state, failures by code, cost from `pricing`, reply count, and template quality.
      Files: `app/services/contacts.py`, `app/services/optout.py`, `app/services/status.py`, `app/services/flow.py`, `app/services/reporting.py`, `app/services/message_handler.py`, `tests/test_contacts.py`, `tests/test_optout.py`, `tests/test_status.py`, `tests/test_flow_handover.py`, `tests/test_reporting.py`, `tests/test_message_handler.py`
      Verify: `& $PY -m pytest -q` passes, and the existing greeting, menu-selection, unknown-input and mark-as-read tests still pass without assertion changes. New tests: CSV rows without evidence rejected; STOP, "Stop", " unsubscribe " suppress and send one confirmation; a second STOP sends nothing more; `button` payload `shop_now` replies with the `MENU_OPTIONS` text; button tap with `context.id` matching a campaign wamid records attribution; status replays and out-of-order statuses are idempotent; `failed` with 131050 suppresses the contact.

## Integration and finishing (serial)

- [ ] 8. Integrate the four track branches into `whatsapp-outbound` (workflow step).
      In the main worktree merge `whatsapp-outbound-inbound`, `-templates`, `-send`, `-contacts` one at a time with `git merge --no-ff`. Run the full suite after the last one and fix seams (import cycles, the dispatch table resolving every target, compose `campaign-worker` command matching the module).
      Verify: `& $PY -m pytest -q` passes in `c:\Dev-Drive\Whatsapp-Broadcast-\.worktrees\whatsapp-outbound`.

- [ ] 9. Admin REST API, CLI, docs (FEAT-008). Depends on 8.
      `app/routers/admin.py` (API key dependency, 503 when unset): templates list, sync, create; contacts import (CSV upload); campaign create, dry-run, start, pause, cancel, report; single test send to an allowlisted number. Mount it in `main.py`. `app/cli.py` (`python -m app.cli <command>`): `preflight [--json]`, `templates sync|list|create --file|submit`, `send-test --to --template --language --param ...` (refuses numbers outside `TEST_SEND_ALLOWLIST`, refuses when `OUTBOUND_ENABLED` is false), `contacts import --file`, `campaign create|dry-run|start|pause|cancel|report`, `worker`. The CLI must start with no credentials set, so `preflight` can report them as FAIL. README: replace the starter text, document the outbound flow, every env var, the Meta-side setup the user still has to do, the chosen options from section 1, preflight and first test send commands, rollout order, and the facts from audit section 4 that affect operations. Update `docs/meta-whatsapp-api-research.md` with the new sources. Update CONTRIBUTING's setup and test commands. Confirm `.env.example` lists every variable the code reads.
      Files: `app/routers/admin.py`, `app/cli.py`, `app/main.py`, `README.md`, `docs/meta-whatsapp-api-research.md`, `CONTRIBUTING.md`, `.env.example`, `tests/test_admin_api.py`, `tests/test_cli.py`
      Verify: `& $PY -m pytest -q` passes. `tests/test_cli.py` runs `python -m app.cli preflight` in a subprocess against `fake_meta` with env pointing at it (exit 0 on green, non-zero on a broken token), and runs `send-test` against `fake_meta`. `tests/test_admin_api.py` checks 401 without a key, 503 with no key configured, dry-run never reaches `fake_meta`, and CSV import rejection.

- [ ] 10. Review and fix loop (at most 2 iterations), then merge, then report.
      The fixer runs the full suite, `pip-audit`, and cross-checks the audit map in section 2 against the code. The reviewer writes `verdict.json`. The merge step runs the full suite, rebases onto main's tip, reruns it, and only then runs `git -C c:\Dev-Drive\Whatsapp-Broadcast- merge --ff-only whatsapp-outbound`. The report step writes `c:\Dev-Drive\Whatsapp-Broadcast-\.agents\tasks\whatsapp-outbound-implementation-report.md`.

## Digest

Commands (verified): Python 3.15.2 is the only interpreter (`py -0`). Venv install of the starting pins works. `& $PY -m pytest -q` from the worktree root ran 25 passed with the four env vars set, and 3 collection errors without them. No Docker on this machine (`Get-Command docker` is empty), so compose and Dockerfile changes are reviewed, not built.

| File | Block to change | Covered by | Verified |
|---|---|---|---|
| `app/config.py` | `class Settings` fields and `class Config`; `validate_whatsapp_configuration`; `get_whatsapp_api_url()` | `tests/test_config.py` (new) | Four required fields currently have no default. Unused: `MAX_MESSAGE_LENGTH`, `RATE_LIMIT_MESSAGES`, `SESSION_TIMEOUT`. |
| `app/services/database.py` | `connect()` (only one index today), `save_message` (overwrites `created_at`), `claim_message` (insert, no lease), `update_message_status` (matches `message_id`), `utcnow()` calls throughout | `tests/test_database.py` (new) | Read in full. No existing Database tests. |
| `app/services/whatsapp.py` | `WhatsAppService.__init__` (headers cached), `send_template`, `_send_request` (retry on 429/5xx, `response.json(content_type=None)`), `subscribe_waba`, class `WhatsAppAPIError` | `tests/test_whatsapp.py`, `tests/test_meta_errors.py` (new) | Existing tests pin `_send_request(payload)`, `_session.post`, raw `asyncio.TimeoutError`, `.status`, `.error`. |
| `app/services/message_handler.py` | `process_message` (claims first, swallows exceptions, ignores `button`), `handle_text_message` (keyword switch, `buttons` demo, `help`, `info`, fallback), `handle_interactive_message`, `send_main_menu`, `process_status` (calls `update_message_status` only) | `tests/test_message_handler.py`, `tests/test_flow_handover.py`, `tests/test_status.py` | Existing tests call `handle_text_message(message, from_number)` and `handle_interactive_message(...)` directly, replace `handler.db` and `handler.whatsapp` with fakes. |
| `app/routers/webhook.py` | `receive_message` (signature only if secret or production; inline processing in a bare `try/except`; `message_handler` module global), `verify_signature` | `tests/test_webhook.py`, `tests/test_events.py` | Existing tests replace `webhook.message_handler`, post unsigned bodies, expect 200 and handler calls on return. |
| `app/main.py` | `app.add_middleware(CORSMiddleware, allow_origins=["*"], ...)`, `@app.on_event("startup")` (swallows DB failure), `@app.on_event("shutdown")`, `health_check` (200 even when disconnected, returns `str(e)`) | `tests/test_main.py` (new) | `TestClient(app)` is used without a lifespan in `test_webhook.py`; keep imports side-effect free. |
| `deployment/docker-compose.yml` | `mongodb.ports`, `whatsapp-bot.environment.MONGODB_URL`, add `campaign-worker` | review | Mongo has `27017:27017` and no auth. |
| `deployment/Dockerfile` | `HEALTHCHECK` line (imports `requests`, not installed); `FROM python:3.11-slim` | review | Docker not available locally. |
| `requirements.txt` | whole file; test and dev tools mixed into runtime; `httpx` twice | `pip-audit`, full suite | Probe venv installed the starting pins on 3.15. |
| `tests/test_message_handler.py` | `FakeDatabase` class only (add `complete_message`, `release_message`) | itself | Assertions unchanged. |
| `README.md`, `.env.example`, `docs/meta-whatsapp-api-research.md`, `CONTRIBUTING.md` | whole-file edits for outbound docs | review | `.env.example` exists with the Meta, Mongo and app variables; extended, never filled with values. |
| New files | everything listed under the track tables in section 4 and the foundation list in items 1 to 3 | tests named in each item | Collections, field names and function signatures are fixed in section 5. |

Audit coverage: all 25 findings are mapped in section 2. None is left unfixed. Where a fix is partial (#4 keeps the old fallback for plain unknown text because an existing test requires it; #13 and #20 cannot be built without Docker; #25 API version cannot be verified without credentials) the final report states it.
