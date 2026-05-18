# pi-extensions

A personal collection of four extensions for [pi-coding-agent](https://github.com/earendil-works/pi). Bundled as a single [pi package](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md) so one install pulls everything.

## v0.2 breaking changes

- **recap**: auto-summarize is now **OFF** by default. Hook into pi's `session_before_compact` instead of an idle timer. Enable with `/recap auto on`. Resume now injects a structured `SessionCheckpoint` wrapped in `<untrusted-content>` instead of writing prose to the editor.
- **dream**: default injection mode is now **`customMessage`** (cache-safe), not `systemPrompt`. Opting back into `systemPrompt` requires `injectModeCacheBustingAcknowledged: true` in settings. Memory files now use **YAML frontmatter** (`MemoryFact` schema); old prose memory files are silently ignored on retrieval.
- **pi-orchestrator**: tools are now **mode-gated** (idle/planning/goal_active). Goal creation requires a per-goal **budget** (`maxContinuations`, `maxWallClockMs`, `maxCostUsd`, `checkpointEvery`). Goal create and completion go through **draft → `/goal accept`** ratification. The `TodoWrite` tool has been **removed**; use `TaskCreate`/`TaskUpdate`/`TaskComplete` instead. `/goal resume` no longer silently resets the budget — extend explicitly via `/goal budget set` first.
- **shared `_lib/`** added: `wrapUntrusted` envelope, aggregated `Trace` channel, `createDraftRegistry`, cache-aware cost helpers.

| Extension | What it adds |
|---|---|
| [`oracle-status-bar/`](./oracle-status-bar/) | Animated dual-line status bar with context-pressure colour shifts, token-velocity sparkline, cost projection, and an interactive dashboard overlay. Slash: `/oracle`. |
| [`recap/`](./recap/) | Auto-generated one-line "Return Capsule" summaries of the current session, plus a full-overlay capsule view and a one-keystroke resume prompt. Slash: `/recap`. |
| [`dream/`](./dream/) | Background memory consolidation: scans recent sessions, distils them into Markdown notes under `~/.pi/agent/memory/`, and (optionally) injects relevant ones into future prompts. Slash: `/dream`. |
| [`pi-orchestrator/`](./pi-orchestrator/) | Durable autonomous goals plus a structured task/process board with ~20 tools the agent can call (`TaskCreate`, `ProcessTaskStart`, `update_goal`, …). Slash: `/goal`, `/tasks`. |

## Install

```bash
# Recommended: pull straight from GitHub
pi install git:github.com/your-github-username/pi-extensions

# Or pin to a tag/branch
pi install git:github.com/your-github-username/pi-extensions@v0.1.0

# Try once without installing
pi -e git:github.com/your-github-username/pi-extensions

# Or after cloning, install by local path
git clone https://github.com/your-github-username/pi-extensions.git
pi install ./pi-extensions
```

> Before pushing this repo, replace `your-github-username` with your actual GitHub handle in `package.json` (`homepage`, `repository.url`, `bugs.url`) and in the install commands above.

After install, restart `pi` (or run `/reload`) and the four extensions become available.

## Enable / disable individual extensions

Once installed, use `pi config` to toggle any of the four on or off without uninstalling the package. You can also filter the package at install time via `~/.pi/agent/settings.json`:

```json
{
  "packages": [
    {
      "source": "git:github.com/your-github-username/pi-extensions",
      "extensions": [
        "oracle-status-bar/index.ts",
        "!dream/index.ts"
      ]
    }
  ]
}
```

See the pi [packages doc](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md#package-filtering) for the full filter syntax.

## Layout

```
pi-extensions/
├── package.json          ← single pi manifest declaring all four extensions
├── README.md             ← this file
├── LICENSE               ← MIT
├── .gitignore
├── oracle-status-bar/
│   ├── index.ts
│   └── README.md
├── recap/
│   ├── index.ts
│   └── README.md
├── dream/
│   ├── index.ts
│   └── README.md
└── pi-orchestrator/
    ├── index.ts
    └── README.md
```

Each `index.ts` default-exports a `(pi: ExtensionAPI) => void | Promise<void>` factory, the standard pi extension entry shape. TypeScript is loaded at runtime via [jiti](https://github.com/unjs/jiti) — there is no build step.

## Compatibility

The extensions import the pi-bundled peers declared in `package.json`:

- `@earendil-works/pi-coding-agent`
- `@earendil-works/pi-ai`
- `@earendil-works/pi-tui`
- `typebox`

Pi provides these at runtime, so `pi install` does not download them. They are listed as `peerDependencies` with `"*"` because the active pi runtime decides which versions are in scope.

## Security

Pi extensions execute arbitrary code with your full user permissions. Read each `index.ts` before installing, the same as you would for any third-party pi package.

## License

[MIT](./LICENSE).
