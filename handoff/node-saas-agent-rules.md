# Rules for every agent working on the Node.js SaaS rewrite

Read this file completely before doing anything. It is shared by all agents. The plan is `c:\Dev-Drive\Whatsapp-Broadcast-\.agents\tasks\whatsapp-saas-node-plan.md` (36 tasks in section 11, verified 2026-12-23). The user's amendments below override the plan wherever they differ. The Python code at `main` (ff40af7) is the behavioural oracle; after Task 1 it lives in `legacy-python/` on the `node-saas` branch.

## 0. Reduced scope (user decision, 2026-12-24, overrides the plan's 36-task list)
The work is cut to 9 tasks. Old plan tasks are merged as shown; only the parts listed are built.
1. Foundation: core, security, data layer (old 2, 3, 6).
2. Meta client and fake Meta server (old 4, 7).
3. Tenants and users, contacts with consent and opt-out, templates (old 8, 10, 11).
4. Sending: send path, campaigns, status and reporting, worker Lambda (old 12, 13, 14, 15).
5. Webhook receiver: status updates and STOP / opt-out only (old 9, a small part of 16).
6. API and Cognito sign-in (old 17, 18, 19).
7. CDK infrastructure for all of the above (old 5, plus log retention from 30).
8. Dashboard: sign-in, connect WhatsApp, templates, contacts, campaigns, reports (old 21, 22, 23, 24).
9. Deploy, tenant-isolation tests, live test with Meta test numbers (old 28 light, 32, 34).
Decisions:
- Clients connect WhatsApp by pasting their WhatsApp Business account ID and access token in the dashboard. Embedded Signup v5 and Coexistence are future scope: do not build them now.
- Outbound only. No auto-reply flow engine, no AI. Inbound handling is limited to delivery status and STOP / opt-out.
- Dropped: old Tasks 20, most of 16, 25, 26, 27, 29, most of 30, 31, 33, 35, 36.
- Parity with Python covers the in-scope main paths only; port only the Python tests for in-scope behaviour, not all 619.
- Region stays ap-south-1 (the free tier covers it); the AWS and cost rules below are unchanged.
- Models: reasoning, planning and review steps use Sonnet; code steps use haiku-5.5; never Opus.

## 1. Hard AWS safety rules (shared root account, other live systems)
The AWS CLI uses the ROOT user of an account that also runs the user's OTHER live servers and other agent sessions in us-east-1, eu-central-1 and ap-south-1. The shared default region in the CLI config is **us-east-1**, which is the wrong region for this project.
1. NEVER run `aws configure`, `aws login`, `aws sso login`, or change any shared config, profile, default region or environment variable permanently. Pass the region per command or per process only: `aws ... --region ap-south-1`, or `$env:AWS_REGION='ap-south-1'` inside the same command invocation. Do not use the default region.
2. Everything you create is NEW, in **ap-south-1 only**, names prefixed `wbsaas-`, tagged `project=wbsaas` (plus `app=wbsaas`, `env=pilot`, `owner=ameyk`, `managed-by=cdk` where the resource supports tags), created by our own CDK stacks wherever possible.
3. NEVER list, describe, modify or delete resources you did not create. No `ec2 describe-instances`, no `dynamodb list-tables`, no `lambda list-functions`, no `s3 ls`, no `cloudformation list-stacks`, no listing of other accounts' anything. Inspect `wbsaas-*` resources only by their exact name or ARN. The only allowed account-level reads are `aws sts get-caller-identity` and the read-only `aws freetier get-free-tier-usage` / `get-account-plan-state` (these two use `--region us-east-1` because that is where their endpoint is).
4. CDK: the app fixes `env: { account, region: 'ap-south-1' }` and a code guard throws for any other region or any resource name not starting with `wbsaas`. `cdk bootstrap` only with `--qualifier wbsaas --toolkit-stack-name wbsaas-cdk-toolkit`. Always `cdk diff` first and abort if it touches or imports anything not named `wbsaas*`. Deploy by explicit stack name (never a wildcard). No `fromLookup` or any context lookup that would read the account.
5. Deletes only of `wbsaas-*` resources that you created, and only after the user says yes. No wildcard IAM policies on app roles: least privilege per Lambda. No customer-managed KMS.
6. Never print secrets, tokens or credentials in output, logs, commits or files. Never commit `.env*`, `.secrets/`, `cdk.out/`, `.amplify/`.
7. If a command would create anything that is not covered by the plan or this file, or would cost money, STOP and report instead of running it.

## 2. Cost cap: total AWS spend for this project <= USD 1.50 per month
- NO SES, NO email sending service. Tenant notifications are dashboard banners plus an optional operator webhook (SSM `/wbsaas/pilot/ops/alert-webhook`). Cognito uses only its built-in default email within free limits (verify the limit); if that is not enough, admin-created users with a temporary password shown to the platform admin.
- NO KMS customer-managed key (SSM SecureString with the AWS managed key), NO PITR in the pilot, NO API Gateway, NO NAT or VPC, NO CloudFront, NO Secrets Manager, NO CloudWatch alarms (all 10 free alarms are already used by the account), CloudWatch log retention 7 days, low log volume, minimal Lambda memory, NO DynamoDB Streams, NO DynamoDB Auto Scaling, NO GSIs in v1, provisioned capacity only (main table 22 RCU / 22 WCU; test table `wbsaas-test` 3 / 3; Standard table class; the free tier is 25/25 per Region).
- Any infra change that adds a billable resource must be flagged in the PR/commit message and fails review (cost guard in CI; use the `cost-regression-check` skill idea). Avoid Cost Explorer API calls (they cost money). Use `aws freetier get-free-tier-usage` to check consumption.

