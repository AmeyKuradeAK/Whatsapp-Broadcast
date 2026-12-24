# Handoff: Node.js SaaS rewrite (paused 2026-12-24)

This branch (`node-saas-handoff`) exists only to carry the planning notes to another machine. Do not merge it into `node-saas` or `main`. The files here are copies of the local, uncommitted `.agents/tasks/` notes. The AWS account ID is replaced with `<aws-account-id>`.

## Where the work stands
| Branch on `fork` | Head | What it holds |
|---|---|---|
| `node-saas` | `128d13a` | Integration branch. Tasks 0 to 3 done and merged, `pnpm check` green. |
| `node-saas-wave1` | `c334a99` | Track branch. Same as `node-saas` plus one WIP commit with partial Task 4 (sending). Untested, not merged. |
| `node-saas-handoff` | this branch | These notes. |

`main` is still the Python app (ff40af7, tag `python-v1-ff40af7`) and is the behaviour reference.

Done (counts from the last runs on `node-saas`):
- Task 0: bootstrap, legacy Python moved to `legacy-python/` (619 Python tests pass).
- Task 1: foundation, core, security, data layer (core 188, security 68, db 72 + 1 skipped real-AWS test).
- Task 2: Meta client and fake Meta server (meta 42, fake-meta 51).
- Task 3: tenants and users, contacts with consent and opt-out, templates (services 73).

Next, in order: finish Task 4 from the WIP commit, then Tasks 5 to 9. A review loop runs after Task 5 and after Task 8. Details are in `whatsapp-saas-node-progress.md` (status table) and `reduced/features/TASK-04.json` to `TASK-09.json`.

Nothing exists on AWS for this project. No AWS command has been run. Nothing was pushed to `origin` (that remote was removed; `fork` is the only remote).

## Files here
- `node-saas-agent-rules.md`: rules every agent reads first. Section 0 is the reduced 9-task scope and the user decisions.
- `whatsapp-saas-node-plan.md`: the original 36-task plan, used as the detailed spec for in-scope parts.
- `whatsapp-saas-node-progress.md`: status table for the 9 tasks.
- `meta-setup-checklist.md`: what the user has to set up on the Meta side.
- `reduced/plan.md`, `reduced/context.json`, `reduced/features/TASK-01..09.json`: the reduced plan and per-task specs with findings.

## Set up the new machine
1. `git clone https://github.com/AmeyKuradeAK/Whatsapp-Broadcast.git Whatsapp-Broadcast-` and rename the remote: `git remote rename origin fork`. Never add the upstream repo as a push target.
2. Restore the notes: copy this `handoff/` folder to `.agents/tasks/` in the main checkout, and put `reduced/` under `.agents/tasks/node-saas-run/reduced/`. Keep `.agents/` and `.kiro/` out of git (add them to `.git/info/exclude`).
3. Worktrees: `git worktree add .worktrees/node-saas node-saas` and `git worktree add .worktrees/node-saas-wave1 node-saas-wave1`.
4. Tooling: Node 24 or newer, `npm install -g pnpm@12.30.1`, then `pnpm install` in each worktree. No Docker or Java needed.
5. The notes use absolute paths under `c:\Dev-Drive\Whatsapp-Broadcast-`. Use the same path, or tell the workflow the new one.
6. `.secrets/meta.env` is not in git. Recreate it from `meta-setup-checklist.md` when Task 9 needs it.
7. Kiro permissions: the user-level file must be named `~/.kiro/settings/permissions.yaml` (with an "s").

## User decisions to keep
- 9 tasks only (rules section 0). Outbound only: no auto-reply engine, no AI. Inbound handling is delivery status and STOP / opt-out.
- Clients connect WhatsApp by pasting their WhatsApp Business account ID and access token in the dashboard. Embedded Signup v5 and Coexistence are future scope.
- Region ap-south-1, everything inside the AWS always-free allowances, cost cap USD 1.50 a month, all AWS safety rules in the rules file.
- Models: Sonnet (claude-sonnet-5.5) for planning, reasoning and review; haiku-5.5 (claude-haiku-5.5) for code. Never Opus. No crew agents, standard workflow agents only.
- Coder steps run one at a time (the old machine had memory pressure).
- Ask the user before any AWS deploy or resource creation, any push, any delete, the Amplify production deploy, the AWS Budget email and filling `.secrets/meta.env`.

## Points for the reviewer
- Held-then-dropped template messages arrive as failed `132015`, not `135000` as the plan says. The comment in `packages/core/src/metaErrors.ts` is stale, and the `135000` rule (pause all sending) should be checked before Task 4 relies on it.
- Webhook BSUID fields are `from_user_id` / `from_parent_user_id` (inbound) and `recipient_user_id` (status). Task 5 must use these names.
- Graph API version is v27.0 (the Python app used v26.0).
- Codes the classifier does not cover yet, for Task 4: 130403, 131000, 131062, and auth codes 0, 10, 200.
- A token that covers several messaging accounts needs `messaging_account_id` in sends.
- The test DynamoDB engine is an in-memory adapter (dynalite lacks TransactWriteItems).

## Still blocked on the user
- Email address for the AWS Budget alert.
- Meta values for `.secrets/meta.env`.
- Domain and privacy policy, only for real clients later (not for the Task 9 test with Meta test numbers).

## Prompt to start the new session
> Create a workflow (no crew agents) to continue the Node.js SaaS rewrite. Read `.agents/tasks/node-saas-agent-rules.md` first, then `.agents/tasks/whatsapp-saas-node-progress.md` and `.agents/tasks/HANDOFF.md`. Finish Task 4 on `node-saas-wave1` starting from WIP commit `c334a99`, then Tasks 5 to 9 per `.agents/tasks/node-saas-run/reduced/`. Sonnet for reasoning and review, haiku-5.5 for code, never Opus. Coder steps one at a time.
