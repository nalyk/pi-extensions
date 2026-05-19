# pi-permission

Permission profiles for pi-coding-agent. Add a single `/mode` slash command
that switches between three runtime profiles:

| Profile | Allows | Denies |
|---|---|---|
| `read-only` | Read, Grep, Glob, LS, WebFetch, WebSearch, TaskList, TaskGet, TaskReadyList, ProcessTaskList/Read | Write, Edit, Bash, ProcessTaskStart, TaskCreate/Update, ratify_goal_completion |
| `workspace-write` (default) | all of read-only + Write, Edit, Bash, ProcessTaskStart | network-bound Bash (curl/wget/git push/ssh) — emitted as a `draft` decision |
| `danger` | everything | nothing — equivalent to `--dangerously-skip-permissions` in Claude Code |

## Behaviour

- Profile state persists across sessions via `pi.appendEntry`.
- The `tool_call` PreToolUse hook returns `{block: true, reason}` for denied calls.
- Network heuristic is best-effort: matches `curl`, `wget`, `npm publish`,
  `git push`, `ssh ` substrings in the `command` field. Override with
  `/mode danger` for one-off cases.

## Commands

| Command | Effect |
|---|---|
| `/mode` | Show the current profile |
| `/mode read-only` | Switch to read-only |
| `/mode workspace-write` | Switch to workspace-write (default) |
| `/mode danger` | Switch to danger (no checks) |

## Why a separate extension?

Permission gating is orthogonal to goals and tasks. Keeping it as its own
extension means it can be toggled off via `pi config` for users who want to
defer to pi base permission handling.
