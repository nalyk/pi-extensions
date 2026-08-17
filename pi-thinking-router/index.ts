// pi-thinking-router
//
// Qwen-specific thinking-level router for pi-coding-agent 0.8x.
// LLM-classified (multilingual, typo-tolerant), not keyword-matched.
//
// Layers (2026-08-17, probe/eval notes in notes.md):
//   L0  Explicit intent — "/think:<tier>" or "ultrathink" in the prompt is a
//       deterministic, language-safe contract. Wins over everything.
//   L1  Router LLM — a small local model (default qwen2.5:7b on the shared
//       Ollama gateway, thinking-free usage, ~0.25s warm) classifies the
//       raw user prompt into low/medium/high. Any error/timeout (it can't
//       fail the session) falls through to L2.
//   L2  Structural fallback — MEDIUM, the safe default.
//   L3  Runtime escalation (one-way ratchet):
//         - `escalate_reasoning` tool: the model raises the level for the
//           next inference step when the task proves harder than expected;
//         - auto-escalation after repeated failing tool executions.
//       Nothing auto-downgrades mid-turn; every new user prompt re-
//       classifies from scratch.
//   Tier semantics for THIS model (qwen38-27b-shared): none = reasoning
//   DISABLED; low/medium = shallow/middle; HIGH IS THE MODEL'S DEFAULT and
//   the top tier — `max` and `xhigh` are just aliases of `high` (there is
//   no deeper tier). Wire caveat: the gateway's Jinja template rejects the
//   literal strings `max`/`xhigh` with HTTP 500 and only parses `high`,
//   so the router normalizes max/xhigh → high. That normalization is
//   LOSSLESS: all three spellings land on the same (deepest, native
//   default) tier.
//
// Tiers (ascending): off < low < medium < high
// Config (env): PI_THINK_ROUTER=<off|on> (default on),
//               PI_THINK_ROUTER_MODEL (default qwen2.5:7b),
//               PI_THINK_ROUTER_BASE_URL (default https://ollama.nalyk.dev/v1),
//               PI_THINK_ROUTER_API_KEY / _API_KEY_FILE
//               (default ~/.config/nalyk-ollama/api-key),
//               PI_THINK_ROUTER_TIMEOUT_MS (default 5000).

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

// ---------------------------------------------------------------------------
// Tiers
// ---------------------------------------------------------------------------

const TIERS = ["off", "low", "medium", "high"] as const;
type Tier = (typeof TIERS)[number];
const DEFAULT_TIER: Tier = "medium";

const tierIndex = (t: Tier): number => TIERS.indexOf(t);
const ge = (a: Tier, b: Tier): boolean => tierIndex(a) >= tierIndex(b);
const tierAbove = (t: Tier): Tier => TIERS[Math.min(tierIndex(t) + 1, TIERS.length - 1)];

// ---------------------------------------------------------------------------
// L0 — explicit user intent (deterministic, language-independent contract)
// ---------------------------------------------------------------------------

/**
 * "/think:low|medium|high|max|xhigh" anywhere in the prompt. For this model
 * high/max/xhigh are aliases of the same tier (default & top); the router
 * normalizes to the wire-accepted spelling `high`.
 */
export function explicitIntent(prompt: string): Tier | null {
  const m = prompt.match(/\/think\s*[:=]\s*([a-z]+)/i);
  if (!m) return null;
  const t = m[1].toLowerCase();
  if (t === "xhigh" || t === "max") return "high";
  return (TIERS as readonly string[]).includes(t) ? (t as Tier) : null;
  // NOTE: /think:off is currently rejected on purpose (see "off in production"
  // note in README) — routing off only via the router LLM is too risky.
}

// ---------------------------------------------------------------------------
// L1 — router LLM call
// ---------------------------------------------------------------------------

const ROUTER_SYSTEM = `You are a task-complexity router for a coding agent. Read the user's request and reply with EXACTLY one word from: LOW / MEDIUM / HIGH.
LOW = trivial: show/read a file, exact formatting, rename, grepping, run a test/build/lint.
MEDIUM = normal engineering: write code, fix a bug, refactor, explain, questions needing some reasoning.
HIGH = needs deep reasoning: race conditions/deadlocks/retry storms, security audit/vulnerability, architecture or high-blast-radius decisions, repeated failures on the same problem, adversarial verification.
Ignore surface difficulty; base the tier on the actual reasoning the task needs. The user may write in any language and with typos. Reply only with the word.`;

export interface RouterConfig {
  model: string;
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  enabled: boolean;
}

