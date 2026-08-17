# pi-thinking-router

Qwen-specific thinking-level router for [pi-coding-agent](https://pi.dev) ≥ 0.7x.
Classifies every **new user prompt** into a reasoning tier and drives
`pi.setThinkingLevel()` to match — so a 2-line edit doesn't burn `high`
reasoning tokens and a nasty race condition isn't stuck at `low`.

## Design (not keywords)

Pre-2026-08-17 first draft was a keyword dictionary. It was rejected because it
breaks on exactly the traffic a real user generates: Romanian / Russian /
English mix, typos, paraphrase, and prompts that *look* hard but are cheap
("show the crash log") or look cheap but are deep ("small off-by-one fix in
the cache invalidation").

What it does instead:

```
USER PROMPT
    │
    ▼
L0  EXPLICIT INTENT (deterministic, language-independent)
    "/think:low|medium|high|xhigh" anywhere in the prompt → wins everything
    │  (no match)
    ▼
L1  ROUTER LLM — small local model, one-shot, ~0.25–0.4s warm, temp=0, ≤12 tokens
    "classify → LOW|MEDIUM|HIGH", multilingual & typo-tolerant by construction
    │  (error / timeout / disabled → never blocks the session)
    ▼
L2  FALLBACK — medium (the safe default)
    │
    ▼
L3  RUNTIME ESCALATION (one-way ratchet, per turn)
    · escalate_reasoning tool — model raises the level when the task proves
      harder than the first prompt suggested
    · auto +1 tier after 2 consecutive failing tool executions (repeatable,
      one step per escalation)
    · never auto-downgrades mid-turn; every new user prompt re-classifies
```

### Tiers

`off < low < medium < high`

| tier    | when                                                                 |
| ------- | ---------------------------------------------------------------------- |
| `off`   | disabled (router never emits it; explicit `/think:off` honored as L0)  |
| `low`   | show/read file, exact formatting, rename, grep, run test/build/lint     |
| `medium`| normal coding, debugging, review, refactors, explanations (router fallback default) |
| `high`  | THE MODEL'S DEFAULT AND TOP TIER on qwen38-27b: deep reasoning, race/deadlock, security audit, architecture / blast-radius decisions. `max` and `xhigh` are aliases of `high` — there is no deeper tier |

### Tier semantics & wire caveat (verified against this gateway, 2026-08-17)

On `qwen38-27b-shared` the tier scale is: **`none` = reasoning disabled**, `low`/
`medium` = shallow/middle, and **`high` = the model's native default and its top
tier**; `max` and `xhigh` are aliases of `high`, not deeper levels. (You, the
operator, confirmed this scale.)

The only wire caveat, proven by probe (transcript in `notes.md`): the gateway's
Jinja template rejects the literal strings `max`/`xhigh` with **HTTP 500**
(`Unexpected reasoning effort max`) and only parses `high`. So the router
normalizes `max`/`xhigh` → `high` **losslessly**: all three spellings land on
the same, deepest, default tier. Nothing is lost — the wire string is just the
template's accepted spelling. Pi's own `thinkingLevelMap` clamp on the active
model remains the second safety net, so the extension stays safe even if the
model's map is narrower.

`off` is requestable by the model API but **the router never emits it** —
silently switching the main model to no-reasoning would be worse than a
slightly too-large tier.

## Install

This package ships inside `pi-extensions` — add no extra settings:

```json
// ~/.pi/agent/settings.json — already have it:
"packages": ["git:github.com/nalyk/pi-extensions"]
```

and the package manifest already lists `./pi-thinking-router/index.ts` under
`pi.extensions`. A pi session picks it up on next start (the git source
refreshes on startup).

> To iterate locally, either `git push` and restart pi, or temporarily point a
> project at the checkout: `.pi/settings.json` →
> `"packages": ["local:../pi-extensions"]` (pi resolves `local:` sources
> from the working copy).

## Configuration (env)

| var                          | default                              | meaning                       |
| ---------------------------- | ------------------------------------ | ----------------------------- |
| `PI_THINK_ROUTER`            | `on`                                 | `off` disables L1 routing     |
| `PI_THINK_ROUTER_MODEL`      | `qwen2.5:7b`                         | router model on the gateway   |
| `PI_THINK_ROUTER_BASE_URL`   | `https://ollama.nalyk.dev/v1`        | OpenAI-compatible base        |
| `PI_THINK_ROUTER_API_KEY`    | from key file below                  | Bearer token                  |
| `PI_THINK_ROUTER_API_KEY_FILE` | `~/.config/nalyk-ollama/api-key`   | fallback token source         |
| `PI_THINK_ROUTER_TIMEOUT_MS` | `5000`                               | router call timeout           |

Router model choice — measured 2026-08-17 on 15 easy + 11 adversarial
prompt cases (RO/RU/EN mix, typos):

| model            | easy | nasty | avg latency | notes                          |
| ---------------- | ---- | ----- | ----------- | ------------------------------ |
| `qwen2.5:7b`     | 15/15| 5/11  | 0.25s warm  | ← default                      |
| `llama3.2:3b`    | 14/15| 6/11  | 0.25s warm  | closest alt                    |
| `gemma3:1b-it-qat` | 10/15| —     | 0.27s warm  | too small for this rubric      |

Residual errors on hard cases are **mild over/under-classification**, not
catastrophic: a `high` mislabeled `medium` costs latency, a `medium` mislabeled
`low` costs a little depth — and L3 escalation still catches the failures.

## Manual control

- `/think` — show current level, turn floor, router model
- `/think high` — force a tier for the rest of this turn (no in-turn downgrade)
- in-prompt: `…do this /think:high`

## Audit

Every decision is appended as a `thinking-router` entry in the session
(`level=high (router LLM: high)` etc.) so you can see, after the fact, why a
turn ran at the tier it did.

## Tests

`npx vitest run pi-thinking-router` — units for L0/L1 parser/config/route
logic with `fetch` mocked (no network): 17 tests.
