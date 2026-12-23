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

## Legacy Python

```
cd legacy-python
python -m pytest -q    # 619 tests
```

The Python tree is tagged `python-v1-ff40af7`. Its README is `legacy-python/README.md`.

## Rules for contributors and agents

The plan and the shared rules live in `.agents/tasks/` (not committed). Key limits: AWS region `ap-south-1` only, resource names start with `wbsaas-`, total spend at most USD 1.50 per month, never commit `.env*` or `.secrets/`.
