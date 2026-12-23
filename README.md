# WhatsApp Broadcast: multi-tenant SaaS (Node.js rewrite)

Work in progress on branch `node-saas`. `main` still holds the single-tenant Python service until the cutover (plan Task 36).

## Layout

| Path                                      | What it is                                                |
| ----------------------------------------- | --------------------------------------------------------- |
| `packages/core`                           | Pure domain rules, no I/O                                 |
| `packages/meta`                           | Graph client, webhook schemas, signature                  |
| `packages/db`                             | The only package allowed to touch DynamoDB                |
| `packages/security`                       | Token vault, config loader, session crypto                |
| `packages/services`                       | Use cases (templates, campaigns, send, onboarding, flows) |
| `packages/fake-meta`, `packages/testing`  | Fake Graph/webhook server and shared test helpers         |
| `packages/ui`                             | Design tokens and components (skeleton)                   |
| `apps/webhook`, `events`, `worker`, `api` | Lambda entry points                                       |
| `apps/cli`, `apps/web`                    | Operator CLI, dashboard (placeholder)                     |
| `infra/`                                  | CDK app (skeleton)                                        |
| `e2e/`                                    | End-to-end tests (skeleton)                               |
| `tools/repo-checks`                       | Dependency-rule checker and secret scanner                |
| `legacy-python/`                          | Frozen Python service, kept as the behavioural oracle     |
| `docs/adr/`                               | Architecture decision records                             |

Dependency rule (checked by `pnpm lint`): `core` imports nothing from the workspace; `meta`, `db`, `security` import only `core`; `services` imports those four; apps import `services` and below; `web` imports only `ui`. Only `packages/db` may import the DynamoDB AWS SDK clients. See `tools/repo-checks/src/depRules.ts`.

## Requirements

Node 24 or newer (`.nvmrc`), pnpm 12.30.1 (`packageManager` in `package.json`; `npm install -g pnpm`, or `corepack enable`).

## Commands

```
pnpm install --ignore-scripts
pnpm typecheck     # tsc in every package, through Turborepo
pnpm lint          # Biome check + dependency rule
pnpm format        # Biome format --write
pnpm test          # Vitest in every package
pnpm build         # Turborepo build (no real bundles yet)
pnpm check         # lint + typecheck + test
pnpm secrets:scan  # scan tracked files for secrets
```

Secret scan on every commit (opt-in, changes your local git config):
`git config core.hooksPath .githooks`

## Environment

Copy `.env.example` to `.env` for local runs. Names and defaults are in that file. Values are never committed.

Settings read from the environment (`packages/security/src/config.ts`):

- `STAGE`: `local`, `test` or `pilot`. `pilot` refuses unsigned webhooks and the local dev key provider.
- `LOG_LEVEL`: `debug`, `info`, `warn` or `error`.
- `GRAPH_API_VERSION`: Meta Graph API version, for example `v27.0`.
- `GRAPH_BASE_URL`: Graph base URL. Must use https outside `STAGE=local`.
- `ALLOW_UNSIGNED_WEBHOOKS`: accept webhooks without a signature. Local only.
- `DEFAULT_TEMPLATE_LANGUAGE`: template language when none is given.
- `OPT_OUT_KEYWORDS`: comma-separated opt-out keywords, compared case-insensitively.
- `BLOCK_MARKETING_TO_US_NUMBERS`: block marketing templates to US numbers.
- `SEND_RATE_PER_SECOND`: send rate per account.
- `PER_RECIPIENT_MIN_INTERVAL_SECONDS`: minimum gap between two messages to one person.
- `DAILY_LIMIT_FALLBACK`: unique-recipient daily limit used before Meta reports one.
- `DAILY_LIMIT_SAFETY_MARGIN`: share of the daily limit that may be used (0.1 to 1).
- `SEND_WINDOW_START_HOUR`, `SEND_WINDOW_END_HOUR`: marketing send window, in `SEND_WINDOW_TIMEZONE`.
- `SEND_WINDOW_TIMEZONE`: IANA time zone of the send window.
- `SENDING_LEASE_SECONDS`: lease length for one account's send loop.
- `UNKNOWN_RECONCILE_MINUTES`: wait before an unconfirmed send is reconciled.
- `EVENT_MAX_ATTEMPTS`: receive attempts before a webhook event goes to the dead-letter queue.
- `WBSAAS_REAL_AWS_TESTS`: test-only. Set to `1` to run the real-DynamoDB tests against `wbsaas-test`.

Secrets are not environment variables. They live in SSM Parameter Store under `/wbsaas/pilot/`: `meta/app-id`, `meta/app-secret`, `meta/verify-token`, `vault/master-v1`, `proxy/shared-secret`, `ops/alert-webhook` (optional). The kill switch is the String parameter `ops/outbound-enabled` (`true` or `false`). It is read through `createPlatformSettings`.

## Legacy Python

```
cd legacy-python
python -m pytest -q    # 619 tests
```

The Python tree is tagged `python-v1-ff40af7`. Its README is `legacy-python/README.md`.

## Rules for contributors and agents

The plan and the shared rules live in `.agents/tasks/` (not committed). Key limits: AWS region `ap-south-1` only, resource names start with `wbsaas-`, total spend at most USD 1.50 per month, never commit `.env*` or `.secrets/`.
