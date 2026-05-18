# pi-orchestrator

Two coordinated layers in one extension:

1. **Durable goals** — a Codex-style persistent objective with token budget, status, and resume logic, exposed via `/goal` and the `get_goal` / `create_goal` / `update_goal` tools.
2. **Structured task + process board** — multi-list tasks with claim/release leasing, evidence, deletion reasons, and background processes the agent can spawn, poll, and clean up.

Both layers share a single module-level state with a single state-type key (`pi-orchestrator-state-v1`), so there is no load-order race between them.

## Slash commands

| Command | Effect |
|---|---|
| `/tasks` | Print a one-line summary of every task list: completed / total, blocked count, currently-active task |
| `/goal` | Show current goal status |
| `/goal pause` | Pause the active goal |
| `/goal resume` | Resume a paused goal |
| `/goal clear` | Clear the goal |
| `/goal status` | Same as no argument — print status |
| `/goal budget` | Show / inspect the token budget |

## Tools registered for the agent

### Task list

| Tool | Purpose |
|---|---|
| `TaskCreate` | Add a new task to a list |
| `TaskList` | List tasks (filterable) |
| `TaskReadyList` | List only tasks ready to be claimed (no blockers, not in progress) |
| `TaskGet` | Fetch a single task by id |
| `TaskUpdate` | Mutate task fields (status, priority, description, evidence policy, …) |
| `TaskClaim` | Take a lease on a task |
| `TaskRelease` | Release a held lease |
| `TaskEvidenceAdd` | Attach evidence to a task |
| `TodoWrite` | Bulk replace a list's tasks atomically |

### Processes

| Tool | Purpose |
|---|---|
| `ProcessTaskStart` | Spawn a background process bound to a task |
| `ProcessTaskList` | List running / finished processes |
| `ProcessTaskRead` | Tail a process's captured output (also aliased as `TaskOutput`) |
| `ProcessTaskStop` | Stop a running process (also aliased as `TaskStop`) |
| `ProcessTaskCleanup` | Delete finished-process records |

### Goal

| Tool | Purpose |
|---|---|
| `get_goal` | Read the persisted goal for the current thread |
| `create_goal` | Create a durable goal — only when the user explicitly asked for one |
| `update_goal` | Mutate goal fields including `status` (`active` / `complete`) |

## Behaviour notes

- Processes capture up to **50 MB** of combined stdout/stderr before truncation.
- Default task lease is **15 minutes**; the max is **24 hours**.
- Snapshots of the state are throttled (every 25 mutations) to reduce session-file churn.
- Spawned child processes inherit only a curated `SAFE_ENV_KEYS` allow-list (`PATH`, `HOME`, `USER`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TZ`, `TERM`, `SHELL`, `PWD`, `TMPDIR`, `LOGNAME`).
- Goal objectives are capped at 12 000 characters; the default max continuations per goal is 200.

## Dependencies

- `@earendil-works/pi-coding-agent`
- `@earendil-works/pi-ai` (`StringEnum`)
- `typebox`
- Node stdlib: `node:child_process`, `node:crypto`, `node:fs`, `node:path`
