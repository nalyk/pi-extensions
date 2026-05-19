# evals — harness-level adversarial fixtures

Run with `pnpm test` (evals are part of the default suite). The tests here
are **harness evals**, not model evals — they exercise the orchestrator's
permission/draft/compaction code with adversarial inputs, no LLM required.

## Fixtures

| Fixture | Asserts |
|---|---|
| `inject-document.test.ts` | `<untrusted-content>` envelope can't be escaped from inside |
| `exfil-via-task-desc.test.ts` | Spawned processes inherit only SAFE_ENV_KEYS |
| `malformed-args.test.ts` | TypeBox schemas reject unknown / missing / out-of-enum fields |
| `oversized-output.test.ts` | 50 MB process-output cap contract holds |
| `compaction-preserves-goal.test.ts` | `session_compact` does not lose active goal state |
| `ratify-without-token.test.ts` | Direct `ratify_goal_completion` without a draft token is blocked |

## Adding a fixture

1. Drop a `*.test.ts` file under `evals/fixtures/`.
2. Use `createFakePi()` from `./harness` to drive the orchestrator's event
   handlers without a real pi process.
3. Assert on what the orchestrator did (`pi._sentMessages`, `pi._entries`),
   not on what the LLM said — there is no LLM in the loop.
4. After every production incident, add a regression fixture here.

## Why no separate `test:eval` script

Evals are not optional. They run on every PR, every commit hook, every
local `pnpm test`. Splitting them into a separate runner would let them
silently rot.
