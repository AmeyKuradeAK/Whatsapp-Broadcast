# ADR 0002: Monorepo layout

Status: accepted, 2026-12-23

## Decision

One repository, pnpm workspaces plus Turborepo, with the layout of plan section 3.2: `packages/*` (libraries), `apps/*` (Lambda entry points, CLI, dashboard), `infra/`, `e2e/`, `tools/*`, `docs/`.

- **Internal packages are consumed as source.** Each package's `exports` points at `src/index.ts`. There is no per-package build. Apps and Lambdas will be bundled by esbuild in their own tasks. Apps and `infra/` have a placeholder `build` script until then.
- **Shared tool versions** (TypeScript, Vitest, `@types/node`) live in the pnpm `catalog`.
- **Layering is enforced by a script**, `tools/repo-checks/src/depRules.ts`, run by `pnpm lint` and by its own Vitest tests. It was chosen over dependency-cruiser or a Biome rule because it needs no extra dependency, reads `package.json` as well as imports, and expresses the DynamoDB rule directly. It uses a regex over comment-stripped source, which can over-report but not miss an import. Test files may additionally use `@wbsaas/testing` and `@wbsaas/fake-meta` (not in `core`, `ui`, `web`, `tools`).
- `infra` may import `core` and `db` (the table schema is shared with CDK). `web` may import `ui` and a future generated API types package.
- Biome handles format and lint for the whole repo (`legacy-python/` excluded). Vitest runs per package.
- CI installs with `--ignore-scripts`.

## Consequences

Adding a package needs an entry in the `ALLOWED` table of `depRules.ts`, otherwise `pnpm lint` fails. That is intended.
