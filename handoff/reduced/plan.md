# Reduced-scope Implementation Plan: 9 tasks

Authority: `node-saas-agent-rules.md` section 0 (user decision 2026-12-24) overrides the 36-task plan. This file replaces `node-saas-run\plan.md` for everything after feat-001. Companion files in this folder: `context.json` (repo facts, read first), `features\TASK-01.json` to `TASK-09.json` (one spec per task, with ordered steps and verification).

Sources read: the rules file (complete), the progress file, plan sections 5, 11, 11.1, 14.1 (plus 3.2 to 3.8, 4.1 to 4.3, 6.1, 6.4, 6.6 to 6.7, 7.1 to 7.3, 9.4), the earlier `node-saas-run\plan.md`, batch 1 `context.json` and `FEAT-001..008.json`. Explored read-only: `.worktrees\node-saas` at **d66cd7e** (branch `node-saas`, clean).

## 1. Scope in one table

| New | Title | Old plan tasks | Reuses batch 1 FEAT files | Status |
|---|---|---|---|---|
| 1 | Foundation: core, security, data layer | 2 (done by feat-001), 6, 3 | FEAT-001 (done), FEAT-002, FEAT-003 | partly done; TASK-01 covers the rest |
| 2 | Meta client and fake Meta server | 4, 7 | FEAT-004, FEAT-007 | pending |
| 3 | Tenants and users, contacts with consent and opt-out, templates | 8, 10, 11 | FEAT-008 | pending |
| 4 | Sending: send path, campaigns, status and reporting, worker Lambda | 12, 13, 14, 15 | none (FEAT-001 findings feed it) | pending |
| 5 | Webhook receiver: delivery status and STOP / opt-out only | 9, small part of 16 | none | pending |
| 6 | API and Cognito sign-in | 17, 18, 19 | none | pending |
| 7 | CDK infrastructure (offline synth only) | 5, log retention from 30 | FEAT-005 | pending |
| 8 | Dashboard on Next.js for Amplify Gen 3 | 21, 22, 23, 24 | FEAT-006 | pending |
| 9 | Deploy, light tenant-isolation tests, live test with Meta test numbers | 28 light, 32, 34 | none | pending |

Dropped for good (not built, not planned): old 20 (Embedded Signup v5, Coexistence), most of 16 (flow engine, inbound replies, handover, no AI), 25 (auto-reply, team, notifications centre, settings), 26 (platform admin screens), 27 (Hindi, themes), 29 (e2e, a11y, load), 30 except log retention (watchdog, runbooks), 31 (operator CLI), 33 (parity run, ADR set), 35 (internal go-live), 36 (cutover). Not built either: preflight service (old `preflight.py`, `test_preflight.py`), image-header upload for templates, `history` / `smb_*` webhooks, ABAC stack, tenant export/delete screens, Hindi.

## 2. Order and dependencies (strictly sequential, one coder step at a time)

`1 -> 2 -> 3 -> 4 -> 5 -> [review loop] -> 6 -> 7 -> 8 -> [review loop] -> 9`

- TASK-02 needs only core (done). It still runs after TASK-01 to keep the order fixed.
- TASK-03 needs security (vault), db, meta, fake-meta.
- TASK-04 needs TASK-03 (templates, contacts, optout, tenancy) and TASK-02.
- TASK-05 needs TASK-03 (opt-out) and TASK-04 (status service).
- TASK-06 needs everything under it (services). It creates `packages/api-types`.
- TASK-07 needs the app entry points of TASK-04, 05, 06 (Lambda handlers) and `packages/db/src/schema.ts`.
- TASK-08 needs `packages/api-types` and the API contract of TASK-06.
- TASK-09 needs all; every AWS action in it waits for the user's yes.

Working tree for all 9 tasks: the existing worktree `c:\Dev-Drive\Whatsapp-Broadcast-\.worktrees\node-saas-wave1` (branch `node-saas-wave1`, clean, 791b5af, `node_modules` installed). Start of each task: `git merge --ff-only node-saas`, `pnpm install`. End: commit there, then `git merge --no-ff node-saas-wave1` inside `.worktrees\node-saas`, `pnpm install`, `pnpm check`. Reason: sequential work needs no extra branches and avoids more `pnpm install` runs on a memory-constrained machine. If a step prompt names another worktree, that wins.

