# oracle-status-bar

A dual-line animated status bar that replaces pi's default footer with a panoramic command centre. Shows model + thinking level, live context-window usage bar, token I/O and cost burn, git branch, working directory, session name, and a clock — all colour-shifted as context pressure rises.

## Highlights

- **Animated separators** with a cool palette that warms to amber → rose as the context window fills.
- **Predictive context exhaustion** — estimates the number of turns left before compaction.
- **Token-velocity sparkline** rendered with Unicode block characters.
- **Session cost projector** — extrapolates a monthly burn rate from the current session.
- **Interactive dashboard overlay** via `/oracle dashboard`.

## Commands

`/oracle [subcommand]`

| Subcommand | Alias | Effect |
|---|---|---|
| *(none)* | — | Toggle the bar on / off |
| `minimal` | `min` | Switch to compact single-line mode |
| `full` | `max` | Switch to full dual-line mode (default) |
| `stats` | `status` | Show a detailed session-stats overlay |
| `dashboard` | `dash` | Open the expanded interactive dashboard |

## Theme integration

All colours go through `theme.fg()` / `theme.bg()`, so the bar follows the active pi theme. The warm palette only activates above a context-pressure threshold.

## Pricing overrides

Custom or updated per-million prices live in `~/.pi/agent/settings.json`:

```json
{
  "oracleStatusBar": {
    "modelRates": {
      "anthropic/claude-opus-4-7": { "input": 15, "output": 75, "cacheRead": 1.5, "cacheWrite": 18.75 }
    }
  }
}
```

Use the provider/model id from `/model`. Overrides win over the built-in table.

## Dependencies

- `@earendil-works/pi-ai` (types only)
- `@earendil-works/pi-coding-agent`
- `@earendil-works/pi-tui` (`truncateToWidth`, `visibleWidth`, components)