export function loadRouterConfig(env: NodeJS.ProcessEnv = process.env): RouterConfig {
  const keyFile =
    env.PI_THINK_ROUTER_API_KEY_FILE ?? `${homedir()}/.config/nalyk-ollama/api-key`;
  let apiKey = env.PI_THINK_ROUTER_API_KEY ?? "";
  if (!apiKey) {
    try {
      apiKey = readFileSync(keyFile, "utf8").trim();
    } catch {
      apiKey = "";
    }
  }
  return {
    enabled: (env.PI_THINK_ROUTER ?? "on").toLowerCase() !== "off",
    model: env.PI_THINK_ROUTER_MODEL ?? "qwen2.5:7b",
    baseUrl: (env.PI_THINK_ROUTER_BASE_URL ?? "https://ollama.nalyk.dev/v1").replace(/\/+$/, ""),
    apiKey,
    timeoutMs: Number(env.PI_THINK_ROUTER_TIMEOUT_MS ?? 5000),
  };
}

/** Pure parsing of router output → tier | null (unit-testable, no I/O). */
export function parseRouterReply(raw: string): Tier | null {
  const up = raw.trim().toUpperCase();
  const m = up.match(/\b(LOW|MEDIUM|HIGH|OFF)\b/);
  if (!m) return null;
  const w = m[1];
  // Router never controls off.
  if (w === "OFF") return "low";
  return (w === "LOW" ? "low" : w === "MEDIUM" ? "medium" : "high") as Tier;
}