## 3. Decisions made in this plan (where plan, task text and rules were silent)

1. **Demo scripts that import `@wbsaas/testing` or `@wbsaas/fake-meta` live in `packages/testing/scripts/`.** The dependency-rule checker only allows those imports in `*.test.ts` files or `test/` directories (`TEST_FILE` in `depRules.ts`), so a `packages/services/scripts/*.ts` demo would fail `pnpm lint`. `packages/testing` may import everything. Demo scripts that import nothing outside their own package (core `classify-demo.ts`, security `vault-demo.ts`) stay in their package. Package scripts for these demos are named `demo:<name>` in `packages/testing/package.json`.
2. **Template status comes from sync only.** The webhook handles `statuses`, STOP and `user_preferences` only (rules section 0 #5). `handleTemplateEvent` is not built; the dashboard Sync button and `syncTemplates` refresh status. Campaign start re-checks the template status from the stored copy and refuses non-`APPROVED`.
3. **Account health comes from polling, not webhooks.** `syncAccountState` (quality rating, messaging limit tier) runs in worker maintenance every hour and from the dashboard "refresh" action. The handlers for `phone_number_quality_update`, `account_update`, `account_alerts`, `business_capability_update` are dropped.
4. **No invites, no Team screen.** Old Task 8 invite, `acceptInvite`, `changeRole`, `removeMember` are dropped with the Team screen. The operator script `apps/api/scripts/create-tenant.ts` (TASK-06) creates tenant, Cognito user and owner membership. Roles stay `owner` and `member`; `platformAdmin` flag stays on the user item but no route uses it.
5. **Connect by paste** is a service `connectAccount` in TASK-03 (`packages/services/src/tenancy/connectAccount.ts`): validate the token by calling Graph on the WhatsApp Business account ID, pick the phone number, encrypt the token with the vault **before** anything else is written, then one transaction (account item + two ROUTE items), then `subscribed_apps`. Route in TASK-06, screen in TASK-08. No `/oauth/access_token`, no code exchange, no `register`, no `smb_app_data`.
6. **BSUID** support is minimal: webhook schemas accept BSUID-only payloads; a BSUID alias item is written when a message carries both phone and BSUID; STOP from a sender that resolves to no contact is acknowledged and ignored (no error, no new contact). BSUID-only contact merge is not built.
7. **`135000`** (FEAT-001 finding: Meta describes it as a request-parameter error) keeps the classifier result PAUSE_ALL plus alert, but the worker applies it as an **account-scoped circuit** (one account paused, tenant notification, owner can close the circuit), never a platform-wide stop. The behaviour is not changed in `packages/core`.
8. **Kill switch**: platform switch is an SSM String parameter `/wbsaas/pilot/ops/outbound-enabled` (value `false` at first), read by the worker with a 60 s cache through an injected settings reader; per-tenant flag lives on the tenant item. Both must be on to send. TASK-07 adds the parameter and IAM, TASK-09 flips it only with the user's yes.
9. **Infra layout**: stacks `wbsaas-data`, `wbsaas-messaging` (events queue + DLQ, no history queue), `wbsaas-auth`, `wbsaas-compute` (webhook, events, api, worker Lambdas, Function URLs, event source mapping, Scheduler schedules). The Amplify role stack and `scripts/deploy-web.ts` belong to TASK-09 because their shape depends on the P0.5 region check. Lambda code comes from `apps/<name>/dist` built by an esbuild `build` script per app.
10. **No Playwright, no i18n, no Hindi.** Web tests are Vitest + jsdom + axe-core. English only.
11. **Image-header templates**: validation rules are ported, but `uploadHeaderMedia` is not built and the create form offers text headers only.
12. **API types** live in a new package `packages/api-types` (zod schemas plus inferred types, imports nothing from the workspace). TASK-06 adds it to `depRules.ts` (`api-types: []`, add `api-types` to the `api` entry) with a test. `web` already allows `api-types`.
13. **`infra` imports only `@wbsaas/core` and `@wbsaas/db`.** TASK-01 adds a `./schema` subpath export to `@wbsaas/db` so infra can import the table definition without loading the DynamoDB SDK.
14. **Table names**: main table `wbsaas-pilot-main` (plan 4.1), test table `wbsaas-test`. Total provisioned capacity 22/22 + 3/3 = 25/25.

## 4. The tasks

### TASK-01 Foundation: core, security, data layer (old 2, 3, 6)

- Already done: old Task 2 core (feat-001). Branch `node-saas-wave1` 791b5af, merged into `node-saas` as d66cd7e. Core: 7 test files, 153 tests pass; `pnpm check` green (17 turbo tasks); `demo:classify` prints DEFER_24H for 131049 and PAUSE_ALL for 135000.
- Left to do: old Task 6 security (reuse `FEAT-002.json`) then old Task 3 db and test harness (reuse `FEAT-003.json`).
- In scope of FEAT-002: all of it, minus any Meta Embedded Signup setting (`es-config-id`) and the coexistence 20-mps cap. Plus a real SSM reader adapter (`@aws-sdk/client-ssm`) behind the injected interface, tested with a fake `send`.
- In scope of FEAT-003: all of it, with entity and key families reduced to the in-scope set (no flow, no onboarding session, no history chunk, no inbound message `M#` family, no invite). Adds the `./schema` subpath export.
- Owned paths: `packages/security`, `packages/db`, `packages/testing/src/{ddb,memoryDdb}.ts` (and `packages/testing/package.json`), `.env.example` and the README env section (env listing only), root `pnpm-workspace.yaml` catalog additions.
- Python tests to port: `test_config.py` (7), `test_env_docs.py` (4), `test_database.py` (20).
- Skills: `aws-security`, `aws-iam`, `aws-database`, `aws-sdk-js-v3-usage`.
- Demo: `pnpm --filter @wbsaas/security demo:vault` (tenant B cannot decrypt tenant A's token); `pnpm --filter @wbsaas/testing demo:db` (write, read back, print consumed WU).
- Test commands: `pnpm --filter @wbsaas/security test`, `pnpm --filter @wbsaas/db test`, `pnpm --filter @wbsaas/testing test`, `pnpm check`, `pnpm secrets:scan`, `pnpm audit --audit-level=high`.
- Pauses: none. Real-AWS DynamoDB tests are written but skipped (`WBSAAS_REAL_AWS_TESTS=1`); creating `wbsaas-test` waits for TASK-09. If `pnpm audit` reports a high finding in `dynalite` or its tree, use the memory adapter instead and record why; do not stop.

### TASK-02 Meta client and fake Meta server (old 4, 7)

- Reuse `FEAT-004.json` (fake Meta) then `FEAT-007.json` (Meta client). Dropped from FEAT-004: stubs for `/oauth/access_token`, `register`, `smb_app_data`, `/me`, the 3 MB history payload generator. Dropped from FEAT-007: worktree creation step, `history`, `smb_app_state_sync`, `smb_message_echoes`, template and account-event webhook schemas, `onboarding.ts` code exchange and orchestration, `register`, `smb_app_data`, the 2028 WAAC switch.
- Added: `listPhoneNumbers(wabaId)`, `getPhoneNumber`, `subscribeApp` wrappers used by connect-by-paste; fake Meta routes for them; `user_preferences` and inbound text and button message schemas; status and inbound-text webhook emitters; the account-state read (`quality_rating`, messaging limit tier).
- Owned paths: `packages/fake-meta`, `packages/meta`.
- Python tests: `test_fake_meta.py` (12), `test_whatsapp.py` (25).
- Skills: none installed for Meta; re-check developers.facebook.com with `web_fetch` before coding Meta behaviour and record drift. `aws-sdk-js-v3-usage` not needed.
- Demo: `pnpm --filter @wbsaas/fake-meta demo` (send, signed delivered webhook, verified; imports only fake-meta's own code) and `pnpm --filter @wbsaas/testing demo:meta` (client sends a template through fake Meta, prints the parsed response incl. `held_for_quality_assessment`; it imports `@wbsaas/meta` and `@wbsaas/fake-meta`, so per decision 1 it lives in `packages/testing/scripts/meta-demo.ts`).
- Test commands: `pnpm --filter @wbsaas/fake-meta test`, `pnpm --filter @wbsaas/meta test`, `pnpm check`, `pnpm secrets:scan`.
- Pauses: none.

### TASK-03 Tenants and users, contacts with consent and opt-out, templates (old 8, 10, 11)

- Reuse `FEAT-008.json` (tenancy). Dropped from it: invites, `acceptInvite`, `changeRole`, `removeMember`, invite repo, `inbound_flow` entry in the services registry. Added: `connectAccount`, `disconnectAccount`.
- Old Task 10 (templates): `packages/core/src/templateValidation.ts`, `packages/services/src/templates.ts` (`syncTemplates` scoped to one account, `createTemplate`, `deleteTemplate`, `listTemplates`). Not built: `uploadHeaderMedia`, `handleTemplateEvent`, components and category updates.
- Old Task 11 (contacts): `packages/core/src/csvImport.ts`, `packages/services/src/{contacts,optout,suppression}.ts`: upsert by phone, BSUID alias on sight, `recordOptIn`, `importCsv` with attestation record, `applyOptOut` with exactly one confirmation, `handleUserPreferences`, `setMarketingBlock`, contact list and search, opt-out list.
- Owned paths: `packages/services/src/{tenancy,templates*,contacts*,optout*,suppression*}`, `packages/db/src/repos/*` (tenancy, template, contact, suppression, audit, notification), `packages/core/src/{templateValidation,csvImport}.ts`.
- Python tests: `test_templates.py` (28; validation, sync, create, delete cases only), `test_contacts.py` (10), `test_optout.py` (13), `test_suppression.py` (9). New: two-tenant tests, concurrent number claim.
- Skills: `aws-database`, `aws-sdk-js-v3-usage`.
- Demo (all in `packages/testing/scripts/`): `demo:tenancy` (two tenants claim one number, refusal printed), `demo:connect` (connect by paste against fake Meta), `demo:templates` (same template name for tenants A and B), `demo:contacts` (CSV with 2 bad rows, report with reasons).
- Test commands: `pnpm --filter @wbsaas/services test`, `pnpm --filter @wbsaas/db test`, `pnpm --filter @wbsaas/core test`, `pnpm check`, `pnpm secrets:scan`.
- Pauses: none.

### TASK-04 Sending: send path, campaigns, status and reporting, worker Lambda (old 12, 13, 14, 15)

- No batch 1 FEAT file exists for these. Use plan section 11 Tasks 12 to 15 and section 5.1 rows, cut as follows.
- Send path (old 12): `packages/core/src/templatePayload.ts`, `packages/services/src/send.ts` (consent gate, intent written before the Graph call, wamid after, classifier actions, `held_for_quality_assessment` stays accepted and never resent, `biz_opaque_callback_data = tid.cid.seq`), `adminActions.ts` (`sendTest` with per-tenant allowlist, kill switches, campaign spec validation).
- Status and reporting (old 13): `status.ts` (rank-conditional update, tenant check on callback data, batch collapsing, `unknown` resolution, classifier on `failed`), `accountEvents.ts` reduced to circuit open and close with audit, `parseLimit`, `syncAccountState` (polling), `reporting.ts`, `alerts.ts` (tenant notification + optional operator webhook). Dropped: webhook handlers for account and quality events.
- Campaigns (old 14): `packages/core/src/segment.ts`, `packages/services/src/{campaigns,budget}.ts`, `packages/db/src/campaignRepo.ts` (enqueue, dry run, start, pause, cancel, `claimBatch`, `markSendStarted`, `acceptRecipient`, skip, fail, defer, requeue, `markUnknown`, `recoverStaleLeases`, `reconcileUnknown`, `promoteDueDeferred`, `finalizeCampaigns`, daily budget).
- Worker (old 15): `apps/worker/src/{handler,loop,maintenance}.ts` (tick, account lease, deficit round robin, per-account token bucket, in-flight cap 4, global write limiter 14 WU/s, 13 minute deadline, kill switches, circuit, maintenance variants). Dropped: coexistence 20-mps cap, onboarding reconciler, deadline reminders, hourly template resync, daily `debug_token` validation. `infra/lib/worker-stack.ts` is not created (TASK-07 owns infra).
- Owned paths: `packages/core/src/{templatePayload,segment}.ts`, `packages/services/src/{send,adminActions,status,accountEvents,reporting,alerts,campaigns,budget}.ts`, `packages/db/src/campaignRepo.ts`, `apps/worker`.
- Python tests: `test_outbound_payload.py` (23), `test_outbound_send.py` (23), `test_outbound_integration.py` (1), `test_status.py` (13), `test_account_events.py` (the circuit, `parse_limit`, sync and recovery cases), `test_reporting.py` (3), `test_alerts.py` (5), `test_campaigns.py` (25), budget half of `test_rate_limiter.py`, `test_campaign_worker.py` (35, main paths: kill switch, circuit, deadline, per-account fairness).
- Skills: `aws-database`, `aws-serverless`, `aws-sdk-js-v3-usage`.
- Demo: `demo:send` (test send via fake Meta, WU shown), `demo:status` (status chain replay and campaign report), `demo:campaign` (1,000-contact dry run; two simulated workers, no duplicates), `demo:worker` (two tenants: B finishes while A continues). All in `packages/testing/scripts/`.
- Test commands: `pnpm --filter @wbsaas/services test`, `pnpm --filter @wbsaas/worker test`, `pnpm --filter @wbsaas/core test`, `pnpm --filter @wbsaas/db test`, `pnpm check`, `pnpm secrets:scan`.
- Pauses: none. This is the largest task; the coder commits and runs `pnpm check` after each of its four blocks (send, status and reporting, campaigns, worker). Review loop follows TASK-05.

### TASK-05 Webhook receiver: delivery status and STOP / opt-out only (old 9 and a small part of 16)

- No FEAT file. Files: `apps/webhook/src/{handler,lambda}.ts`, `apps/events/src/{handler,lambda,dispatch}.ts`, `packages/services/src/{webhookRouting,eventDispatch}.ts`, SSM reader wiring from `packages/security`. `infra/lib/compute-stack.ts` is not created here (TASK-07).
- Receiver: GET verify (constant-time token compare), POST raw-bytes HMAC check, route each entry via `ROUTE#PN#` or `ROUTE#WABA#` (60 s cache), unknown accounts go to a `UNR#` quarantine item plus a rate-limited operator alert, SQS `SendMessageBatch`, 503 only when the queue write fails, invalid JSON acknowledged and not stored, payload splitting under 200 KB.
- Events: dispatch by `change.field`: `messages` with `statuses` goes to the TASK-04 status service; `messages` with an inbound text or button message goes to STOP detection and `applyOptOut` (one confirmation message through the send path); `user_preferences` goes to `handleUserPreferences`; every other field and message type is acknowledged and ignored with a log line naming only the field. Tenant context per message. `batchItemFailures`.
- Python tests: `test_webhook.py` (14), `test_events.py` (16; lease and backoff become SQS visibility and redrive, so port the idempotency, dispatch, unknown-field and failing-handler cases and simulate the 8-receive DLQ), plus the opt-out case of the inbound path (the other four `test_message_handler.py` cases belong to the dropped menu flow).
- Skills: `aws-serverless`, `aws-sdk-js-v3-usage`.
- Demo: `demo:webhook` in `packages/testing/scripts/`: signed fixtures from fake Meta through the handler, an in-memory queue, the events handler, into the test adapter; delivered status updates the recipient; `STOP` creates a suppression.
- Test commands: `pnpm --filter @wbsaas/webhook test`, `pnpm --filter @wbsaas/events test`, `pnpm --filter @wbsaas/services test`, `pnpm check`, `pnpm secrets:scan`.
- Pauses: none (Meta callback URL and verify token are set in TASK-09). **A review loop (sonnet reviewer, max 2 iterations) follows this task**, covering TASK-01 to 05.

### TASK-06 API and Cognito sign-in (old 17, 18, 19)

- No FEAT file. Files: `apps/api/src/{app,handler,middleware,errors,openapi}.ts`, `apps/api/src/auth/*`, `apps/api/src/routes/*`, `apps/api/scripts/create-tenant.ts`, new `packages/api-types`, `packages/testing/src/oidcStub.ts` and `packages/testing/scripts/` demos. `infra/lib/auth-stack.ts` is not created here (TASK-07).
- Foundation (old 17): Hono app, request id, body limit, shared-secret header check, session lookup, membership and role load, tenant context binding, `requireRole`, `requireService`, safe error model, `/health` (503 with generic body when storage is down), no CORS.
- Auth (old 18): code exchange with PKCE against Cognito managed login (injected HTTP client), ID token verification with `aws-jwt-verify`, server-side `SESS#` item (12 h absolute, 60 min idle, rotation every 15 min), CSRF token plus `Origin` check, logout; local stub OIDC provider in `packages/testing`. Dropped: invites, platform-admin group and sessions.
- Routes (old 19), in scope: `GET /me`; accounts (`GET`, `POST connect`, `DELETE`, `GET :id/health`, `POST :id/refresh`, `POST :id/circuit/close`); templates (`GET`, `POST sync`, `POST`, `DELETE`); contacts (`GET`, `POST import` with 5 MB cap and `dryRun` preview, `GET opt-outs`); campaigns (`GET`, `POST`, `GET :id`, `POST :id/dry-run|start|pause|cancel`, `GET :id/report`); `POST send-test`; notifications (`GET`, `POST :id/read`). Dropped: flows, team, platform, export, delete tenant, onboarding.
- Python tests: relevant parts of `test_main.py` (health 503 without leaking text, startup fails without app secret, CORS off) and all of `test_admin_api.py` (17) rewritten for sessions.
- Skills: `aws-serverless`, `aws-auth`.
- Demo: `pnpm --filter @wbsaas/testing demo:api` walks sign-in via stub, `GET /me`, connect by paste against fake Meta, sync templates, import CSV, create and start a campaign, run the worker once, read the report. 401 without a session; 404 for a campaign id of the other tenant.
- Test commands: `pnpm --filter @wbsaas/api test`, `pnpm --filter @wbsaas/api-types test`, `pnpm --filter @wbsaas/services test`, `pnpm check`, `pnpm secrets:scan`, `pnpm audit --audit-level=high`.
- Pauses: none. Cognito deploy and the first operator-created user belong to TASK-09.

### TASK-07 CDK infrastructure, offline synth only (old 5, log retention from 30)

- Reuse `FEAT-005.json`. Applies: guards Aspect, region and prefix rules, `wbsaas-data` and `wbsaas-messaging`, least-privilege roles, `put-params.ts` and `deploy.ts` written but only run with `--dry-run`, cost guard test, 7 day log retention (the rules override the plan's 14). Changed: no history queue; `es-config-id` parameter dropped; `/wbsaas/pilot/ops/outbound-enabled` added; new files `infra/lib/{auth-stack,compute-stack}.ts` (Cognito user pool Essentials tier with no self sign-up, TOTP MFA optional per decision in the task, managed login domain, PKCE app client; four Lambdas arm64 `nodejs24.x`, two Function URLs, SQS event source mapping with `ReportBatchItemFailures` and max concurrency 5, EventBridge Scheduler schedules for the worker tick and maintenance). Dropped: `infra/lib/{abac,amplify-role,worker}-stack.ts`.
- Owned paths: `infra/**`, `apps/*/package.json` `build` scripts (esbuild), root `pnpm-workspace.yaml` catalog for CDK and esbuild versions.
- Python tests: none.
- Skills: `aws-cdk`, `aws-cloudformation`, `aws-iam`, `cost-regression-check`, `aws-auth` (Cognito tier and free-limit check), `aws-serverless`.
- Demo: `pnpm --filter @wbsaas/infra synth` prints four stacks with no AWS call.
- Test commands: `pnpm --filter @wbsaas/infra test`, `pnpm --filter @wbsaas/infra synth`, `pnpm build`, `pnpm check`, `pnpm audit --audit-level=high`, `pnpm secrets:scan`.
- Pauses: none for the build. Stop with `send_message` severity `warning` if the Cognito Essentials tier turns out not to be free for this use (rules 1.7 and section 2). **Never** run `cdk bootstrap`, `cdk diff`, `cdk deploy` or any `aws` command here.

### TASK-08 Dashboard: sign-in, connect WhatsApp, templates, contacts, campaigns, reports (old 21, 22, 23, 24)

- Reuse `FEAT-006.json` (design brief, tokens, shell). Applies: both pause points, DESIGN.md, `packages/ui`, `apps/web` shell, contrast and axe tests, anti-slop review. Dropped from it: next-intl and Hindi scaffold, tenant switcher placeholder, Playwright screenshots, shadcn components not used by the six screens.
- Screens (old 22 to 24, in scope): login and callback, Connect WhatsApp form (WABA ID and token, number picker, success), account health (status, quality, limit, circuit with close button, disconnect), templates (list, status chips, create with live preview, sync), contacts (table, import wizard with evidence and attestation, rejects download, opt-out list, exact phone search), campaigns (builder, dry run, start, pause, cancel, live progress with 5 s polling that stops when the tab is hidden, report), overview ("today" counts and attention banners from notifications). Dropped: ES launch and origin listener, history progress, auto-reply, team, notification centre, settings, platform, Hindi.
- Proxy: `apps/web/src/app/api/v1/[...path]/route.ts` (shared secret header, session cookie `__Host-sid`, 1 MB limit, no body logging), `app/api/auth/*`. A dev-only mock API (`WEB_MOCK_API=1`, refused when `NODE_ENV=production`) serves Indian sample data for the sign-off views.
- Owned paths: `packages/ui`, `docs/DESIGN.md`, `apps/web`.
- Python tests: none.
- Skills: `frontend-design-deslop`, `impeccable`, `designing-beautiful-websites`, `no-ai-design-slop`, `better-typography`, `web-typography`, `microinteractions`, `product-designer`, `ux-heuristics-audit`, `web-design-guidelines`, `core-web-vitals`, `aws-amplify` (adapter and build rules only), `aws-auth` (cookie and callback handling).
- Demo: with `WEB_MOCK_API=1` the owner sees every screen at 360, 768 and 1280 px; real API walk happens in TASK-09.
- Test commands: `pnpm --filter @wbsaas/ui test`, `pnpm --filter @wbsaas/web test`, `pnpm --filter @wbsaas/web build` (once, at the end), `pnpm check`, `pnpm audit --audit-level=high`, `pnpm secrets:scan`.
- **Pauses (must stop and wait):** (1) the design interview questions with the plan 7.4 brief as proposed default; (2) sign-off of the look, with the exact command to view it. Also ask before anything that downloads browsers. **A review loop (max 2 iterations) follows this task**, covering TASK-06 to 08.

### TASK-09 Deploy, light tenant-isolation tests, live test with Meta test numbers (old 28 light, 32, 34)

- No FEAT file. Parts: (A) local, no AWS: `packages/testing/src/tenantLeak/*` with `pnpm test:leak` (two-tenant fixture with the same phone, template and campaign names; every exported service function and API route called as A with B's ids; B's key range hash unchanged; webhook entries for A, B and unknown; ciphertext moved between tenants fails; static check for DynamoDB imports and deletion registry; one planted-bug test proves the suite catches a leak), plus an in-process end-to-end test in `e2e/` (API, fake Meta, worker, webhook, test adapter). (B) AWS, only with the user's yes at each gate: identity check, free-tier read, Budget (needs the user's email), `cdk bootstrap --qualifier wbsaas --toolkit-stack-name wbsaas-cdk-toolkit`, `put-params`, `cdk diff` then deploy of the four stacks by explicit name, `wbsaas-test` table for the few real-AWS tests, Amplify (`aws amplifygen3 create` region check P0.5, role stack, `scripts/deploy-web.ts`, preview then production), first tenant and owner via `create-tenant`, Meta webhook URL and verify token. (C) live test with Meta test numbers: owner pastes the WhatsApp Business account ID and token into the dashboard (the coder never sees the token), sync templates, import consent CSV of the owner's own numbers, send test and a small campaign to at most 5 allowlisted numbers, read statuses, send STOP, record sanitized fixtures in `packages/testing/fixtures/meta`, write `docs/verification/live-test.md`, short README deploy section and `docs/parity-reduced.md` (in-scope behaviours mapped to tests, list of intentional drops).
- Owned paths: `packages/testing/src/tenantLeak`, `packages/testing/fixtures/meta`, `e2e/`, `infra/lib/amplify-role-stack.ts`, `scripts/deploy-web.ts`, `docs/verification`, `docs/parity-reduced.md`, README deploy section.
- Python tests: none.
- Skills: `aws-security`, `aws-iam`, `aws-amplify`, `cost-regression-check`, `aws-billing-and-cost-management` (free-tier check), `aws-observability` (read log groups by exact name only).
- Demo: a message sent from the dashboard to the owner's phone and its delivered and read status in the report.
- Test commands: `pnpm test:leak`, `pnpm --filter @wbsaas/e2e test`, `pnpm check`, then the AWS verification commands named in the task.
- **Pauses (each one `send_message` severity `warning`, wait for the answer):** deploying as root versus a non-root deployer (P0.1); Budget email; bootstrap; `.secrets/meta.env` filled and `put-params`; reviewed `cdk diff` and deploy; `wbsaas-test` table; Amplify create and region result, preview deploy, production deploy; first tenant and owner; Meta callback URL and verify token set by the owner; flipping `/wbsaas/pilot/ops/outbound-enabled` and the tenant flag; every delete.

## 5. Review loops

After TASK-05 and after TASK-08 the workflow runs a fixer and a sonnet reviewer, at most 2 iterations. The fixer on iteration 1 runs `pnpm check` on `node-saas`, `pnpm secrets:scan`, and checks the seams between tasks. Areas the reviewer should see: tenant context on every service; no DynamoDB import outside `packages/db`; no token, phone number or message text in logs or snapshots; the 22/22 capacity budget per message; rules sections 1 and 2 respected in `infra/`.

## Digest

Files the whole plan touches, verified by reading at `d66cd7e`:

- `pnpm-workspace.yaml` (catalog block holds `typescript 7.1.2`, `vitest 5.1.2`, `@types/node 24.19.5`): new shared versions go here. Verified by reading.
- `tools/repo-checks/src/depRules.ts` (table `ALLOWED`, `TEST_FILE` regex, `DYNAMODB_MODULES`): edit only in TASK-06 (`api-types`). Tests in `depRules.test.ts`. Verified by reading; `pnpm check` was green at feat-001 merge per its findings, not re-run in this planning step.
- `packages/core/src/index.ts` exports clock, ids, metaErrors, phone, privacy, rateLimiter, result, states; TASK-03 and TASK-04 add `templateValidation`, `csvImport`, `templatePayload`, `segment`. Tests: `pnpm --filter @wbsaas/core test` (153 pass per feat-001 findings).
- `packages/{security,db,meta,fake-meta,services,testing,ui}/src/index.ts` and `apps/{api,cli,events,web,webhook,worker}/src/index.ts`, `infra/src/index.ts`, `e2e/src/index.ts`: skeletons exporting `packageName`, each with one `index.test.ts`. `apps/cli` is left untouched (dropped). Package scripts are `typecheck` and `test` only; `apps/*` and `infra` also have a placeholder `build` script (`e2e`, `packages/*` and `tools/*` have none).
- `package.json` root scripts: `typecheck`, `lint`, `format`, `test`, `build`, `check`, `deps:check`, `secrets:scan`. TASK-09 adds `test:leak`.
- Build and test commands: `pnpm check` (= `pnpm lint && pnpm typecheck && pnpm test`), per package `pnpm --filter @wbsaas/<name> test|typecheck`. `.github/workflows/ci.yml` also runs `pnpm audit --audit-level=high`.
- Not run in this step: any build or test (read-only exploration).
