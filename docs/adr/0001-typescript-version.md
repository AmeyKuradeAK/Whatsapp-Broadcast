# ADR 0001: TypeScript version

Status: accepted, 2026-12-23

## Decision

Pin TypeScript **7.1.2** (the native compiler, npm `latest`) through the pnpm catalog in `pnpm-workspace.yaml`.

## Smoke test

A scratch project outside the repo with `@types/node` 24.19.5, `vitest` 5.1.2, `@biomejs/biome` 2.6.12 and `aws-cdk-lib` 2.279.0 (`strict`, `noUncheckedIndexedAccess`, `skipLibCheck: false`, ESM, `moduleResolution: bundler`). One file creates a CDK `App`, `Stack` and provisioned `Table` and synthesizes it. One Vitest test imports it.

| TypeScript | `tsc` on the CDK file | Vitest (imports aws-cdk-lib, runs `app.synth()`) |
| ---------- | --------------------- | ------------------------------------------------ |
| 7.1.2      | pass, 8.5 s           | pass                                             |
| 6.0.3      | pass, 44.9 s          | pass                                             |
| 5.9.3      | pass, 49.9 s          | pass                                             |

Biome does not use the TypeScript package. Vitest transpiles with esbuild, so its result does not depend on the TypeScript version. The first Vitest run failed on all three versions with the default 5 s timeout because importing `aws-cdk-lib` alone takes about 8 s on this machine. It passed with a 90 s timeout. CDK tests in Task 5 need a raised `testTimeout`.

Next.js was not part of this smoke test (Task 21 installs it and must re-check the pin).

## Consequences

- Type checking is about 5 times faster than 6.x on this machine.
- `erasableSyntaxOnly` is on, so no enums, namespaces or parameter properties. This also lets Node 24 run `.ts` files directly (used by `tools/repo-checks`).
- If a later dependency (Next.js, CDK) breaks under 7.x, fall back to 6.0.3 by changing the catalog entry, and record it here.
