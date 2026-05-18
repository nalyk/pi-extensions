# dream

Background memory consolidation for pi. While you sleep (or just between sessions), `dream` scans recent session transcripts, distils them into compact Markdown notes under `~/.pi/agent/memory/`, and — when enabled — injects the most relevant notes into future prompts.

## How it works

1. On `session_start`, `dream` checks eligibility: enough touched sessions, enough time since the last run, no stale lock.
2. If eligible, it spawns a child `pi` subagent (using the same binary that launched the host session) with a tight prompt asking it to summarise the recent sessions into per-topic memory files.
3. Output is written atomically to the memory directory, capped by byte/line budgets so the store does not grow unbounded.
4. On the next session, the relevant memory files are optionally injected as a message or system-prompt suffix.

Concurrency is guarded by a PID + boot-id lock file; `/dream repair-lock` will clear a stale lock if a previous run was killed.

## Commands

`/dream [subcommand]`

| Subcommand | Effect |
|---|---|
| *(none)* | Run a real consolidation pass now |
| `status` | Show current settings, last run, and lock state |
| `dry-run` | Show what the next run would do without writing anything |
| `repair-lock` | Remove a stale lock file (older than `maxLockAgeMs`) |
| `on` (`resume`) | Re-enable auto-dream **and** memory injection for this project |
| `off` (`pause`) | Disable auto-dream for this project (writes `dream.auto = false`) |
| `inject-on` | Enable memory injection for this project only |
| `inject-off` | Disable memory injection for this project only |
| `cancel` | Abort an in-flight consolidation run |

## Settings

Reads from `~/.pi/agent/settings.json` (global) and `<project>/.pi/settings.json` (project, takes precedence). Both `dream.*` and top-level fallbacks are honoured:

| Key | Default | Purpose |
|---|---|---|
| `dream.auto` | `true` | Run automatically on `session_start` when eligible |
| `dream.autoMemory` | `true` | Allow writing memory files at all |
| `dream.autoInject` | `true` | Inject memory snippets into new sessions |
| `dream.injectMode` | `"message"` | `"message"` or `"systemPrompt"` |
| `dream.injectTopicsK` | — | How many memory topics to inject per session |
| `dream.injectMaxBytes` | — | Hard cap on injected memory size |
| `dream.memoryDir` | `~/.pi/agent/memory` | Where memory files live |
| `dream.minIntervalMs` | 24 h | Minimum time between auto runs |
| `dream.minTouchedSessions` | 5 | Skip the run if fewer sessions changed recently |
| `dream.maxSessionsPerRun` | 12 | Cap on how many sessions a single run will read |
| `dream.maxLockAgeMs` | 20 min | When a lock becomes "stale" |
| `dream.subagentTimeoutMs` | 15 min | Timeout for the consolidation subagent |
| `dream.maxMemoryBytes` / `maxMemoryLines` | 25 KB / 200 | Per-file caps |
| `dream.maxTopicBytesTotal` / `maxTopicBytesEach` | — | Aggregate caps across memory files |
| `dream.maxGrepBytes` | — | Cap on raw transcript bytes scanned per session |
| `dream.piBinary` | inferred | Override the pi binary used to spawn the subagent |

## Dependencies

- `@earendil-works/pi-coding-agent`
- `@earendil-works/pi-tui` (`Text`)
- Node stdlib: `node:child_process`, `node:crypto`, `node:fs`, `node:os`, `node:path`
