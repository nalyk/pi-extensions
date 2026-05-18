# recap

Generates a one-line **Return Capsule** that summarises the current session so you (or a fresh session) can resume quickly. Capsules are produced automatically after enough activity, or on demand with `/recap`.

## What's in a capsule

Each capsule carries:

- `title`, `oneLine` summary, and a `status` (`moving | blocked | waiting | done | risky`)
- `lastAction`, `nextAction`, and a copy-ready `resumePrompt`
- `filesTouched`, `toolsUsed`, `blockers`
- A 0–1 confidence score

The capsule is rendered as a custom message in the transcript and can be popped back into the editor.

## Commands

`/recap [subcommand]`

| Subcommand | Effect |
|---|---|
| *(none)* | Generate (or refresh) the capsule for the current session |
| `full` | Generate the capsule and open it in a full-screen overlay |
| `resume` | Place the last capsule's `resumePrompt` into the editor, ready to send |
| `auto on` (`on`) | Enable automatic capsule generation after `IDLE_MS` of idle time |
| `auto off` (`off`) | Disable automatic capsule generation |
| `status` (`auto`) | Show whether auto-recap is currently enabled |

## Flags

| Flag | Description |
|---|---|
| `--recap-auto` | Force auto-recap on for the run, regardless of saved state |

## Behaviour

- Auto-recap defaults to **on**. After ~45 s of idle following at least three user turns, the extension calls the model to produce a capsule.
- The most recent ~60 KB of conversation is sent to the model; older context is truncated for the summary.
- State is persisted across restarts via `pi.appendEntry("recap-state", …)`.

## Dependencies

- `@earendil-works/pi-ai` (`complete`)
- `@earendil-works/pi-coding-agent` (`DynamicBorder`)
- `@earendil-works/pi-tui` (`Container`, `Text`, `matchesKey`)