/** One-shot classification via the shared OpenAI-compatible gateway. */
export async function classifyWithRouter(cfg: RouterConfig, prompt: string): Promise<Tier | null> {
  if (!cfg.enabled || !cfg.apiKey) return null;
  const body = JSON.stringify({
    model: cfg.model,
    max_tokens: 12,
    temperature: 0,
    messages: [
      { role: "system", content: ROUTER_SYSTEM },
      { role: "user", content: prompt.slice(0, 4000) },
    ],
  });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), cfg.timeoutMs);
  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${cfg.apiKey}`,
        "user-agent": "pi-thinking-router",
      },
      body,
      signal: ctl.signal,
    });
    if (!res.ok) return null;
    const d = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return parseRouterReply(d.choices?.[0]?.message?.content ?? "");
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Full pre-turn decision: L0 → L1 → L2. */
export async function routePrompt(
  cfg: RouterConfig,
  prompt: string,
): Promise<{ tier: Tier; via: "explicit" | "router" | "fallback" }> {
  const e = explicitIntent(prompt);
  if (e) return { tier: e, via: "explicit" };
  const r = await classifyWithRouter(cfg, prompt);
  if (r) return { tier: r, via: "router" };
  return { tier: DEFAULT_TIER, via: "fallback" };
}

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

interface TurnState {
  floor: Tier;
  current: Tier | null;
  consecutiveFailures: number;
  autoEscalated: Tier | null;
  /** true once in-turn escalation (model tool or auto) happened — a late router reply must not beat it */
  inTurnEscalated: boolean;
}

const FAIL_THRESHOLD = 2;

function textResult(text: string, details: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text }], details };
}

export default function (pi: ExtensionAPI) {
  const cfg = loadRouterConfig();
  const state: TurnState = { floor: DEFAULT_TIER, current: null, consecutiveFailures: 0, autoEscalated: null, inTurnEscalated: false };

  const trace = (what: string) => {
    try {
      pi.appendEntry("thinking-router", { t: Date.now(), what, floor: state.floor, current: state.current });
    } catch {
      /* best-effort audit */
    }
  };

  function apply(tier: Tier, why: string): void {
    pi.setThinkingLevel(tier); // pi clamps to the active model's thinkingLevelMap
    const effective = pi.getThinkingLevel() as Tier;
    if (effective !== state.current) {
      state.current = effective;
      trace(`level=${effective} (${why})`);
      if (tier !== effective) trace(`  note: requested "${tier}" clamped to "${effective}" by active model`);
    }
  }

  // --- Pre-turn routing (L0 → L1 → L2) ----------------------------------------

  pi.on("before_agent_start", (evt) => {
    state.floor = DEFAULT_TIER;
    state.current = null;
    state.consecutiveFailures = 0;
    state.autoEscalated = null;
    state.inTurnEscalated = false;
    const explicit = explicitIntent(evt.prompt);
    if (explicit) {
      apply(explicit, "explicit /think in prompt");
      return;
    }
    // L1 is async; the agent loop starts immediately. Apply the safe default
    // NOW; when the router answers (~0.3s warm) we adjust for the remaining
    // steps of this turn. Rule: upgrades always win (late HIGH still helps);
    // downgrades win only while the turn is still at the medium default and
    // nothing has escalated.
    if (cfg.enabled && cfg.apiKey) {
      apply("medium", "pre-router default");
      void classifyWithRouter(cfg, evt.prompt).then((r) => {
        if (!r) return;
        const cur = state.current ?? state.floor;
        if (r === cur) return;
        const accept = ge(r, cur) || (!state.inTurnEscalated && cur === "medium");
        if (accept) apply(r, `router LLM: ${r}`);
      });
    } else {
      apply(DEFAULT_TIER, "router disabled — default");
    }
  });

  // --- L3a failure auto-escalation (one-way) ---------------------------------

  pi.on("tool_execution_end", (evt) => {
    if (!evt.isError) {
      state.consecutiveFailures = 0;
      return;
    }
    state.consecutiveFailures += 1;
    if (state.consecutiveFailures < FAIL_THRESHOLD) return;
    state.consecutiveFailures = 0;
    const from = state.current ?? state.floor;
    const to = tierAbove(from);
    if (to === from) return;
    if (state.autoEscalated === null || ge(to, state.autoEscalated)) {
      state.autoEscalated = to;
      state.inTurnEscalated = true;
      apply(to, `auto: ${FAIL_THRESHOLD}+ consecutive failing tools`);
    }
  });

  // --- L3b model-facing escalation (upgrade only) ----------------------------

  pi.registerTool({
    name: "escalate_reasoning",
    label: "Escalate reasoning",
    promptSnippet: "Raise the thinking level for the next model step (upgrade only).",
    promptGuidelines: [
      "Call escalate_reasoning only when the task proves harder than the current thinking depth: a hidden race condition, a security-critical invariant, an architecture decision with large blast radius, or the same problem has already failed twice.",
      "It cannot downgrade. Routine continuation needs no call.",
    ],
    description:
      "Raise the active model thinking level for subsequent inference steps. Upgrade only " +
      '(none < low < medium < high; high IS the model default/top tier; \'max\'/\'xhigh\' are its aliases and map losslessly to \"high\"). Resets on the next user prompt. ' +
      "Give a short reason (it is written to the session audit log).",
    parameters: Type.Object({
      level: Type.Union([
        Type.Literal("low"),
        Type.Literal("medium"),
        Type.Literal("high"),
        Type.Literal("xhigh"),
        Type.Literal("max"),
      ]),
      reason: Type.String({ minLength: 8 }),
    }),
    async execute(_id, params) {
      const requested: Tier = params.level === "xhigh" || params.level === "max" ? "high" : (params.level as Tier);
      const cur = state.current ?? state.floor;
      if (ge(cur, requested)) {
        return textResult(`Already at "${cur}" (>= requested "${requested}"). No change.`, {
          changed: false,
          current: cur,
          requested,
        });
      }
      apply(requested, `model: ${params.reason}`);
      state.inTurnEscalated = true;
      if (state.autoEscalated === null || ge(requested, state.autoEscalated)) state.autoEscalated = requested;
      return textResult(`Thinking level → "${state.current}" (was "${cur}"). Subsequent steps run deeper.`, {
        changed: true,
        chosen: state.current,
        requested,
      });
    },
  });

  // --- Human override: /think -------------------------------------------------

  pi.registerCommand("think", {
    description: "thinking-router: /think shows state; /think low|medium|high forces (no in-turn downgrade)",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const out: string[] = [];
      const arg = args.trim();
      if (!arg) {
        out.push(`thinking-router: current=${pi.getThinkingLevel()}  turn-floor=${state.floor}  router=${cfg.enabled ? cfg.model : "off"}`);
        out.push("tiers: none(off)<low<medium<high — high=max=xhigh (model default & top)");;
        return;
      }
      const wanted: Tier | null =
        arg === "xhigh" || arg === "max"
          ? "high"
          : (TIERS as readonly string[]).includes(arg)
            ? (arg as Tier)
            : null;
      if (!wanted) {
        out.push(`unknown level "${arg}". Allowed: off none low medium high max xhigh (high=max=xhigh).`);
      } else if (state.current && ge(state.current, wanted)) {
        out.push(`no downgrade within a turn (current=${state.current}); applies from the next prompt.`);
      } else {
        apply(wanted, "manual /think");
        if (ge(wanted, state.floor)) state.floor = wanted;
        out.push(`thinking level → "${state.current}"`);
      }
      if (ctx.hasUI) ctx.ui.notify(out.join("\n"), "info");
      else try {
        process.stdout.write(out.join("\n") + "\n");
      } catch {
        /* non-TUI */
      }
    },
  });
}
