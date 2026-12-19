# WhatsApp Outbound (Template) Messaging: Audit and Plan

Repo: `c:\Dev-Drive\Whatsapp-Broadcast-` (FastAPI + aiohttp + MongoDB/motor, Meta WhatsApp Cloud API direct). One commit: `fddd997 "Step before outbound"`.
Scope of this report: read-only audit, skill discovery, platform-fact verification, plan. Nothing was implemented, installed or changed except this file.

---

## 1. Summary

**Answer to the question asked:** Yes. WhatsApp only allows approved template messages outside the 24-hour customer service window, so cold/business-initiated outbound must be template-based. Meta's own docs say so ("Template messages are the only type of message that can be sent to WhatsApp users outside of a customer service window") and also require opt-in before sending templates. That means "cold" outreach to people who never opted in is not policy-compliant on the official API, whatever the template says. The plan below therefore needs an opt-in source (open decision #3).

**State of the code:**
- It is a small, tidy starter (about 700 lines of app code, 3 test files). Inbound path (verify webhook, check signature, dedupe by message id, reply to "hi/hello/hey" with a welcome plus list menu) works as designed and is tested with fakes.
- It has **no outbound capability beyond a bare `send_template()` helper that nothing calls** (`app/services/whatsapp.py:136-148`). There is no template management, no contacts, no opt-in/opt-out, no campaign/queue, no outbound message record, and no working delivery-status tracking.
- The inbound flow does not check the 24h window, but it works because every reply is to a message the user just sent. It breaks as soon as outbound exists, because (a) replies to a template arrive as `type: "button"` or arbitrary text, which the handler does not route, and (b) "STOP" gets a menu reply.

**Top findings (details in section 3):**
1. **High:** Outbound message IDs are never stored, so delivery/read/failed webhooks update nothing (`message_handler.py:298-316`, `database.py:117-154`). Error codes (131049, 131050, 131026, 132xxx) are dropped. Status tracking is effectively non-functional.
2. **High:** Template quick-reply taps arrive as `type: "button"`; the handler has no branch for it (`message_handler.py:76-91`). Free-text replies to a template fall through to "Please select an option" (`:162-166`). The cold-outreach-to-existing-flow handover would silently fail.
3. **High:** No opt-in/opt-out model at all; typing STOP gets a canned reply (`:162-166`). `users` helpers exist but are never called (`database.py:186-275`).
4. **High:** Webhook swallows all processing errors and always returns 200, and the DB claim is made before work is done, so a crash after the claim loses the message permanently (`webhook.py:52-65`, `message_handler.py:55`, `:93-94`). Startup also continues when MongoDB is down (`main.py:47-53`).
5. **Medium:** Inbound identity assumes a phone number in `from`; Meta's BSUID/username rollout can omit it (`message_handler.py:47-53`).
6. **Medium:** Signature check is skipped when `WHATSAPP_APP_SECRET` is empty outside production (`webhook.py:36`); MongoDB is published on 0.0.0.0:27017 without auth in compose (`docker-compose.yml:34-35`); PII (full message text, phone numbers) is logged and stored with no retention (`message_handler.py:59, 67-73, 107`).
7. **Medium:** Dependencies are pinned at early-2024 versions (fastapi 0.109.0, aiohttp 3.9.1, python-multipart 0.0.6) and likely carry published advisories. I did not run an audit tool (see section 3 notes).

I could not run the test suite: `pytest` is not installed in the local Python (3.15.2) and I was told not to install anything. Treat the tests as "not run by me".

---

## 2. Relevant skills found

### 2a. Skills already available in this session
No WhatsApp-specific skill. Adjacent ones:
| Skill | Relevance |
|---|---|
| `aws-messaging-and-streaming` | Only if the user picks AWS: routes WhatsApp/SMS/push channels to AWS End User Messaging; also covers SQS/SNS/EventBridge for the send queue. Relevant to open decisions #1 and #5. |
| `aws-serverless`, `aws-containers`, `aws-database` | Relevant only if hosting/queue choice goes to AWS. |
| `prompt-library-for-startups`, `architect-for-startups` | Generic; not WhatsApp-specific. |
| `copywriting` | Useful later for writing the template body text (marketing vs utility wording). |
| `find-skills` | Used for discovery below. |

### 2b. Skills found via `npx skills find` (none installed)
Search terms: whatsapp; whatsapp business api; whatsapp template messages; whatsapp broadcast; whatsapp cloud api; outbound messaging opt-in compliance. Install counts are from the CLI output. I read the skills.sh summary page for the four marked (P); star counts were not checked, so treat quality as unverified.