## 3. Git rules
- Integration branch: `node-saas` (from `main` ff40af7). The worktree `c:\Dev-Drive\Whatsapp-Broadcast-\.worktrees\node-saas` holds it. Parallel tracks use their own worktree and branch `node-saas-<track>` created from the current `node-saas` head, under `c:\Dev-Drive\Whatsapp-Broadcast-\.worktrees\`.
- Work ONLY inside your own worktree. Never edit files in `c:\Dev-Drive\Whatsapp-Broadcast-` (the main checkout) or in another agent's worktree. Never check out another branch in a worktree that is not yours.
- Commit in logical commits per task (conventional commit messages, e.g. `feat(core): port state machine (Task 2)`). Commit often. Do not rewrite shared history. No force pushes. No `git reset --hard` on anything you did not just create.
- Own only the paths the plan lists for your task ("Owns"). If you must touch a shared file (root `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `turbo.json`, `pnpm-lock.yaml`), keep the change minimal, and never hand-edit `pnpm-lock.yaml`: it is regenerated with `pnpm install` (lockfile merge conflicts are resolved by regenerating).
- Push ONLY to the remote named `fork` (`https://github.com/AmeyKuradeAK/Whatsapp-Broadcast.git`) and only when told to, as `node-saas` or `node-saas-<track>`. NEVER push to `origin` (upstream `HARSHP55555/Whatsapp-Broadcast-`). Do not open a PR. Do not modify the Python tree except the Task 1 move into `legacy-python/`. `main` stays Python until Task 36.
- `.kiro/` and `.agents/` are never committed (excluded locally). `.secrets/` is never committed.

## 4. Environment (Windows, PowerShell)
- Shell is pwsh. Use `;` not `&&`. Quote paths. Do not start long-running foreground processes (dev servers, watchers); run servers in the background or avoid them. Use `--run` style single-shot test commands.
- Local Node is v26.13.1; Lambda runs `nodejs24.x`. Target Node 24 (`.nvmrc` 24, `engines >=24`, esbuild/tsc target for Node 24) and avoid APIs not in Node 24. `pnpm` is not installed yet: install it with `npm install -g pnpm` (acceptable) or use `npx -y pnpm@<version>`; record what you did. Do NOT install Docker or Java. Do not install anything else globally without saying why.
- No DynamoDB Local (needs Java/Docker). Test strategy: (a) fast tests against an in-process fake of the small DynamoDB surface that `packages/db` uses: evaluate pure-Node `dynalite` first and VERIFY it supports conditional writes, update expressions, transactions and `ReturnConsumedCapacity`; if it does not, write a minimal in-memory adapter behind the same interface and test its fidelity; (b) a FEW real-DynamoDB integration tests on AWS against table `wbsaas-test` (3 RCU / 3 WCU, ap-south-1) with item keys under a unique test prefix, deleting only the items you created. Keep the real-AWS tests tiny.
- Verify before relying: when you write code that depends on Meta behaviour (Embedded Signup v5, webhook fields including `history`, `smb_app_state_sync`, `smb_message_echoes`, account model, Graph version), re-check the official Meta docs (developers.facebook.com) with web search or fetch and note any drift from the plan in your final message. Never use outdated behaviour.

## 5. Quality bar and skills
- TypeScript strict. Biome for lint and format. Vitest for tests. Every task ships its own tests and the Demo from the plan; run the tests and typecheck and lint for what you touched (and the whole workspace when you touch shared config) before you report. A task is not done until the tests pass; say honestly what is not done.
- Load and follow the skills the plan names for your task (plan section 14.1), for example: `aws-cdk`, `aws-cloudformation`, `aws-iam`, `aws-serverless`, `aws-database`, `aws-sdk-js-v3-usage`, `aws-auth`, `aws-security`, `aws-observability`, `cost-regression-check`, `aws-amplify`; dashboard work: `frontend-design-deslop`, `impeccable`, `designing-beautiful-websites`, `no-ai-design-slop`, `better-typography`, `web-typography`, `microinteractions`, `product-designer`, `ux-heuristics-audit`, `web-design-guidelines`, `core-web-vitals`, `ux-audit`. Do not install external skills.
- Preserve every behaviour of the Python version that the plan's module mapping (section 5) lists. Port the matching Python tests (the plan names them) so the parity checklist can be ticked.
- Multi-tenant: every service takes a tenant context; DynamoDB is only touched through `packages/db`. Never log tokens, phone numbers or message text.
- No new dependency without a reason; check each new dependency's license and that it has no known vulnerability (`pnpm audit`).

## 6. Reporting
Your final message MUST contain: task numbers completed (and any not completed, with the reason); the branch and head commit sha; the exact test, typecheck and lint commands you ran with the pass counts; files and packages created; decisions you made that differ from the plan and why; anything blocked and what the user must do; AWS resources you created (exact names) or "none"; confirmation that you stayed within the rules above (or exactly where you did not). Keep it factual and short. Do not claim anything you did not run.
