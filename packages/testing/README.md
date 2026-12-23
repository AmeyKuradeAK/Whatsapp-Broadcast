# @wbsaas/testing

Test support for the monorepo. It is private, is imported only from test files and demos, and never from production code.

## Test engine: in-memory, not DynamoDB Local or dynalite

Rules: no Java, no Docker, no DynamoDB Local. The engine question was settled by a probe on 2026-12-24.

| Capability packages/db needs                                                     | dynalite 4.0.0                                                                                                            |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| CreateTable, PutItem, GetItem                                                    | yes                                                                                                                       |
| Conditional put (`attribute_not_exists`) returns ConditionalCheckFailedException | yes                                                                                                                       |
| UpdateItem with SET and ADD and a condition                                      | yes                                                                                                                       |
| Query with `begins_with` on the sort key                                         | yes (not exercised with data in the probe)                                                                                |
| TransactWriteItems                                                               | **no**: answers `UnknownOperationException`                                                                               |
| ReturnConsumedCapacity                                                           | returns total `CapacityUnits` only                                                                                        |
| Install                                                                          | pulls `level` and `classic-level`, which need a native build; pnpm 12 blocks the build script (`ERR_PNPM_IGNORED_BUILDS`) |

Because transactions are missing and the install needs a native build step, the chosen engine is `src/memoryDdb.ts`. Probe script: run outside the repository, not kept.

`memoryDdb.ts` implements the storage contract of `packages/db/src/dataClient.ts`: the same method names and plain-object shapes, SDK-style error names (`ConditionalCheckFailedException`, `TransactionCanceledException` with `CancellationReasons`), and the expression subset the repositories build. `memoryExpressions.ts` evaluates that subset. An unused or undefined placeholder raises `ValidationException`, as in DynamoDB.

Consumed capacity follows the estimator in `packages/db/src/capacity.ts`. A write costs 1 WU per 1 KB (rounded up). A read costs 1 RCU per 4 KB, or half that when eventually consistent. The engine copies those rules and does not import `@wbsaas/db`, so this package has no dependency on db and there is no cycle with db's tests.

## Layout

- `src/memoryDdb.ts`, `src/memoryExpressions.ts`: the engine and its evaluator.
- `src/ddb.ts`: `createTestDdb({ table })`. Each call gives one isolated table. Pass the table from `@wbsaas/db/schema` (`MAIN_TABLE`).
- `test/memoryDdb.test.ts`: fidelity tests for conditions, updates, queries, TTL, transactions, batches and the estimator.

## Demo

`pnpm --filter @wbsaas/testing demo:db` writes one tenant item, reads it back and prints the consumed write units. The code is in `packages/db/test/demo/db-demo.ts` because it needs the repositories. This script only starts it.

## Real AWS

The real-DynamoDB tests are in `packages/db/test/aws` and are skipped unless `WBSAAS_REAL_AWS_TESTS=1`. This package never calls AWS.
