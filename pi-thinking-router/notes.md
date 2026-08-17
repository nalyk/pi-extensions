# Probe transcript — 2026-08-17

## 1. Gateway wire behavior for qwen38-27b-shared

Host: `https://ollama.nalyk.dev/v1` (nginx + Ollama), OpenAI-compatible
`/chat/completions`, Bearer key from `~/.config/nalyk-ollama/api-key`.
All probes: `messages=[{user: <trivial question>}], max_tokens<=2048`.

| reasoning_effort | HTTP | result |
| ---------------- | ---- | ------ |
| *(omitted)*      | 200  | reasoning ON by server default (~230–470 reasoning tokens) |
| `none`           | 200  | 0 reasoning tokens |
| `low`            | 200  | ~130–470 reasoning tokens |
| `medium`         | 200  | ~250–350 reasoning tokens (n=5: 329,248,335,333,350) |
| `high`           | 200  | ~130–340 reasoning tokens (n=5: 171,193,145,134,339) — accepted, no error |
| `xhigh`          | **500** | Jinja: `Unexpected reasoning effort max. Supported types are xhigh (default), medium, and low.` — the **gateway maps xhigh→max** before the template; 5× reproducible, fails client-side in ~0.3s |
| `max`            | **500** | same error |

Quirks observed:
- The gateway error message names `max` even when the client sent `xhigh` →
  confirms server-side translation, not a client bug.
- The template asserts `xhigh (default)` is supported, but sending the raw
  string `xhigh` (which pi does when `thinkingLevelMap.xhigh = "xhigh"`)
  also 500s. **Do not map `xhigh` or `max` in `thinkingLevelMap` unless the
  server template changes.**
- `high` produces no more reasoning than `medium` in these small probes;
  treat `high` as "safe accepted ceiling", not "demonstrably deeper".

## 2. pi 0.84.2 wire translation (from installed dist)

`node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js`:

```js
params.reasoning_effort = model.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort;
```

→ `thinkingLevelMap[level] = null` ⇒ param **dropped** (server default =
reasoning ON for this model). A string ⇒ sent verbatim.

`@earendil-works/pi-ai/dist/models.js:550`: `thinkingLevelMap[level] === null`
⇒ level "unsupported"; `clampThinkingLevel` clamps to nearest supported.
So with map `{off:none, low, medium, high}` the effective set is
`{off, low, medium, high}` and any request for `xhigh`/`max` silently clamps
to `high` — a safe second safety net under the extension.

`packages/coding-agent/dist/core/agent-session.js:1277`:
`setThinkingLevel` clamps, appends a session entry on change, and persists the
new level as the global default.

## 3. Router model evaluation (15 easy + 11 nasty cases)

Cases: EN/RO/RU mix, typos (`tessts`, `renumme`), tricky direction
(`crash_report.log` look), adversarial surface
("small off-by-one fix" / "same bug came back the third time").
Rubric: one of `LOW|MEDIUM|HIGH`, `temperature:0`, `max_tokens:10`.
Latency warm (cold first-call: gemma3 11.2s, qwable-9b 9.4s — expect first
prompt of a session to absorb model load).

| model          | easy   | nasty  | avg warm latency |
| -------------- | ------ | ------ | ---------------- |
| qwen2.5:7b     | 15/15  | 5/11   | 0.25s            |
| llama3.2:3b    | 14/15  | 6/11   | 0.25s            |
| gemma3:1b-it-qat | 10/15 | —      | 0.27s            |

Noted residual errors (both models): off-by-one-phrased bug → MEDIUM (wanted
HIGH); repeated-failure root-cause → MEDIUM (wanted HIGH). Both are
acceptable: default tier stays ≥ the misclassified one's usefulness, and L3
auto-escalation covers the "task turns out hard" case by construction.
`nasty` set is a hand-built 11 prompts, not a statistical benchmark — treat
accuracy as indicative, not measured to a decimal.

Also relevant for the router call: the gateway's nginx 403s python `urllib`
default UA (curl and a custom `User-Agent` work) — the extension sends
`user-agent: pi-thinking-router`.

## 4. models.json change applied

`~/.pi/agent/models.json` (backup: `models.json.bak-20260817*`):

```diff
- "thinkingLevelMap": { "off":"none","low":"low","medium":"medium",
-   "minimal":null,"high":null,"xhigh":null,"max":null }
+ "thinkingLevelMap": { "off":"none","low":"low","medium":"medium",
+   "high":"high","minimal":null,"xhigh":null,"max":null }
```

Safe per probe §1 (both values 200 on the gateway) and matches pi's clamp
behavior §2.
