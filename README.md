# pi-extensions

A personal collection of four extensions for [pi-coding-agent](https://github.com/earendil-works/pi). Bundled as a single [pi package](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md) so one install pulls everything.

| Extension | What it adds |
|---|---|
| [`oracle-status-bar/`](./oracle-status-bar/) | Animated dual-line status bar with context-pressure colour shifts, token-velocity sparkline, cost projection, and an interactive dashboard overlay. Slash: `/oracle`. |
| [`recap/`](./recap/) | Auto-generated one-line "Return Capsule" summaries of the current session, plus a full-overlay capsule view and a one-keystroke resume prompt. Slash: `/recap`. |
| [`dream/`](./dream/) | Background memory consolidation: scans recent sessions, distils them into Markdown notes under `~/.pi/agent/memory/`, and (optionally) injects relevant ones into future prompts. Slash: `/dream`. |
| [`pi-orchestrator/`](./pi-orchestrator/) | Durable autonomous goals plus a structured task/process board with ~20 tools the agent can call (`TaskCreate`, `ProcessTaskStart`, `update_goal`, …). Slash: `/goal`, `/tasks`. |

## Install

```bash
# Recommended: pull straight from GitHub
pi install git:github.com/nalyk/pi-extensions

# Or pin to a tag/branch
pi install git:github.com/nalyk/pi-extensions@v0.2.0

# Try once without installing
pi -e git:github.com/nalyk/pi-extensions

# Or after cloning, install by local path
git clone https://github.com/nalyk/pi-extensions.git
pi install ./pi-extensions
```

After install, restart `pi` (or run `/reload`) and the four extensions become available.

## Update an already-installed package

Re-running the install command pulls the latest commit from the source you originally used:

```bash
# If you installed straight from GitHub, re-run the same command — pi refetches
pi install git:github.com/nalyk/pi-extensions

# Pinned to a tag? Bump to the new tag explicitly
pi install git:github.com/nalyk/pi-extensions@v0.3.0

# Installed from a local clone? Pull, then re-install
cd /path/to/pi-extensions && git pull
pi install /path/to/pi-extensions
```

After updating, restart `pi` (or run `/reload`) so the new code is picked up. `pi config` reflects any newly added extensions; toggle them on as needed.

## Enable / disable individual extensions

Once installed, use `pi config` to toggle any of the four on or off without uninstalling the package. You can also filter the package at install time via `~/.pi/agent/settings.json`:

```json
{
  "packages": [
    {
      "source": "git:github.com/nalyk/pi-extensions",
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
