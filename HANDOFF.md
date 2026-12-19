# HANDOFF: WhatsApp outbound (template) messaging

Written when the local session was shut down mid-run. This branch (`kiro-handoff`) holds only docs and `.kiro/`. It is **not** for the upstream PR. All code lives on the other branches listed below.

## Goal
Add business-initiated, template-based WhatsApp messaging (cold/broadcast outreach to opted-in contacts) to this FastAPI + MongoDB + Meta Cloud API bot, keep the existing inbound "Hi" menu flow working, fix the audit findings, and make everything verifiable from the command line (`python -m app.cli preflight`) instead of the Meta developer site.

Then open ONE pull request from the fork's `whatsapp-outbound` branch to upstream `HARSHP55555/Whatsapp-Broadcast-` `main`. The user does not own upstream. The PR must not contain `.kiro/`, `.agents/`, `docs/handoff/` or this file.

## Read first (in this branch)
- `docs/handoff/audit-and-plan.md`: audit of the original code (findings #1 to #25), verified Meta platform rules with sources, phased plan, open decisions.
- `docs/handoff/plan.md`: the implementation plan the workflow produced (decisions in section 1, audit map in section 2, shared contract in section 5, ordered checklist at the bottom).
- `docs/handoff/features/FEAT-001.json ... FEAT-008.json`: per-feature specs, steps, acceptance criteria, and (for finished ones) the agent's findings.
- `docs/handoff/context.json`, `task.json`: workflow context.

## Decisions already made by the user
- Direct Meta WhatsApp Cloud API (no BSP). One phone number, one WABA. MongoDB stays.
- Audience = opted-in contacts only. Opt-in evidence stored; CSV import rejects rows without it; STOP/unsubscribe suppresses; sends are blocked without opt-in for that template category.
- Fix all audit findings, not only those blocking outbound.
- No new infrastructure (no Redis): Mongo-backed worker.
- Everything tested against a fake Meta HTTP server and Mongo test doubles. No real credentials exist yet. Never call live Meta in tests.

## Branch state (all pushed to the fork `AmeyKuradeAK/Whatsapp-Broadcast`)
Base: upstream `main` = `fddd99735a8a9094ae76f6225b03114d0556ff04`.

| Branch | Head | Feature | State |
|---|---|---|---|
| `whatsapp-outbound` | `88b1432` | FEAT-001 deps/config, FEAT-002 data model + state machine + lease claim, FEAT-003 error classifier, Meta client rework, fake Meta server | Done. 207 tests passed. This is the integration branch and future PR branch. |
| `whatsapp-outbound-inbound` | `f0897f5` | FEAT-004 webhook event pipeline, inbound hardening, lifespan, health, compose, Dockerfile | Done. 255 passed on that branch. |
| `whatsapp-outbound-templates` | `a2f061c` | FEAT-005 template management, preflight service | Done. 282 passed on that branch. |
| `whatsapp-outbound-contacts` | `038cc50` | FEAT-007 contacts, opt-in/out, status tracking, reply handover, flow extraction, reporting | Done. 291 passed on that branch. |
| `whatsapp-outbound-send` | WIP commit on top of `88b1432` | FEAT-006 outbound send service, rate limiter, campaigns, campaign worker, account events | **Interrupted, unverified.** Files exist with tests. A run with `pytest -x` showed `tests/test_campaign_worker.py::test_a_spam_rate_error_trips_the_circuit_and_keeps_every_recipient` failing; the rest of the suite was not run to completion. Needs finishing and a full green run. |

Every track branch forks from `88b1432`. Each track owns disjoint files (listed in `docs/handoff/plan.md`), so merges should be clean apart from small seams (imports, the dispatch table, compose `campaign-worker` command).

## What is left, in order
1. **Finish FEAT-006** on `whatsapp-outbound-send`: fix the failing circuit-breaker test, run the whole suite, check the required tests in `docs/handoff/features/FEAT-006.json` and plan item 6 (worker idempotency: two workers racing send once; crash before `send_started_at` re-queues; crash after the HTTP call ends `unknown` and a status webhook resolves it; no recipient lost; 131049, 131050, 5xx, timeout, throttle paths; circuit breaker; kill switch). Commit as `feat: send service, rate limiter, campaigns, worker`.
2. **Integrate** (plan item 8): on `whatsapp-outbound`, `git merge --no-ff` the four track branches one at a time (inbound, templates, send, contacts). Run the full suite after the last. Fix seams: import cycles, dispatch table in `events.py` resolving every target, the stubs that FEAT-005/007 replace (`handle_template_event`, `handle_user_preferences`), compose `campaign-worker` command matching `app/workers/campaign_worker.py`.
3. **FEAT-008** (plan item 9): admin REST API (`app/routers/admin.py`, X-API-Key), CLI (`app/cli.py`), README rewrite, `docs/meta-whatsapp-api-research.md`, CONTRIBUTING, `.env.example` listing every env var. Spec: `docs/handoff/features/FEAT-008.json`. The CLI must start with no credentials so `preflight` can report them as FAIL.
4. **Review and fix** (plan item 10): run the full suite and `pip-audit`; cross-check every audit finding #1 to #25 (plan section 2) against the code; fix or record each as not done with a reason.
5. **Ship:** rebase `whatsapp-outbound` on upstream `main` (`git fetch origin` after adding the upstream remote), rerun the suite, confirm the branch diff contains no `.kiro/`, `.agents/`, `docs/handoff/`, or secrets, push to the fork, give the user the PR title/description. The user opens the PR (no `gh` on the local machine; check if it exists in the cloud session).
6. Write `docs/` or a report listing what was built, what was not, test output, exact env vars and Meta-side setup still needed, and the preflight and first-test-send commands.

## Environment
- Python: the local machine used 3.15.2, which forced dependency upgrades (old pins have no wheels). `requirements.txt` (runtime) and `requirements-dev.txt` (pytest, pytest-asyncio, mongomock-motor, flake8, mypy, black, pip-audit) were split in FEAT-001. Use a venv outside the repo: `python -m venv ../venv && pip install -r requirements.txt -r requirements-dev.txt`.
- Run tests from a branch root: `python -m pytest -q` with no `WHATSAPP_*` variables set in the shell.
- No Docker was available locally; compose and Dockerfile changes are reviewed, not built.
- Paths inside `docs/handoff/plan.md` and the FEAT json files are Windows paths of the local machine (`c:\Dev-Drive\Whatsapp-Broadcast-\.worktrees\...`). Map them to your checkout. Use `git worktree` per branch if you want the same layout.
- Windows line endings: git warned LF will become CRLF locally. Not a problem.

## Needed from the user (Meta side), later
Do not ask the user to paste secrets into chat. They go in `.env` or the cloud environment's secrets.
1. Meta Business portfolio with a WhatsApp Business Account and a registered phone number; business verification started (lifts daily recipient limit from 250 to 2,000).
2. Meta app (Business type) with WhatsApp product: App ID and App Secret (`WHATSAPP_APP_SECRET`).
3. Permanent System User token with `whatsapp_business_messaging` and `whatsapp_business_management`, system user assigned to the WABA.
4. Phone Number ID and WABA ID.
5. A webhook verify token chosen by the user, same in `.env` and the Meta dashboard.
6. A payment method on the WABA (else error 131042).
7. Public HTTPS URL for the webhook. In the Meta dashboard set the callback URL and subscribe: `messages`, `message_template_status_update`, `message_template_quality_update`, `phone_number_quality_update`, `account_update`, `account_alerts`, `business_capability_update`, `user_preferences`.
8. A test recipient (Meta test number or the user's own phone) for `TEST_SEND_ALLOWLIST`.
Once these exist: `python -m app.cli preflight`, then `python -m app.cli send-test ...` (exact commands will be in the README after FEAT-008).

## Rules to keep
- Opt-in is required for template sends. Do not add a path that sends to a contact without recorded opt-in for the template's category.
- No real credentials in the repo, logs, or tests. No full phone numbers or message text in logs.
- Existing inbound greeting/menu tests must pass without assertion changes.
- Do not push to `HARSHP55555/Whatsapp-Broadcast-` directly. Push only to the user's fork.