| Skill (owner/repo@skill) | Installs | Covers | Relevant here? |
|---|---|---|---|
| `bellopushon/whatsapp-cloud-api@whatsapp-cloud-api` (P) | 863 | Cloud API sending (text/media/templates/interactive), webhooks, template messages and conversation windows, E.164 formatting, error/status debugging, Coexistence | **Best fit.** Same stack as this repo (direct Cloud API). Low install count, unknown author; review its content before use. |
| `zavudev/zavu-skills@whatsapp-templates` (P) | 303 | When templates are required, categories, creating/managing/sending templates | Relevant to the template content/category part. Written for the Zavu vendor API, so only the concepts transfer. |
| `zavudev/zavu-skills@broadcast-campaign` | 275 | Broadcast campaigns | Concept reference only; vendor-specific. |
| `claude-office-skills/skills@whatsapp-automation` (P) | 7.1K | Chatbot flows, notifications, broadcast; based on n8n templates | Generic and n8n-oriented; little that applies to a FastAPI codebase. |
| `gokapso/agent-skills@automate-whatsapp` (P), `@integrate-whatsapp`, `@observe-whatsapp` | 5.4K / 6.2K / 5K | Kapso platform workflows, CLI/MCP | Only relevant if the user chooses Kapso as the provider (open decision #1). Not for a direct Cloud API codebase. |
| `arnabbagxd/brand-building-skills@whatsapp-marketing` | 2.6K | WhatsApp marketing strategy | Possibly useful for campaign/opt-in content strategy; not code. |
| `lusor-ai/lusor@whatsapp` | 2.6K | General WhatsApp | Not checked in detail. |
| `sickn33/agentic-awesome-skills@whatsapp-cloud-api` | 61 | Cloud API | Low adoption; overlaps the bellopushon skill. |
| `sickn33/agentic-awesome-skills@twilio-communications` | 1K | Twilio | Only if the provider becomes Twilio. |
| `sinch/skills@sinch-whatsapp`, `green-api/...@green-api-whatsapp-business`, `forcedotcom/sf-skills@service-de-waba-integrate`, `getnexor-ai/...@whatsapp-management`, `davepoon/buildwithclaude@ops-whatsapp-biz`, `adamriofc/...@whatsapp-broadcast`, `ahmadhussain0335/...@socialkit-whatsapp-broadcast`, `guisa17/...`, `kursku/...`, `kevinzai/cc-commander@whatsapp-cloud-api` | 2 to 665 | Vendor-specific or tiny adoption | Not recommended (vendor lock-in or under 100 installs). |
| `sales-skills/sales@sales-sms-marketing`, `finsilabs/awesome-ecommerce-skills@sms-marketing` | 41 / 96 | SMS opt-in/compliance patterns | Opt-in/TCPA-style ideas only; not WhatsApp, US-centric. |

**No skill found specifically covering WhatsApp opt-in compliance.** The official Meta docs (section 4) are the better source for that.

**Recommendation (not installed):** if you want one, `bellopushon/whatsapp-cloud-api@whatsapp-cloud-api` is the closest match; install command would be `npx skills add bellopushon/whatsapp-cloud-api@whatsapp-cloud-api`. Read its SKILL.md first. It is optional: the plan below does not depend on it.

---

## 3. Audit findings

Severity is relative to the goal of adding outbound/bulk messaging. "Today" notes where it already matters for the current inbound-only bot.

### 3.1 Findings table

| # | Sev | File:line | Issue | Fix recommendation |
|---|---|---|---|---|
| 1 | High | `app/services/message_handler.py:298-316`, `app/services/database.py:117-154`, `message_handler.py:62,67-73,124-296` | **Outbound IDs are never stored.** Every send returns Meta's `messages[0].id`, but the handler discards it. The `messages` collection holds only inbound docs, so `update_message_status` (`update_one` on `message_id`) matches nothing for outbound statuses and returns False silently. | Persist every outbound send (wamid, to, template name, category, campaign id, `sent_at`) before/at send time. Key statuses on wamid. |
| 2 | High | `message_handler.py:306-313`, `database.py:139-143` | Status handler keeps only `status` and `timestamp`. The `errors[]` array (code/title/details), `pricing`, `recipient_id`, `biz_opaque_callback_data` are dropped. No monotonic ordering, so a late `sent` can overwrite `read`. Webhook `failed` errors are never acted on. | Store a status history with error code and details; apply a state machine (accepted < sent < delivered < read; failed is terminal). Branch on error code (see 3.3). |
| 3 | High | `message_handler.py:76-91` | **No handler for `type: "button"`** (quick-reply tap on a template). Falls to "Unsupported message type" and nothing is sent. Also no branch for `reaction`, `sticker`, `contacts`, `order`, `system`, `unsupported`. Verified shape in Meta docs: `messages[].type="button"`, `button.payload`/`button.text`, `context.id` = the template's wamid. | Add a `button` branch; use `context.id` to attribute to the campaign recipient and `button.payload` to route into the flow. Log+ignore other types explicitly. |
| 4 | High | `message_handler.py:109, 162-166` | **Flow is keyword-triggered only** (`hi/hello/hey`). Any other first message, including "Yes", "Interested", or a template reply, gets "Please select an option from the menu, or type 'menu'". For cold outreach this is the wrong first reply. | When an inbound message arrives whose `context.id` maps to an outbound campaign message, or the contact has no prior session, send the welcome + menu. Replace the dead-end fallback. |
| 5 | High | `message_handler.py:162-166`; `database.py:186-275` (unused); `grep` shows `save_user`, `get_user`, `update_user_session` have zero callers | **No opt-in/opt-out handling.** "STOP", "unsubscribe", "stop messages" produce the generic reply. No contact record, consent timestamp, source, or suppression list. Meta says honor opt-out requests and that users can also stop marketing from the WhatsApp UI (error 131050 on later sends). | Add `contacts` with `opt_in` (status, source, text shown, timestamp, per-category) and a suppression check before every template send; handle STOP keywords (and localized variants) and `user_preferences` webhook; confirm opt-out with a single message. |
| 6 | High | `app/routers/webhook.py:52-65`; `message_handler.py:55, 93-94` | **Failures are swallowed and webhook always returns 200.** `claim_message` inserts the dedupe doc first (`database.py:85-90`); if the handler then throws (DB, Meta API, bug), the error is logged and the message is never retried (Meta will not redeliver because it got 200; local claim blocks reprocessing anyway). `processing: True` is never cleared. | Record processing state (`claimed -> done/failed`), retry or dead-letter failed events, and return 5xx only when you want Meta to redeliver (Meta retries up to 7 days). Better: persist the raw event, return 200 fast, process from a worker. |
| 7 | High | `webhook.py:52-61` | **Inline, sequential processing in the request.** Each inbound message does `mark_as_read` + DB writes + 1 to 2 Meta calls before the 200. Meta's throughput doc says webhook servers must handle about 3x the outbound volume in status events with median latency under 250 ms. A campaign will produce status webhooks (sent/delivered/read) per message. | Make the handler enqueue-and-ack: write the event to Mongo/queue, return 200 immediately, process asynchronously. Batch status writes. |
| 8 | Med | `webhook.py:53-61` | Only `messages`, `statuses`, `errors` are read; `change.field` is never checked. Template and account events are silently ignored: `message_template_status_update`, `message_template_quality_update`, `phone_number_quality_update`, `account_update`, `account_alerts`, `business_capability_update`, `user_preferences`. | Dispatch on `change["field"]`. Subscribe the app to these fields in the dashboard. |
| 9 | Med | `message_handler.py:47-53` | Inbound sender is taken from `message["from"]`; messages without it are dropped. Meta's BSUID rollout means `from`/`wa_id` can be absent when a user adopts a username; payloads then carry `from_user_id` (BSUID). Meta states BSUID support is required to avoid losing the ability to process messages. | Key contacts on BSUID where present, store both phone and BSUID, and send using whichever is available. Check the exact cut-over dates in Meta's changelog before deploying. |
| 10 | Med | `webhook.py:36`; `config.py:17,43-55` | Signature verification is skipped unless `WHATSAPP_APP_SECRET` is set or `ENVIRONMENT=production`. `validate_whatsapp_configuration` does not require the app secret. `.env.example` leaves it blank. In dev with a public tunnel, unauthenticated forged webhooks are accepted. Production fails closed (good: `verify_signature` returns False without secret, `webhook.py:70-71`). | Require `WHATSAPP_APP_SECRET` at startup in every environment except an explicit `ALLOW_UNSIGNED_WEBHOOKS=true` dev flag. |
| 11 | Med | `app/main.py:47-53` | If MongoDB is unreachable at startup the error is logged and the app keeps running. All inbound messages then fail inside `claim_message` and are lost (see #6). | Fail startup (or readiness) when the DB is down; make `/health` return 503 for `disconnected` (`main.py:93-100` returns 200 either way). |
| 12 | Med | `app/main.py:29-35` | CORS `allow_origins=["*"]` with `allow_credentials=True`. Harmless for webhooks today but dangerous once an admin/campaign API is added. | Restrict origins; do not combine with credentials. |
| 13 | Med | `deployment/docker-compose.yml:34-35, 19` | MongoDB published on host port 27017 with no authentication; app connects without credentials (`MONGODB_URL=mongodb://mongodb:27017`, hard-coded, ignoring `.env`). This DB will hold phone numbers and consent data. | Remove the port mapping, enable auth, supply credentials via secrets. |
| 14 | Med | `message_handler.py:59, 67-73, 107`; `database.py:65-80` | PII: logs sender number and full message text at INFO; stores the entire raw webhook payload (including location/media metadata) with no TTL. For an India-based business (brand is "Indian Kitchen Foods"), data-protection rules apply; I did not verify specific legal duties. | Mask numbers in logs, drop text from logs, store minimal fields, add retention TTL index. Confirm obligations with counsel. |
| 15 | Med | `app/services/whatsapp.py:166-193`, `:183` | Retry decision is by HTTP status only (`429/5xx`). Meta throttling is signalled by error `code` (130429, 131056, 80007) and the response may not be 429. `Retry-After` is ignored; backoff is `2**attempt` with max 1 retry; Meta's pair-limit guidance is `4^X` seconds. Retrying a `POST /messages` after a 5xx can duplicate a send (no idempotency key on this endpoint in the docs I read). | Add a code-based error classifier (3.3). Retry only throttling codes with jittered backoff; for 5xx/timeouts on sends, record as "unknown" and reconcile via status webhook instead of blind retry. |
| 16 | Med | `whatsapp.py:136-148` | `send_template` is minimal: default `language_code="en_US"` hard-coded (`:140`), no validation of components, no `parameter_name` support for named-parameter templates, no `biz_opaque_callback_data` (the field that echoes back in status webhooks and is ideal for campaign correlation), no E.164/digit normalisation of `to`, result not persisted, never called. | Rebuild as a template-send service (section 5). |
| 17 | Med | `app/config.py:33-35` | `MAX_MESSAGE_LENGTH`, `RATE_LIMIT_MESSAGES` (60/min), `SESSION_TIMEOUT` are defined, never read (grep: zero usages). README implies rate limiting that does not exist. No outbound rate limiter exists. 60/min would also be far below the 80 messages/second default throughput. | Remove or implement. Rate limiting for outbound is a core item of the plan. |
| 18 | Med | `app/services/whatsapp.py:29-33, 15` ; `webhook.py:15` | `WhatsAppService` captures the token into `self.headers` at construction; `MessageHandler()` is built at import time. Token rotation needs a restart. A 401/190 (expired token) is only logged. Dev uses a temporary token (README says they expire). | Read token per request from a secret source; raise an alert on code 190/401. |
| 19 | Med | `requirements.txt` | Old pins: `fastapi==0.109.0`, `aiohttp==3.9.1`, `python-multipart==0.0.6`, `uvicorn==0.27.0`, `pymongo==4.6.1`. These versions predate several published security fixes (I recall advisories for python-multipart and aiohttp but did not verify here). Test tools (`pytest`, `black`, `mypy`) are in the runtime file; `httpx` listed twice (`:9`, `:23`). | Run `pip-audit` and upgrade; split `requirements-dev.txt`. |
| 20 | Low | `deployment/Dockerfile:40` | HEALTHCHECK runs `python -c "import requests..."` but `requests` is not in `requirements.txt`, so the check always fails and the container is reported unhealthy. | Use `httpx` or `urllib`, and check HTTP status. |
| 21 | Low | `app/main.py:107` | `/health` returns `str(e)` to unauthenticated callers. | Return a generic error. |
| 22 | Low | `app/services/database.py:33` | Only a unique index on `message_id`. No index on `from`, `status`, `created_at`; `get_user_messages` sorts by `created_at` unindexed. `datetime.utcnow()` is deprecated in modern Python (`:67,86,142,...`). `save_message` overwrites `created_at` set by `claim_message` (`:67-68` vs `:87`). | Add indexes; use timezone-aware timestamps; use `$setOnInsert` for `created_at`. |
| 23 | Low | `message_handler.py:132-143, 269-296` | The `buttons` demo sends ids `btn_1..3`, which are not in `MENU_OPTIONS`, so tapping them returns "Please select an option". The `help`/`info` text still describes a generic starter bot ("Built by BotDev Community"). | Remove demo commands or wire them up. |
| 24 | Low | `app/services/whatsapp.py:174` | `response.json(content_type=None)` raises on non-JSON error bodies (e.g., proxy 502 HTML), producing an unclassified exception that skips the retry branch. | Catch parse failure and treat as retryable 5xx. |
| 25 | Low | `README.md:20,28`; `config.py:19` | README markets "Template Messages" and "Production Ready"; only a thin helper exists. `WHATSAPP_API_VERSION` defaults to `v26.0`; Meta's pages I fetched show examples at v23.0 and v27.0, so verify the version against the dashboard. | Align docs after implementation; pin and test the version. |

### 3.2 Answers to the specific audit areas
- **(a) Correctness/bugs:** #6, #11, #22, #23, #24. Core inbound dedupe is atomic (`insert_one` + unique index + `DuplicateKeyError`, `database.py:82-96`) and is tested with a fake. `mark_as_read` failure does not block the reply (tested).
- **(b) Inbound flow and the 24h window:** Flow is a stateless keyword switch (`message_handler.py:109`). It never checks the window; it is safe today only because each reply follows an inbound message. Every reply uses free-form types (text/list/buttons) that are only allowed inside an open window. After a template send, the window opens only when the user replies, so the first bot response to a reply is fine, but any proactive follow-up from the bot (reminders, "did you see our menu?") would fail with 131047. No session state exists (`SESSION_TIMEOUT` unused, `update_user_session` uncalled).
- **(c) Template/broadcast support:** Only `send_template` (#16). No template create/list/status calls, no category tracking, no approval check, no broadcast code. Nothing verifies that a template is `APPROVED` or that the language code matches (error 132001 would be the symptom).
- **(d) Webhook security and idempotency:** GET verification uses `hmac.compare_digest` (good, `webhook.py:28`). POST signature uses HMAC-SHA256 over the raw body with constant-time compare (good, `:68-78`), but is optional outside production (#10). Idempotency is message-id based for inbound messages only; **statuses are not deduped** (a replayed `delivered` just rewrites the row) and there is no event-level dedupe/dead-letter (#6).
- **(e) Secrets/token storage:** Secrets come from env (`config.py`), `.env` is git-ignored (`.gitignore:32`), `.env.example` has no values, token is sent only in the `Authorization` header and is not logged. Weak points: token cached at init (#18), secrets passed as plain env vars in compose, DB without auth (#13). No secret scanning in the repo.
- **(f) Rate limits, tiers, retries, queueing:** None for outbound (#15, #17). No awareness of the messaging-limit tier, per-number throughput (80 mps default), pair limit (1 msg / 6 s per user), per-user marketing limits, or template pacing. No queue; sends happen inline in request handlers.
- **(g) Opt-in/opt-out:** Absent (#5).
- **(h) Delivery status and error codes:** Statuses are logged and written to a collection that has no outbound docs (#1, #2). No handling of 131026, 131047, 131049, 131050, 130429, 131056, 132xxx (3.3).
- **(i) Error handling, logging, tests:** Broad `except Exception` at three levels with log-only handling (#6). Tests (`tests/`) cover webhook verify/signature/dup, greeting menu, API error mapping with fakes. Not covered: `Database` itself (no Mongo test or mongomock), `process_status`, `send_template`, signature missing-header in production, `button`/unsupported types, health endpoint. `test_webhook.py:59-101` posts unsigned bodies, so it fails if a developer's `.env` sets `WHATSAPP_APP_SECRET` (test depends on the environment).

### 3.3 Error-code handling the code needs (verified against Meta's error-codes page)
| Code | Meaning (Meta) | Recommended handling |
|---|---|---|
| 130429 | Cloud API throughput limit reached | Slow the sender, retry with backoff. |
| 80007 | WABA rate limit reached | Back off; reduce API-call frequency. |
| 131056 | Pair rate limit: too many messages to the same recipient in a short time | Wait and retry; other recipients unaffected. |
| 131047 | More than 24h since the recipient's last reply | Resend as a template. (Free-form follow-ups need this branch.) |
| 131049 | Marketing message not delivered "to maintain healthy ecosystem engagement" (per-user marketing limit) | Do not retry for at least 24h; repeated retries in 24h can block further attempts. Mark `deferred`, not `failed forever`. |
| 131050 | Recipient opted out of marketing from your business | Never retry; add to suppression list. |
| 131048 | Spam-rate limit on this phone number (too many blocked/flagged) | Pause campaigns; check quality in WhatsApp Manager. |
| 131026 | Undeliverable: not a WhatsApp number, recipient has not accepted new ToS, or old client | Mark undeliverable; do not retry; suppress after N occurrences. |
| 131042 | Payment method problem | Alert operator; pause all sending. |
| 132000 | Parameter count mismatch | Bug in the send builder; fail the campaign recipient with a clear reason. |
| 132001 | Template does not exist in that language or is not approved | Block at validation time; resync templates. |
| 132007 | Template content violates policy | Disable the template locally. |
| 132012 | Parameter format wrong | Builder bug. |
| 132015 | Template paused (low quality), also what held messages get when pacing drops them | Stop using the template; edit and resubmit. |
| 132016 | Template permanently disabled | Retire the template. |
| 190 / 368 | Token expired / WABA restricted for policy violation | Page an operator; stop all sending. |

---

## 4. WhatsApp platform constraints (verified against Meta docs)

All pages fetched during this investigation from `developers.facebook.com/documentation/business-messaging/whatsapp/`. Meta changes these pages often (pricing and API-version dates in particular); re-check at implementation time.

| Topic | Fact | Source |
|---|---|---|
| Templates are required outside the window | "Template messages are the only type of message that can be sent to WhatsApp users outside of a customer service window." Templates are commonly used for bulk messaging. | `/templates/overview` |
| 24-hour customer service window | A window opens when a user messages (or calls) you and resets with each user message. While open you can send free-form "service messages"; when closed, only approved templates. Non-template messages cannot be used to reach out. | `/messages/send-messages#customer-service-windows`; pricing page text |
| Opt-in | Required before messaging. Must clearly state it is an opt-in to receive messages and name the business; must comply with applicable law; method is the business's choice (SMS, website, IVR, in person/paper listed as examples). Meta suggests per-category opt-in and honoring opt-outs. Meta's platform page: "You must obtain user opt-in before sending message templates." | `/getting-opt-in`; `/about-the-platform#user-opt-in` |
| Categories | Each template is **marketing, utility, or authentication**. Meta may re-categorize or reject mis-categorized templates (rejection reasons `INCORRECT_CATEGORY`, `TAG_CONTENT_MISMATCH`). | `/templates/overview`; `/webhooks/reference/message_template_status_update` |
| Template creation and limits | `POST /{WABA_ID}/message_templates`. Max 100 template creations per hour per account. 250 templates per account if the business portfolio is unverified, 6,000 if verified. Names: lowercase alphanumeric + underscore. Same name can exist in multiple languages. Positional (`{{1}}`) or named (`{{first_name}}`) parameters, with example values required at creation. Media headers need a Resumable Upload handle. | `/templates/overview` |
| Review and status | Automatic review (up to 24h noted in WhatsApp Manager). Must be `APPROVED` to send. Statuses include In-Review, Rejected, Active (quality pending/high/medium/low), Paused, Disabled, Appeal Requested. Status changes arrive via `message_template_status_update` webhook (events APPROVED, REJECTED, PAUSED, DISABLED, FLAGGED, etc.) or `GET /{TEMPLATE_ID}?fields=status`. Templates inactive 12 months+ are archived. | `/templates/overview`; status webhook ref |
| Template pacing | New/paused/non-GREEN templates may have messages held while Meta collects feedback; response then carries `message_status: held_for_quality_assessment`; bad feedback pauses the template and drops held messages with error 132015. | `/templates/template-pacing` |
| Pricing model | Per-message pricing since July 1, 2025, charged by category and recipient market, only for business-to-user messages. The pricing page also describes rate-card and category changes scheduled for Oct 1, 2026 and Jan 1, 2027 (for example, utility messages inside an open window and service messages beyond a free tier become billable from Oct 1, 2026). Rates differ per country (India is a named market). **Check the live rate card for the actual per-message price.** | `/pricing`; status webhook ref (`pricing.type`, `pricing.category`) |
| Messaging limit (daily unique recipients) | Max unique users you can message **outside a customer service window** in a moving 24h, set per business portfolio. New portfolios start at **250**. Raise to 2,000 by business verification, partner verification, or sending 2,000 delivered template messages to unique users in 30 days with high quality; then automatic scaling to 10,000 / 100,000 / unlimited. Check via `GET /{PHONE_NUMBER_ID}?fields=whatsapp_business_manager_messaging_limit` (the old `messaging_limit_tier` is deprecated). | `/messaging-limits` |
| Throughput | 80 messages/second per phone number by default (inbound + outbound); automatic upgrade to 1,000 mps for unlimited-limit numbers with 100K+ unique recipients/24h and quality at least Medium. Error 130429 on excess. | `/throughput` |
| Pair rate limit | 1 message every 6 seconds to the same user (about 10/min); burst of up to 45 in 6s borrows from future quota. Error 131056. Meta suggests retry after 4^X seconds. | `/about-the-platform#pair-rate-limits` |
| API-call rate limits | Management endpoints (templates, subscribed_apps, phone_numbers): 200 requests/hour per app per WABA by default, 5,000/hour for active accounts with a registered number. | `/about-the-platform#rate-limits` |
| Per-user marketing limit | WhatsApp may stop delivering marketing templates to a user who has received many (based on read rate and inbox). Failure: status `failed`, code 131049. Wait at least 24h before resending; excessive retries get blocked for up to 24h. A user reply opens a window and marketing sent inside the window does not count. **WhatsApp does not currently deliver marketing templates to US (+1) numbers.** | `/templates/marketing-templates/per-user-limits` |
| User marketing opt-out | Users can stop marketing templates from a business in WhatsApp ("Offers and announcements"). Sends then fail with 131050; `user_preferences` webhook notifies stop/resume. | `/templates/marketing-templates`; error codes |
| Quality | Message quality is computed from user feedback (blocks, reports, mutes) over the past 7 days; low quality can reduce limits, pause templates. Avoid open-ended intro messages and excess daily volume. | `/messages/send-messages#message-quality` |
| Status webhook | `sent`, `delivered`, `read`, `failed` (plus `played`). `read` can arrive without `delivered`. `errors[]` on failures. `biz_opaque_callback_data` is echoed. `pricing{billable,pricing_model,type,category}` appears on one of sent/delivered. From v24.0 `conversation` is omitted except free entry points. Meta retries webhook delivery up to 7 days with exponential backoff. | `/webhooks/reference/messages/status`; `/throughput` |
| Quick-reply button inbound | `type: "button"`, `button.payload`, `button.text`, `context.id` = wamid of the template message. | `/webhooks/reference/messages/button` |
| BSUID / usernames | Users may adopt usernames; webhooks always include `user_id` (BSUID); `wa_id`/`from` can be omitted when the phone number is unavailable. Meta says BSUID support is required. Sending to BSUIDs was announced for July 2026. A `REQUEST_CONTACT_INFO` template button can collect a phone number. Page is flagged "subject to change". | `/business-scoped-user-ids` |

URL prefix for all rows: `https://developers.facebook.com/documentation/business-messaging/whatsapp`.

**Facts I could not fully verify:** exact HTTP status for each throttle error; the exact age/shape of the "cold" restriction beyond opt-in policy (Meta enforces it through policy, quality rating and per-user limits rather than a technical block on the first message); current INR per-message rates (page is a rate-card table that did not render in the text fetch).

---

## 5. Implementation plan (not started; needs your approval)

Assumptions made only so the plan is concrete. Each is an open decision in section 6 and the plan changes if you pick differently:
- A1: Keep Meta WhatsApp Cloud API directly (no BSP).
- A2: Single phone number, single WABA, one operator team.
- A3: MongoDB remains the datastore.
- A4: Audience is people who gave you their number and agreed to hear from the business (opt-in exists or will be collected).

Effort is for one developer who knows the codebase, excluding Meta approval waits (template review up to about 24h each, business verification days to weeks).

### Phase 0: Prerequisites outside the code (1 to 3 days of work, then waiting)
- Business verification in Meta Business Manager (lifts messaging limit from 250 to 2,000; also raises template cap from 250 to 6,000). Payment method on the WABA (error 131042 otherwise). Approved display name. System User permanent token with `whatsapp_business_messaging` + `whatsapp_business_management`.
- Decide categories and write the first 2 or 3 templates (see decisions #4, #6). Submit for approval in WhatsApp Manager so review runs in parallel with development.
- Dashboard: subscribe the app to webhook fields `messages`, `message_template_status_update`, `message_template_quality_update`, `phone_number_quality_update`, `account_update`, `account_alerts`, `user_preferences` (field names as listed in Meta's webhook reference; confirm in the dashboard).
- Risk: approval or verification delays gate the pilot, not the build.

### Phase 1: Harden the existing inbound path (2 to 3 days)
Files: `app/routers/webhook.py`, `app/services/message_handler.py`, `app/services/database.py`, `app/main.py`, `app/config.py`, `deployment/*`, `requirements*.txt`, `tests/*`.
1. Event pipeline: persist raw webhook events (`webhook_events`, unique on a hash/ids), return 200 fast, process in a worker/background task with retry and dead-letter. Fixes #6, #7, #11.
2. Add `button`, `reaction`, `sticker`, `unsupported`, `system` handling and `change["field"]` dispatch (#3, #8).
3. Introduce contact identity keyed on BSUID and/or phone (#9).
4. Config: require app secret outside an explicit dev flag (#10); health returns 503 (#11, #21); tighten CORS (#12); remove Mongo port and add auth (#13); fix Dockerfile healthcheck (#20); upgrade/split requirements after `pip-audit` (#19); remove unused settings or implement them (#17); mask PII in logs and add retention TTL (#14).
5. Tests: add Mongo-backed tests (mongomock or a Mongo test container) for `Database`; fix env-dependence in `tests/test_webhook.py`.
- Verify: `pytest` green; manual webhook replay with duplicate events and a forced handler exception shows the event retried, not lost.
- Risk: moving to async processing changes failure semantics; keep a feature flag for the old inline path for one release.

### Phase 2: Data model (1 to 2 days)
New/changed collections in `app/models/` (currently empty) and `app/services/database.py`:
- `contacts`: `_id`, `phone_e164`, `bsuid`, `name`, `country`, `language`, `attributes{}`, `opt_in{status, categories[], source, consent_text, timestamp, evidence_ref}`, `opt_out{timestamp, reason, channel}`, `last_inbound_at` (to compute window state), `marketing_blocked_until` (from 131049), `created_at/updated_at`. Unique index on phone and on bsuid (sparse).
- `templates`: `waba_template_id`, `name`, `language`, `category`, `status`, `quality`, `components`, `parameter_format`, `variables[]`, `rejection_reason`, `last_synced_at`. Unique `(name, language)`.
- `campaigns`: `name`, `template_ref`, `audience_query/list_id`, `schedule_at`, `status (draft/scheduled/running/paused/done/cancelled)`, `created_by`, counters, `dry_run`.
- `campaign_recipients` (the outbox): `campaign_id`, `contact_id`, `params{}`, `state (queued/sending/accepted/sent/delivered/read/failed/deferred/skipped)`, `skip_reason`, `attempts`, `next_attempt_at`, `wamid`, `error{code,title,details}`, timestamps. Unique `(campaign_id, contact_id)` for idempotent enqueue.
- `messages`: add `direction`, `wamid`, `to`, `template`, `campaign_id`, `status_history[]`, `pricing`, so outbound is stored (fixes #1, #2).
- `suppressions` (or fields on contacts): STOP, 131050, repeated 131026, manual.
- Verify: unit tests for index creation, unique constraints and state transitions.

### Phase 3: Template management (2 to 3 days)
Files: new `app/services/templates.py`; extend `app/services/whatsapp.py` (WABA-scoped URL helper, `list_templates`, `create_template`, `get_template`, `delete_template`); new webhook handler for `message_template_status_update` / `message_template_quality_update`.
- Sync job and on-demand sync: `GET /{WABA_ID}/message_templates` into `templates`.
- Create/submit via API (mind 100 creations/hour and 200 management calls/hour).
- Status webhook updates `templates.status/quality`; `PAUSED/DISABLED/REJECTED` blocks sending and alerts the operator.
- Variable extraction: parse placeholders (positional and named) so the send builder can validate parameter counts before calling Meta (prevents 132000/132012).
- Verify: unit tests with recorded Meta payloads; manual run against the Meta test number.
- Risk: component types (media header, carousel, catalog, coupon) multiply quickly. Recommend v1 supports text body + optional text/image header + quick-reply and URL buttons only (decision #6).

### Phase 4: Send service (2 to 3 days)
Files: new `app/services/outbound.py`; rework `WhatsAppService.send_template`.
- `send_template_message(contact, template, params, campaign_id)`:
  1. Gate: contact opted in for that category, not suppressed, `marketing_blocked_until` passed, template `APPROVED` and not paused, language present, parameter count matches, number normalised to E.164.
  2. Build payload with `biz_opaque_callback_data` = `campaign_id:recipient_id`.
  3. Persist `sending` state before the call; persist `wamid` and `message_status` (`accepted` or `held_for_quality_assessment`) after.
  4. Classify errors by Meta code (table in 3.3).
- No blind retry on 5xx/timeouts: mark `unknown` and reconcile from status webhook, or retry only after a lookup shows no wamid, to avoid double-sending a customer.
- Verify: unit tests for every error class; contract test of the payload against Meta's documented named/positional examples.

### Phase 5: Queue, rate limiting, scheduling (3 to 5 days; depends on decision #5)
Files: new `app/workers/campaign_worker.py` (or equivalent), `app/services/rate_limiter.py`, `app/config.py`.
- Worker claims `campaign_recipients` in `queued` state with an atomic `find_one_and_update`, honoring `next_attempt_at`.
- Limits to enforce (all from section 4): global send rate below the number's throughput (configurable, start far below 80 mps), per-recipient pacing (at most 1 per 6 s), **daily unique-recipient budget** read from `whatsapp_business_manager_messaging_limit` with a safety margin and shared across campaigns, per-template pacing awareness, circuit breaker on codes 131048, 131042, 190, 368 that pauses all campaigns.
- Deferral policy for 131049 (at least 24h), throttling codes (backoff, 4^X seconds per Meta's pair-limit advice, with jitter).
- Scheduling: `schedule_at` plus recipient time-zone windows (decision #7).
- Verify: simulation tests with a fake Meta server (rate-limit and error injection); soak test at target rate; kill the worker mid-campaign and confirm no recipient is sent twice and none is lost.
- Risk: duplicate sends on crash between "Meta accepted" and "wamid stored". Mitigate with `sending` state + reconciliation by `biz_opaque_callback_data` from status webhooks.

### Phase 6: Status webhooks and reporting (2 days)
Files: `message_handler.py` (`process_status`), new `app/services/status.py`, `database.py`.
- Idempotent state machine keyed on wamid; store errors, pricing, timestamps; update `campaign_recipients` and counters.
- Handle `account_alerts`, `phone_number_quality_update`, `business_capability_update` (tier changes), `user_preferences` (opt-out/in).
- Reports: per campaign sent/delivered/read/failed by code, cost from `pricing`, and quality trend.

### Phase 7: Reply handover into the existing "Hi" flow (1 to 2 days)
Files: `message_handler.py`, new `app/services/flow.py` (extract the menu/welcome from the handler).
- Any inbound with `context.id` matching an outbound campaign wamid, or a `button` payload, or free text from a contact whose last outbound was a campaign template: treat as flow entry (send welcome + menu once, then route).
- Template quick-reply payloads map to flow actions (for example `shop_now`, `view_offers`, `stop`). `stop`/unsubscribe payloads set opt-out and send one confirmation.
- Record attribution (reply to campaign X) for reporting.
- Fix the dead-end fallback for unknown text (#4).
- Verify: handler tests for button, free text, STOP, and the existing "Hi" greeting tests (must still pass unchanged).

### Phase 8: Admin/trigger interface (2 to 4 days; depends on decision #8)
Files: new `app/routers/admin.py` (auth dependency), or a CLI under `app/cli.py`.
- Endpoints: list/sync/create templates; import contacts (CSV with opt-in columns, rejecting rows without consent evidence); create campaign (draft), dry-run preview (counts, skipped reasons, estimated cost and whether it fits today's limit), start/pause/cancel; campaign report; send a single test to an allowlisted number.
- Authentication: API key or JWT via dependency, never open CORS.
- Verify: API tests with auth; dry-run never calls Meta.

### Phase 9: Tests and docs (spread across phases, about 2 days of consolidation)
- Unit: payload builder, error classifier, rate limiter, state machine, opt-out keyword handling.
- Integration: Mongo-backed, fake Meta HTTP server (aiohttp test server) for send/throttle/error injection.
- Contract: recorded real webhook samples (status sent/delivered/read/failed, button reply, template status update).
- Update README, `.env.example`, and `docs/meta-whatsapp-api-research.md` with the new sources.

### Phase 10: Rollout order
1. Meta test number and test WABA (relaxed limits, no payment method needed per Meta docs).
2. Production number, allowlist of internal numbers only (10 or fewer).
3. Pilot: about 50 to 200 opted-in contacts, utility template first if it fits the use case; watch template quality, 131049/131050/131026 rates, blocks.
4. Ramp inside the 250/day limit until verified (or 2,000 once raised). Monitor quality rating daily; auto-pause on Medium/Low.
5. Marketing campaigns after the pilot is clean. Keep a kill switch (single config flag that stops the worker).

**Total estimate:** about 17 to 27 working days for one developer for the full plan, excluding Meta wait times. A thin MVP (Phases 1 partial, 2, 3, 4, 6, 7, with a CLI instead of the admin API and a Mongo-backed worker) is roughly 10 to 14 days.

### Key risks
- **Policy/quality:** sending to people who did not opt in raises blocks and reports, which lowers quality rating, pauses templates, and can restrict the WABA (error 368). This is the largest business risk of "cold" outreach.
- **Market restrictions:** marketing templates are not delivered to US (+1) numbers per Meta docs; verify the audience's countries.
- **Cost:** per-message charges apply per delivered template by category and country; verify against the live rate card before a large send.
- **Duplicate/lost sends** on crashes or retries (mitigated in Phases 4 and 5).
- **Template rejection or mis-categorization** delays launch; marketing wording submitted as utility can be rejected or re-categorized.
- **BSUID changes** may break phone-number-keyed logic if not handled early.
- **Single phone number** shares throughput and quality between the bot and campaigns; a bad campaign hurts the bot's deliverability (decision #2).

---

## 6. Open decisions for the user (not decided here)

1. **Provider/API:** keep Meta Cloud API directly (current code), or use a BSP/vendor (Twilio, Sinch, Kapso, Gupshup, AWS End User Messaging, etc.)? This changes Phases 3 to 6 substantially.
2. **Phone number strategy:** one number for both the bot and campaigns, or a separate number for outbound? (Quality ratings and limits are per number/portfolio.)
3. **Who is the audience and how is opt-in collected/proven?** Existing customers, website form, checkout checkbox, QR/click-to-WhatsApp, imported list? Where will consent evidence be stored? If the intent is truly cold (no prior consent), Meta's policy says opt-in is required; please confirm how you plan to satisfy it.
4. **Template categories and use cases:** marketing (offers, restock), utility (order updates), or both? Marketing is priced and limited differently (per-user marketing limits, 131049) than utility.
5. **Hosting and queue choice:** Mongo-backed worker in the same container, Redis (ARQ/Celery/RQ), or a cloud queue (SQS etc.)? Where will it be hosted, and will the worker be a separate process?
6. **Template scope for v1:** text only, or media headers, carousels, catalog/coupon templates? Which languages (English only, Hindi, others)?
7. **Send windows and scheduling:** time-zone-aware sending hours? Immediate only, or scheduled campaigns?
8. **Admin interface:** REST API only, CLI, or a web UI? Who can trigger campaigns and what authentication is used?
9. **Volume expectations:** how many recipients per day/month? This decides whether business verification and tier scaling are on the critical path.
10. **Data governance:** where may contact data live, retention period, who may export it, and which legal regimes apply (confirm with counsel).
11. **Reply handling:** should a reply to a campaign always drop into the "Hi" menu flow, or should some campaigns have bespoke replies (e.g., offer-specific flow)? Should replies reach a human agent?
12. **Monitoring/alerting:** where do alerts go (Slack/email) for quality drops, template pauses, payment or token problems?
13. **Scope of Phase 1 hardening:** do you want all hardening fixes bundled with this work, or only those that block outbound (#1 to #9)?

---

## 7. What I did and did not do
- Read all 25 tracked files (all app, tests, deployment, docs, README, CONTRIBUTING).
- Ran skill searches with `npx skills find` (no installs) and read skills.sh summaries for four candidates.
- Fetched and read the Meta pages listed in section 4. Two pages did not render usable text for the points I wanted (pricing rate tables, messages webhook index); those facts are marked as unverified above.
- Did not run the tests (pytest not installed; installing was out of scope), did not run `pip-audit`, did not call any Meta API, did not change code.

**Approval gate:** per your request, nothing is implemented. Tell me which decisions in section 6 you want to set and approve the plan (or edit it), and the implementation can start.
