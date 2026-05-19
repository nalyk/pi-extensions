/**
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 *  ⚡ ULTIMATE STATUS LINE — "The Oracle Bar"  v2.0
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 *
 * A jaw-dropping, feature-rich, animated status bar that replaces pi's default
 * footer with a panoramic command center showing everything at a glance.
 *
 * FEATURES:
 *  • Animated gradient separator lines (top + bottom) — adaptive color temperature
 *  • Real-time braille spinner with agent activity
 *  • Model + provider display with thinking level indicator
 *  • Live context window usage with visual progress bar
 *  • Token I/O stats with cost tracking
 *  • Git branch + dirty indicator
 *  • Session name
 *  • Working directory (smart ~ abbreviation)
 *  • Time display (HH:MM:SS) that ticks live
 *  • Extension status indicators
 *  • Thinking level color-coded border
 *  • Message turn counter
 *  • Responsive layout that adapts to terminal width
 *
 * 🆕 REVOLUTIONARY v2.0 ADDITIONS:
 *  • 🔮 Predictive Context Exhaustion — estimates turns remaining before compaction
 *  • 📊 Live Token Velocity Sparkline — real-time output rate graph (▁▂▃▄▅▆▇█)
 *  • 🧠 Agent Activity Classifier — detects what agent is doing (reading/writing/thinking)
 *  • 💰 Session Cost Projector — extrapolates monthly cost from current burn rate
 *  • 🎛️ Interactive Dashboard Overlay — full expanded view with /oracle dashboard
 *  • ⚡ Adaptive Color Temperature — gradient shifts hue based on context pressure
 *
 * COMMANDS:
 *  /oracle           → Toggle the ultimate status line on/off
 *  /oracle minimal   → Compact single-line mode
 *  /oracle full      → Full dual-line mode (default)
 *  /oracle stats     → Show detailed session stats overlay
 *  /oracle dashboard → Open interactive expanded dashboard overlay
 *
 * THEME COMPATIBLE: respects all pi theme colors via theme.fg() / theme.bg()
 *
 * Usage:
 *   pi -e ./examples/extensions/ultimate-status-line.ts
 *   or place in ~/.pi/agent/extensions/ for auto-load
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 */

import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
  Theme,
} from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { getSharedTrace, readOrchestratorMode, type TraceRollup } from "../_lib";
import { writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve as pathResolve } from "node:path";
import type { Trace } from "../_lib/trace";
import { startAnimationLoop } from "./animation";
import { projectMonthly } from "./projection";
import { createOracleState, disposeOracleState, type OracleState } from "./state";

// ═════════════════════════════════════════════════════════════════════════════
// TRACE EXPORT
// ═════════════════════════════════════════════════════════════════════════════

export interface WriteTraceResult {
  path: string;
  events: number;
}

export async function writeTraceExport(trace: Trace, target: string): Promise<WriteTraceResult> {
  const abs = pathResolve(target);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, trace.toJsonl(), "utf8");
  return { path: abs, events: trace.snapshot().length };
}

// ═════════════════════════════════════════════════════════════════════════════
// DASHBOARD LINE
// ═════════════════════════════════════════════════════════════════════════════

export interface DashboardLineInput {
  mode: "idle" | "goal_active" | string;
  trace: TraceRollup;
  width: number;
}

export function renderDashboardLine(input: DashboardLineInput): string {
  const pct = (input.trace.cacheHitRate * 100).toFixed(0);
  const cost = input.trace.totalCostUsd.toFixed(4);
  const line = `mode: ${input.mode} | cache-hit: ${pct}% | cost: $${cost} | denied: ${input.trace.modeDeniedCount}`;
  return line.length > input.width ? line.slice(0, input.width) : line;
}

// ═════════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═════════════════════════════════════════════════════════════════════════════

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_FRAMES_SLOW = ["◐", "◓", "◑", "◒"];
const BRAILLE_DOTS = ["⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷"];

// Sparkline block characters (8 levels)
const SPARKLINE_CHARS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

// Elegant muted gradient for separator lines — soft teal → slate blue → dusty violet
// Desaturated and easy on the eyes while still feeling alive
const PALETTE_RGB: [number, number, number][] = [
  [ 82, 138, 174],   // soft steel blue
  [ 94, 148, 168],   // muted teal
  [106, 146, 182],   // dusty blue
  [118, 140, 190],   // soft periwinkle
  [136, 134, 194],   // muted lavender
  [154, 140, 190],   // dusty lilac
  [140, 130, 180],   // soft violet
  [120, 134, 186],   // slate periwinkle
  [100, 142, 178],   // cool blue
  [ 86, 144, 170],   // ocean teal
  [ 78, 136, 166],   // deep teal
  [ 82, 138, 174],   // soft steel blue (loop)
];

// Warm palette for high context usage (amber → rose)
const WARM_PALETTE_RGB: [number, number, number][] = [
  [174, 138, 82],   // warm sand
  [174, 120, 82],   // amber
  [174, 100, 82],   // warm orange
  [174,  90, 90],   // soft coral
  [170,  82, 100],  // dusty rose
  [160,  82, 120],  // mauve
  [150,  82, 130],  // soft magenta
  [140,  82, 130],  // muted fuchsia
  [150,  82, 120],  // mauve
  [160,  82, 100],  // dusty rose
  [170,  82,  90],  // soft coral
  [174,  90,  82],  // warm sand (loop)
];

// Context bar fill characters (gradient from empty to full)
const BAR_EMPTY = "░";
const BAR_FILL = "█";
const BAR_PARTIAL = ["▏", "▎", "▍", "▌", "▋", "▊", "▉"];

// Agent activity type icons and labels
const ACTIVITY_TYPES = {
  reading:    { icon: "📖", label: "Reading" },
  writing:    { icon: "✏️",  label: "Writing" },
  searching:  { icon: "🔍", label: "Searching" },
  executing:  { icon: "⚙️",  label: "Executing" },
  thinking:   { icon: "🧠", label: "Thinking" },
  editing:    { icon: "📝", label: "Editing" },
  idle:       { icon: "💤", label: "Idle" },
} as const;

type ActivityType = keyof typeof ACTIVITY_TYPES;

// ═════════════════════════════════════════════════════════════════════════════
// UTILITY FUNCTIONS
// ═════════════════════════════════════════════════════════════════════════════

function rollupHash(r: TraceRollup): string {
  return `${r.turnCount}:${r.totalInput}:${r.totalCacheRead}:${r.totalCostUsd}`;
}

let lastDashboardHash: string | null = null;

function rgb(r: number, g: number, b: number): string {
  return `\x1b[38;2;${r};${g};${b}m`;
}

function rgbBg(r: number, g: number, b: number): string {
  return `\x1b[48;2;${r};${g};${b}m`;
}

const RESET = "\x1b[0m";

/**
 * Interpolate between two palettes based on a factor (0 = cool, 1 = warm).
 */
function lerpPalette(
  cool: [number, number, number][],
  warm: [number, number, number][],
  factor: number,
): [number, number, number][] {
  const f = Math.max(0, Math.min(1, factor));
  return cool.map((c, i) => {
    const w = warm[i]!;
    return [
      Math.round(c[0]! + (w[0]! - c[0]!) * f),
      Math.round(c[1]! + (w[1]! - c[1]!) * f),
      Math.round(c[2]! + (w[2]! - c[2]!) * f),
    ] as [number, number, number];
  });
}

/**
 * Generate a gradient separator line of exact visual width.
 * Palette shifts from cool to warm as context fills up.
 */
function gradientLine(width: number, frame: number, ctxPercent: number): string {
  if (width <= 0) return "";
  // Blend factor: 0% ctx = 0, 60% ctx = 0.3, 80% ctx = 0.6, 95%+ ctx = 1.0
  const warmFactor = ctxPercent > 95 ? 1.0 : ctxPercent > 80 ? 0.6 : ctxPercent > 60 ? 0.3 : 0;
  const palette = warmFactor > 0 ? lerpPalette(PALETTE_RGB, WARM_PALETTE_RGB, warmFactor) : PALETTE_RGB;
  const paletteLen = palette.length;
  const chars: string[] = [];
  for (let i = 0; i < width; i++) {
    const colorIdx = ((i + frame) * paletteLen / width) % paletteLen;
    const idx = Math.floor(colorIdx);
    const nextIdx = (idx + 1) % paletteLen;
    const t = colorIdx - idx;
    const c = palette[idx]!;
    const n = palette[nextIdx]!;
    const r = Math.round(c[0]! + (n[0]! - c[0]!) * t);
    const g = Math.round(c[1]! + (n[1]! - c[1]!) * t);
    const b = Math.round(c[2]! + (n[2]! - c[2]!) * t);
    chars.push(`${rgb(r, g, b)}─`);
  }
  return chars.join("") + RESET;
}

/**
 * Format a number with k suffix.
 */
function fmtNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return `${n}`;
}

/**
 * Shorten path: replace HOME with ~.
 */
function shortPath(p: string): string {
  const home = process.env.HOME;
  if (home && p.startsWith(home)) return `~${p.slice(home.length)}`;
  return p;
}

/**
 * Get current time string HH:MM:SS.
 */
function timeStr(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

/**
 * Build a visual progress bar.
 */
function progressBar(
  percent: number,
  width: number,
  theme: Theme,
  colorFn?: (text: string) => string,
): string {
  if (width <= 0) return "";
  const filled = Math.round((percent / 100) * width);
  const empty = width - filled;
  const fillChar = colorFn ? colorFn(BAR_FILL) : theme.fg("success", BAR_FILL);
  const emptyChar = theme.fg("dim", BAR_EMPTY);
  return fillChar.repeat(Math.max(0, filled)) + emptyChar.repeat(Math.max(0, empty));
}

// Context-pressure colour. Above 80% = error, above 60% = warning, otherwise
// `lowColor` (success for fills/bars, muted for the percent label).
function ctxColor(
  percent: number,
  lowColor: "success" | "muted" = "success",
): "error" | "warning" | "success" | "muted" {
  return percent > 80 ? "error" : percent > 60 ? "warning" : lowColor;
}

/**
 * Get thinking level color.
 */
function thinkingColor(level: string, theme: Theme): string {
  switch (level) {
    case "off": return theme.fg("thinkingOff", "●");
    case "minimal": return theme.fg("thinkingMinimal", "●");
    case "low": return theme.fg("thinkingLow", "●");
    case "medium": return theme.fg("thinkingMedium", "●");
    case "high": return theme.fg("thinkingHigh", "●");
    case "xhigh": return theme.fg("thinkingXhigh", "●");
    default: return theme.fg("muted", "●");
  }
}

/**
 * Get thinking level short label.
 */
function thinkingLabel(level: string): string {
  switch (level) {
    case "off": return "OFF";
    case "minimal": return "MIN";
    case "low": return "LOW";
    case "medium": return "MED";
    case "high": return "HI";
    case "xhigh": return "XHI";
    default: return "?";
  }
}

/**
 * Render a sparkline from an array of non-negative numbers.
 */
function sparkline(values: number[], width: number): string {
  if (values.length === 0 || width <= 0) return "";
  const max = Math.max(...values, 1);
  // Sample or pad to fit width
  const sampled: number[] = [];
  if (values.length <= width) {
    // Pad with zeros on the left
    const pad = width - values.length;
    for (let i = 0; i < pad; i++) sampled.push(0);
    sampled.push(...values);
  } else {
    // Sample evenly
    for (let i = 0; i < width; i++) {
      const idx = Math.floor((i * values.length) / width);
      sampled.push(values[Math.min(idx, values.length - 1)]!);
    }
  }
  return sampled.map(v => {
    const level = Math.min(7, Math.round((v / max) * 7));
    return SPARKLINE_CHARS[level]!;
  }).join("");
}

// ═════════════════════════════════════════════════════════════════════════════
// EMPTY FOOTER (to suppress default)
// ═════════════════════════════════════════════════════════════════════════════

class EmptyFooter implements Component {
  render(): string[] { return []; }
  invalidate(): void {}
}

// ═════════════════════════════════════════════════════════════════════════════
// REVOLUTIONARY: TOKEN VELOCITY TRACKER
// ═════════════════════════════════════════════════════════════════════════════

class TokenVelocityTracker {
  private samples: { ts: number; output: number }[] = [];
  private lastOutput = 0;

  /** Record a new output token count snapshot. */
  snap(currentOutput: number) {
    const now = Date.now();
    const delta = currentOutput - this.lastOutput;
    if (delta > 0) {
      this.samples.push({ ts: now, output: delta });
      // Keep last 30 seconds of samples
      const cutoff = now - 30000;
      this.samples = this.samples.filter(s => s.ts >= cutoff);
    }
    this.lastOutput = currentOutput;
  }

  /** Get current tokens/sec rate. */
  rate(): number {
    if (this.samples.length < 2) return 0;
    const now = Date.now();
    const recent = this.samples.filter(s => s.ts >= now - 5000);
    if (recent.length < 1) return 0;
    const total = recent.reduce((s, r) => s + r.output, 0);
    const timeSpan = (recent[recent.length - 1]!.ts - recent[0]!.ts) / 1000;
    return timeSpan > 0 ? total / timeSpan : 0;
  }

  /** Get sparkline data for the last N seconds. */
  getSparklineData(seconds: number, buckets: number): number[] {
    const now = Date.now();
    const cutoff = now - seconds * 1000;
    const relevant = this.samples.filter(s => s.ts >= cutoff);
    if (relevant.length === 0) return new Array(buckets).fill(0);

    const bucketSize = (seconds * 1000) / buckets;
    const result: number[] = [];
    for (let i = 0; i < buckets; i++) {
      const bucketStart = cutoff + i * bucketSize;
      const bucketEnd = bucketStart + bucketSize;
      const sum = relevant
        .filter(s => s.ts >= bucketStart && s.ts < bucketEnd)
        .reduce((s, r) => s + r.output, 0);
      result.push(sum);
    }
    return result;
  }

  reset() {
    this.samples = [];
    this.lastOutput = 0;
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// REVOLUTIONARY: CONTEXT EXHAUSTION PREDICTOR
// ═════════════════════════════════════════════════════════════════════════════

class ContextPredictor {
  private turnCosts: number[] = [];

  /** Record token cost of a completed turn. */
  recordTurn(tokens: number) {
    this.turnCosts.push(tokens);
    // Keep last 20 turns for rolling average
    if (this.turnCosts.length > 20) this.turnCosts.shift();
  }

  /** Estimate remaining turns before context exhaustion. */
  estimateRemaining(ctxPercent: number, ctxWindow: number): number {
    if (this.turnCosts.length < 2 || ctxPercent >= 98) return 0;
    const avgTurnCost = this.turnCosts.reduce((a, b) => a + b, 0) / this.turnCosts.length;
    if (avgTurnCost <= 0) return 999;
    const usedTokens = (ctxPercent / 100) * ctxWindow;
    const remaining = ctxWindow - usedTokens;
    return Math.max(0, Math.floor(remaining / avgTurnCost));
  }

  /** Get average turn cost. */
  avgTurnCost(): number {
    if (this.turnCosts.length === 0) return 0;
    return this.turnCosts.reduce((a, b) => a + b, 0) / this.turnCosts.length;
  }

  reset() {
    this.turnCosts = [];
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// REVOLUTIONARY: AGENT ACTIVITY CLASSIFIER
// ═════════════════════════════════════════════════════════════════════════════

class ActivityClassifier {
  private currentActivity: ActivityType = "idle";
  private toolHistory: string[] = [];
  private lastClassifyTs = 0;

  /** Record a tool call for classification. */
  recordToolCall(toolName: string) {
    this.toolHistory.push(toolName);
    // Keep last 10 tool calls
    if (this.toolHistory.length > 10) this.toolHistory.shift();
    this.classify();
  }

  /** Classify current activity based on recent tool calls. */
  private classify() {
    // Throttle classification to avoid thrashing
    const now = Date.now();
    if (now - this.lastClassifyTs < 500) return;
    this.lastClassifyTs = now;

    const recent = this.toolHistory.slice(-5);
    if (recent.length === 0) {
      this.currentActivity = "idle";
      return;
    }

    // Count tool categories
    let reads = 0, writes = 0, searches = 0, execs = 0, edits = 0;
    for (const t of recent) {
      if (t === "read") reads++;
      else if (t === "write") writes++;
      else if (t === "edit" || t === "multi_edit") edits++;
      else if (t === "bash" || t === "exec") execs++;
      else if (t === "grep" || t === "glob" || t === "web_search" || t === "web_fetch") searches++;
    }

    // Determine dominant activity
    const max = Math.max(reads, writes, searches, execs, edits);
    if (max === 0) {
      // No tools yet — agent is thinking/reasoning
      this.currentActivity = "thinking";
    } else if (max === reads) {
      this.currentActivity = "reading";
    } else if (max === writes) {
      this.currentActivity = "writing";
    } else if (max === edits) {
      this.currentActivity = "editing";
    } else if (max === searches) {
      this.currentActivity = "searching";
    } else {
      this.currentActivity = "executing";
    }
  }

  getActivity(): ActivityType {
    return this.currentActivity;
  }

  getActivityInfo(): { icon: string; label: string } {
    const info = ACTIVITY_TYPES[this.currentActivity];
    return { icon: info.icon, label: info.label };
  }

  reset() {
    this.currentActivity = "idle";
    this.toolHistory = [];
    this.lastClassifyTs = 0;
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// REVOLUTIONARY: COST PROJECTOR
// ═════════════════════════════════════════════════════════════════════════════

class CostProjector {
  sessionStartTs = Date.now();

  /** Get session duration in human-readable format. */
  sessionDuration(): string {
    const elapsed = Date.now() - this.sessionStartTs;
    const mins = Math.floor(elapsed / 60000);
    const hrs = Math.floor(mins / 60);
    if (hrs > 0) return `${hrs}h ${mins % 60}m`;
    if (mins > 0) return `${mins}m`;
    return `${Math.floor(elapsed / 1000)}s`;
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// REVOLUTIONARY: INTERACTIVE DASHBOARD OVERLAY
// ═════════════════════════════════════════════════════════════════════════════

class DashboardOverlay implements Component {
  private lines: string[] = [];
  private cachedWidth = 0;

  constructor(
    private ctx: ExtensionContext,
    private velocity: TokenVelocityTracker,
    private predictor: ContextPredictor,
    private classifier: ActivityClassifier,
    private projector: CostProjector,
    private turnCount: number,
    private cachedBranch: string | undefined,
    private branchDirty: boolean,
    private oracleState: OracleState | undefined,
    private pi: ExtensionAPI,
  ) {}

  invalidate(): void {
    this.cachedWidth = 0;
    this.lines = [];
  }

  render(width: number): string[] {
    if (this.cachedWidth === width && this.lines.length > 0) return this.lines;
    this.cachedWidth = width;
    this.lines = this.build(width);
    return this.lines;
  }

  private build(width: number): string[] {
    const thm = this.ctx.ui.theme;
    const model = this.ctx.model;
    const thinking = "medium"; // simplified for dashboard
    const stats = this.getStats();
    const usage = this.ctx.getContextUsage();
    const ctxWindow = usage?.contextWindow ?? model?.contextWindow ?? 0;
    const ctxPercent = usage?.percent ?? 0;
    const ctxTokens = usage?.tokens ?? 0;
    const remaining = this.predictor.estimateRemaining(ctxPercent, ctxWindow);
    const velocity = this.velocity.rate();
    const activity = this.classifier.getActivityInfo();
    const sessionDur = this.projector.sessionDuration();
    const elapsedMs = Date.now() - this.projector.sessionStartTs;
    const monthlyCost = projectMonthly({ turnCount: this.turnCount, elapsedMs, totalCostUsd: stats.cost });
    const sparkData = this.velocity.getSparklineData(20, Math.min(30, Math.max(10, Math.floor(width * 0.3))));
    const spark = sparkline(sparkData, sparkData.length);
    const avgTurn = this.predictor.avgTurnCost();

    const W = width;
    const sep = "─".repeat(Math.max(1, W));
    const dsep = "═".repeat(Math.max(1, W));

    const out: string[] = [];

    // Header
    out.push(thm.fg("accent", `  ⚡ Oracle Dashboard`));
    out.push(thm.fg("dim", `  ${sep}`));

    // Orchestrator mode summary line
    {
      const orchMode = readOrchestratorMode(this.pi);
      const traceRollup = this.oracleState?.lastRollup ?? getSharedTrace(this.pi).rollup();
      out.push(`  ${renderDashboardLine({ mode: orchMode, trace: traceRollup, width: W - 2 })}`);
    }

    // Model + Activity
    const modelLine = model
      ? `${activity.icon} ${activity.label}  ·  ${thm.fg("toolTitle", model.provider)}${thm.fg("dim", "/")}${thm.fg("accent", model.id)}`
      : "No model";
    out.push(`  ${modelLine}`);

    // Session info
    const sessionName = this.ctx.sessionManager.getSessionFile();
    const sessionShort = sessionName ? shortPath(sessionName).split("/").pop()?.replace(".jsonl", "") ?? "—" : "—";
    out.push(`  ${thm.fg("dim", "Session:")} ${thm.fg("muted", sessionShort)}  ·  ${thm.fg("dim", "Duration:")} ${thm.fg("muted", sessionDur)}  ·  ${thm.fg("dim", "Turns:")} ${thm.fg("muted", `${this.turnCount}`)}`);

    // Git
    if (this.cachedBranch) {
      const dirty = this.branchDirty ? thm.fg("warning", " ●") : "";
      out.push(`  ${thm.fg("dim", "Git:")} ${thm.fg("accent", `⎇ ${this.cachedBranch}`)}${dirty}`);
    }

    out.push(thm.fg("dim", `  ${sep}`));

    // Context window section
    const ctxBarW = Math.max(20, Math.floor(W * 0.4));
    const ctxBar = progressBar(ctxPercent, ctxBarW, thm,
      (t) => thm.fg(ctxColor(ctxPercent), t),
    );
    out.push(`  ${thm.fg("dim", "Context:")} ${ctxBar} ${thm.fg("muted", `${Math.round(ctxPercent)}%`)}`);
    out.push(`  ${thm.fg("dim", "Used:")} ${thm.fg("muted", fmtNum(ctxTokens))} / ${thm.fg("muted", fmtNum(ctxWindow))}  ·  ${thm.fg("dim", "Avg/turn:")} ${thm.fg("muted", fmtNum(Math.round(avgTurn)))}`);
    out.push(`  ${thm.fg("dim", "Est. remaining:")} ${remaining <= 5 ? thm.fg("error", `~${remaining} turns`) : remaining <= 15 ? thm.fg("warning", `~${remaining} turns`) : thm.fg("success", `~${remaining} turns`)}`);

    out.push(thm.fg("dim", `  ${sep}`));

    // Token velocity section
    const velColor = velocity > 100 ? "error" : velocity > 50 ? "warning" : velocity > 10 ? "accent" : "muted";
    out.push(`  ${thm.fg("dim", "Token Velocity:")} ${thm.fg(velColor, `${Math.round(velocity)} tok/s`)}`);
    if (spark) {
      out.push(`  ${thm.fg("accent", spark)}`);
    }

    out.push(thm.fg("dim", `  ${sep}`));

    // Cache hit rate section
    {
      const events = this.oracleState?.trace.snapshot() ?? [];
      const perTurnRates: number[] = events
        .filter((e): e is Extract<typeof e, { type: "turn_end" }> => e.type === "turn_end")
        .map(e => {
          const u = e.usage;
          const denom = u.input + u.cacheRead;
          return denom > 0 ? u.cacheRead / denom : 0;
        });
      const overallHit = this.oracleState?.lastRollup.cacheHitRate ?? 0;
      const cacheHitColor = overallHit >= 0.60 ? "success" : overallHit >= 0.30 ? "warning" : "error";
      const cacheHitPct = overallHit > 0 ? `${(overallHit * 100).toFixed(0)}%` : "—";
      const cacheSparkWidth = Math.min(30, Math.max(10, Math.floor(W * 0.3)));
      const cacheSpark = perTurnRates.length > 0 ? sparkline(perTurnRates, cacheSparkWidth) : "";
      out.push(`  ${thm.fg("dim", "Cache hit rate:")} ${thm.fg(cacheHitColor, cacheHitPct)}`);
      if (cacheSpark) {
        out.push(`  ${thm.fg(cacheHitColor, cacheSpark)}`);
      }
    }

    out.push(thm.fg("dim", `  ${sep}`));

    // Cost section
    out.push(`  ${thm.fg("dim", "Session cost:")} ${thm.fg("muted", `$${stats.cost.toFixed(4)}`)}  ·  ${thm.fg("dim", "In:")} ${thm.fg("muted", fmtNum(stats.input))}  ·  ${thm.fg("dim", "Out:")} ${thm.fg("muted", fmtNum(stats.output))}`);
    {
      const projText = monthlyCost != null
        ? (monthlyCost < 10 ? thm.fg("success", `≈ $${monthlyCost.toFixed(2)}/mo`) : monthlyCost < 50 ? thm.fg("warning", `≈ $${monthlyCost.toFixed(2)}/mo`) : thm.fg("error", `≈ $${monthlyCost.toFixed(2)}/mo`))
        : thm.fg("muted", "—");
      out.push(`  ${thm.fg("dim", "Projected monthly:")} ${projText}`);
    }

    out.push(thm.fg("dim", `  ${dsep}`));
    out.push(`  ${thm.fg("dim", "Press Esc to close")}  ·  ${thm.fg("dim", "/oracle stats for notifications")}  ·  ${thm.fg("dim", "/oracle minimal|full")}`);

    // Ensure all lines fit within width
    return out.map(l => truncateToWidth(l, W));
  }

  private getStats() {
    let input = 0, output = 0, cost = 0;
    for (const e of this.ctx.sessionManager.getBranch()) {
      if (e.type === "message" && e.message.role === "assistant") {
        const m = e.message as AssistantMessage;
        input += m.usage?.input ?? 0;
        output += m.usage?.output ?? 0;
        cost += m.usage?.cost?.total ?? 0;
      }
    }
    return { input, output, cost };
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// MAIN EXTENSION
// ═════════════════════════════════════════════════════════════════════════════

export default function (pi: ExtensionAPI) {
  let enabled = true;
  let mode: "full" | "minimal" = "full";
  let isWorking = false;
  let spinnerIdx = 0;
  let animFrame = 0;
  let turnCount = 0;
  let stopTimer: (() => void) | undefined;
  let activeTui: TUI | undefined;
  let cachedBranch: string | undefined;
  let branchDirty = false;

  // ── Revolutionary state trackers ─────────────────────────────────────────
  const velocityTracker = new TokenVelocityTracker();
  const contextPredictor = new ContextPredictor();
  const activityClassifier = new ActivityClassifier();
  const costProjector = new CostProjector();
  let lastContextTokens = 0;

  // ── Stop the animation loop ──────────────────────────────────────────────
  const cancelAnimation = () => {
    if (stopTimer) { stopTimer(); stopTimer = undefined; }
  };

  // ── Git branch detection ─────────────────────────────────────────────────
  const refreshBranch = async (cwd: string) => {
    try {
      const r = await pi.exec("git", ["branch", "--show-current"], { cwd, timeout: 2000 });
      cachedBranch = r.stdout.trim() || undefined;
      // Check dirty
      const s = await pi.exec("git", ["status", "--porcelain"], { cwd, timeout: 2000 });
      branchDirty = s.stdout.trim().length > 0;
    } catch {
      cachedBranch = undefined;
      branchDirty = false;
    }
    activeTui?.requestRender();
  };

  // ── Build the full dual-line footer ─────────────────────────────────────
  function buildFullFooter(
    width: number,
    ctx: ExtensionContext,
    theme: Theme,
  ): string[] {
    const thm = theme;
    const model = ctx.model;
    const thinking = pi.getThinkingLevel();
    const rollup = state?.lastRollup;
    const usage = ctx.getContextUsage();
    const ctxWindow = usage?.contextWindow ?? model?.contextWindow;
    const ctxPercent = usage?.percent ?? 0;
    const cwd = shortPath(ctx.cwd);
    const sessionName = pi.getSessionName();
    const time = timeStr();
    const spinner = isWorking
      ? thm.fg("accent", SPINNER_FRAMES[spinnerIdx % SPINNER_FRAMES.length])
      : thm.fg("success", "✓");

    // ── Top separator (animated gradient with adaptive color temperature) ─
    const topLine = gradientLine(width, animFrame, ctxPercent);

    // ── Bottom separator (animated gradient, offset) ─────────────────────
    const bottomLine = gradientLine(width, animFrame + Math.floor(PALETTE_RGB.length / 2), ctxPercent);

    // ── Line 1: Status · Model · Thinking · Context bar · Tokens · Velocity ─
    const modelStr = model
      ? `${thm.fg("toolTitle", model.provider)}${thm.fg("dim", "/")}${thm.fg("accent", model.id)}`
      : thm.fg("error", "no model");

    const thinkDot = thinkingColor(thinking, thm);
    const thinkLbl = thm.fg("dim", thinkingLabel(thinking));

    // Context bar (compact)
    const ctxBarWidth = Math.max(8, Math.min(20, Math.floor(width * 0.12)));
    const ctxBar = progressBar(
      ctxPercent,
      ctxBarWidth,
      thm,
      (t) => thm.fg(ctxColor(ctxPercent), t),
    );
    const ctxPct = thm.fg(
      ctxColor(ctxPercent, "muted"),
      `${Math.round(ctxPercent)}%`,
    );

    // Token stats
    const tokenStr = `${thm.fg("dim", "↑")}${thm.fg("muted", fmtNum(rollup?.totalInput ?? 0))}${thm.fg("dim", " ↓")}${thm.fg("muted", fmtNum(rollup?.totalOutput ?? 0))}`;
    const costStr = `${thm.fg("dim", "$")}${thm.fg("muted", (rollup?.totalCostUsd ?? 0).toFixed(3))}`;

    // ── Cache hit rate cell ───────────────────────────────────────────────
    const hit = state ? state.lastRollup.cacheHitRate : 0;
    const hitText = hit > 0 ? `cache ${(hit * 100).toFixed(0)}%` : "cache —";
    const hitColor = hit >= 0.60 ? "success" : hit >= 0.30 ? "warning" : "error";
    const cacheStr = thm.fg(hitColor, hitText);

    // ── Revolutionary: Token velocity sparkline ──────────────────────────
    const velRate = velocityTracker.rate();
    const velSparkWidth = Math.max(6, Math.min(14, Math.floor(width * 0.1)));
    const velSparkData = velocityTracker.getSparklineData(20, velSparkWidth);
    const velSpark = sparkline(velSparkData, velSparkWidth);
    const velColor = velRate > 100 ? "error" : velRate > 50 ? "warning" : velRate > 10 ? "accent" : "muted";
    const velStr = isWorking && velSpark
      ? `${thm.fg(velColor, velSpark)}`
      : "";

    // ── Revolutionary: Context exhaustion estimate ───────────────────────
    const remaining = contextPredictor.estimateRemaining(ctxPercent, ctxWindow ?? 0);
    const remainingStr = remaining <= 15 && remaining > 0
      ? `${thm.fg(remaining <= 5 ? "error" : "warning", `⏳~${remaining}`)}`
      : remaining === 0 && ctxPercent > 95
        ? thm.fg("error", "⏳FULL")
        : "";

    // Assemble line 1
    const l1Parts = [
      spinner,
      " ",
      modelStr,
      " ",
      thinkDot,
      thinkLbl,
      " ",
      ctxBar,
      ctxPct,
    ];
    if (remainingStr) l1Parts.push(" ", remainingStr);
    l1Parts.push(" ", tokenStr, " ", costStr, " ", cacheStr);
    if (velStr) l1Parts.push(" ", velStr);

    const l1Core = l1Parts.join("");
    const l1Visible = visibleWidth(l1Core);

    // Right side: time
    const timeVisible = 8; // HH:MM:SS
    const pad1 = Math.max(1, width - l1Visible - timeVisible);
    const line1 = truncateToWidth(l1Core, width - timeVisible - 1) + " ".repeat(pad1) + thm.fg("dim", time);

    // ── Line 2: CWD · Git · Session · Turn · Activity · Cost ─────────────
    const cwdStr = thm.fg("muted", `📁 ${cwd}`);

    const gitStr = cachedBranch
      ? `${thm.fg("accent", `⎇ ${cachedBranch}`)}${branchDirty ? thm.fg("warning", " ●") : ""}`
      : "";

    const sessionStr = sessionName
      ? `${thm.fg("toolTitle", `⬡ ${sessionName}`)}`
      : "";

    const turnStr = `${thm.fg("dim", "⟳")}${thm.fg("muted", `${turnCount}`)}`;

    // ── Revolutionary: Agent activity indicator ─────────────────────────
    const actInfo = activityClassifier.getActivityInfo();
    const actStr = isWorking
      ? `${thm.fg("dim", actInfo.icon)}${thm.fg("muted", actInfo.label)}`
      : "";

    // ── Revolutionary: Monthly cost projection ───────────────────────────
    const monthlyCost = rollup != null
      ? projectMonthly({ turnCount: rollup.turnCount, elapsedMs: Date.now() - (state?.sessionStartedAt ?? Date.now()), totalCostUsd: rollup.totalCostUsd })
      : null;
    const costProjStr = monthlyCost != null
      ? `${thm.fg("dim", "≈$")}${thm.fg("muted", `${monthlyCost.toFixed(1)}/mo`)}`
      : `${thm.fg("dim", "≈$")}${thm.fg("muted", "—")}`;

    const l2LeftParts = [cwdStr];
    if (gitStr) l2LeftParts.push(" ", gitStr);
    if (sessionStr) l2LeftParts.push(" ", sessionStr);
    l2LeftParts.push(" ", turnStr);
    if (actStr) l2LeftParts.push(" ", actStr);

    const l2Left = l2LeftParts.join("");
    const l2LeftW = visibleWidth(l2Left);

    // Right side: context window info + cost projection
    const ctxInfo = ctxWindow
      ? `${thm.fg("dim", "ctx:")}${thm.fg("muted", `${fmtNum(ctxWindow)}`)}`
      : "";
    const rightParts = [ctxInfo, costProjStr].filter(Boolean);
    const rightStr = rightParts.join("  ");
    const rightW = visibleWidth(rightStr);
    const pad2 = Math.max(1, width - l2LeftW - rightW);
    const line2 = truncateToWidth(l2Left, width - rightW - 1) + " ".repeat(pad2) + rightStr;

    return [topLine, line1, line2, bottomLine];
  }

  // ── Build the minimal single-line footer ────────────────────────────────
  function buildMinimalFooter(
    width: number,
    ctx: ExtensionContext,
    theme: Theme,
  ): string[] {
    const thm = theme;
    const model = ctx.model;
    const thinking = pi.getThinkingLevel();
    const usage = ctx.getContextUsage();
    const ctxPercent = usage?.percent ?? 0;
    const spinner = isWorking
      ? thm.fg("accent", SPINNER_FRAMES[spinnerIdx % SPINNER_FRAMES.length])
      : thm.fg("success", "✓");

    const modelShort = model ? thm.fg("accent", model.id) : thm.fg("error", "?");
    const thinkDot = thinkingColor(thinking, thm);

    const ctxBarWidth = Math.max(6, Math.min(12, Math.floor(width * 0.1)));
    const ctxBar = progressBar(
      ctxPercent,
      ctxBarWidth,
      thm,
      (t) => thm.fg(ctxColor(ctxPercent), t),
    );

    const gitStr = cachedBranch
      ? `${thm.fg("accent", `⎇${cachedBranch}`)}${branchDirty ? thm.fg("warning", "●") : ""}`
      : "";

    // ── Revolutionary: velocity sparkline in minimal mode ────────────────
    const velSparkWidth = Math.max(4, Math.min(8, Math.floor(width * 0.06)));
    const velSparkData = velocityTracker.getSparklineData(20, velSparkWidth);
    const velSpark = isWorking ? sparkline(velSparkData, velSparkWidth) : "";
    const velRate = velocityTracker.rate();
    const velColor = velRate > 100 ? "error" : velRate > 50 ? "warning" : velRate > 10 ? "accent" : "muted";

    // ── Revolutionary: remaining turns in minimal mode ──────────────────
    const ctxWindow = usage?.contextWindow ?? model?.contextWindow ?? 0;
    const remaining = contextPredictor.estimateRemaining(ctxPercent, ctxWindow);
    const remainingStr = remaining <= 10 && remaining > 0
      ? `${thm.fg(remaining <= 5 ? "error" : "warning", `⏳${remaining}`)}`
      : "";

    const parts = [
      spinner,
      " ",
      modelShort,
      " ",
      thinkDot,
      " ",
      ctxBar,
      thm.fg("muted", ` ${Math.round(ctxPercent)}%`),
    ];
    if (remainingStr) parts.push(" ", remainingStr);
    if (velSpark) parts.push(" ", thm.fg(velColor, velSpark));
    if (gitStr) parts.push(" ", gitStr);

    const core = parts.join("");
    const coreW = visibleWidth(core);
    const timeW = 8;
    const pad = Math.max(1, width - coreW - timeW);
    const line = truncateToWidth(core, width - timeW - 1) + " ".repeat(pad) + thm.fg("dim", timeStr());

    // Separator above (adaptive color temperature)
    const sep = gradientLine(width, animFrame, ctxPercent);
    return [sep, line];
  }

  // ── Apply the footer ────────────────────────────────────────────────────
  function applyFooter(ctx: ExtensionContext) {
    if (footerUnsub) { footerUnsub(); footerUnsub = null; }
    if (!enabled) {
      ctx.ui.setFooter(undefined);
      return;
    }

    ctx.ui.setFooter((tui, theme, footerData) => {
      // Capture TUI reference for animation loop
      activeTui = tui;
      // Capture this footer's branch subscription LOCALLY. The outer-scope
      // `footerUnsub` was racing the new factory: if pi disposes the prior
      // footer after this one has registered, the outer var has been
      // overwritten and dispose() would cancel the WRONG subscription.
      const localBranchUnsub = footerData.onBranchChange(() => tui.requestRender());
      footerUnsub = localBranchUnsub;
      return {
        dispose() {
          localBranchUnsub();
          if (footerUnsub === localBranchUnsub) footerUnsub = null;
          cancelAnimation();
        },
        invalidate() {},
        render(width: number): string[] {
          if (mode === "minimal") {
            return buildMinimalFooter(width, ctx, theme);
          }
          return buildFullFooter(width, ctx, theme);
        },
      };
    });
  }

  // ── Animation loop ──────────────────────────────────────────────────────
  function startAnimation() {
    cancelAnimation();
    stopTimer = startAnimationLoop({
      intervalMs: 100,
      onFrame: (frame) => {
        spinnerIdx = frame.spinnerIdx;
        animFrame = frame.paletteIdx;
        activeTui?.requestRender();
      },
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // EVENT HANDLERS
  // ═══════════════════════════════════════════════════════════════════════════

  let state: OracleState | undefined;
  let footerUnsub: (() => void) | null = null;

  pi.on("session_start", async (_event, sessionCtx) => {
    const trace = getSharedTrace(pi);
    state = createOracleState(trace);
    state.unsubs.push(trace.subscribe(() => {
      if (!state) return;
      state.lastRollup = trace.rollup();
      state.redrawRequested = true;
    }));
    isWorking = false;
    spinnerIdx = 0;
    animFrame = 0;
    turnCount = 0;
    lastContextTokens = sessionCtx.getContextUsage()?.tokens ?? 0;

    // Reset all trackers
    velocityTracker.reset();
    contextPredictor.reset();
    activityClassifier.reset();
    costProjector.sessionStartTs = Date.now();

    // Suppress default footer + working indicator
    sessionCtx.ui.setFooter(() => new EmptyFooter());
    try { sessionCtx.ui.setWorkingVisible(false); } catch { /* optional */ }

    // Detect git branch
    await refreshBranch(sessionCtx.cwd);

    // Apply our footer
    applyFooter(sessionCtx);

    // Start animation loop
    startAnimation();

    // Welcome notification
    sessionCtx.ui.setStatus("oracle", sessionCtx.ui.theme.fg("accent", "⚡ Oracle Bar active"));
  });

  pi.on("agent_start", () => {
    isWorking = true;
    turnCount++;
    activeTui?.requestRender();
  });

  pi.on("agent_end", (_event, eventCtx) => {
    isWorking = false;

    // ── Revolutionary: record per-turn context delta for prediction ─────
    const usage = eventCtx.getContextUsage();
    const ctxTokens = usage?.tokens ?? lastContextTokens;
    const turnDelta = Math.max(0, ctxTokens - lastContextTokens);
    if (turnDelta > 0) contextPredictor.recordTurn(turnDelta);
    lastContextTokens = ctxTokens;
    void refreshBranch(eventCtx.cwd);

    activeTui?.requestRender();
  });

  // ── Revolutionary: classify activity from tool calls ─────────────────────
  pi.on("tool_call", (event) => {
    activityClassifier.recordToolCall(event.toolName);
    activeTui?.requestRender();
  });

  pi.on("model_select", async (event, modelCtx) => {
    const next = `${event.model.provider}/${event.model.id}`;
    modelCtx.ui.setStatus("oracle", modelCtx.ui.theme.fg("accent", `⚡ ${next}`));
    activeTui?.requestRender();
  });

  pi.on("thinking_level_select", () => {
    activeTui?.requestRender();
  });

  pi.on("session_shutdown", () => {
    if (state) {
      disposeOracleState(state);
      state = undefined;
    }
    if (footerUnsub) { footerUnsub(); footerUnsub = null; }
    cancelAnimation();
    activeTui = undefined;
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // COMMANDS
  // ═══════════════════════════════════════════════════════════════════════════

  pi.registerCommand("oracle", {
    description: "Toggle the Oracle status bar: on/off, minimal, full, stats, dashboard, export-trace",
    getArgumentCompletions: (prefix: string) =>
      ["minimal", "full", "stats", "dashboard", "export-trace"]
        .filter((v) => v.startsWith(prefix))
        .map((value) => ({ value, label: value })),
    handler: async (args, cmdCtx) => {
      const arg = args.trim().toLowerCase();

      if (!arg) {
        // Toggle
        enabled = !enabled;
        if (enabled) {
          cmdCtx.ui.setFooter(() => new EmptyFooter());
          applyFooter(cmdCtx);
          startAnimation();
          cmdCtx.ui.setStatus("oracle", cmdCtx.ui.theme.fg("accent", "⚡ Oracle Bar enabled"));
          cmdCtx.ui.notify("⚡ Oracle Bar: ENABLED", "info");
        } else {
          cancelAnimation();
          cmdCtx.ui.setFooter(undefined);
          cmdCtx.ui.setStatus("oracle", undefined);
          cmdCtx.ui.notify("Oracle Bar: disabled (default footer restored)", "info");
        }
        return;
      }

      if (arg === "minimal" || arg === "min") {
        mode = "minimal";
        enabled = true;
        cmdCtx.ui.setFooter(() => new EmptyFooter());
        applyFooter(cmdCtx);
        startAnimation();
        cmdCtx.ui.notify("⚡ Oracle Bar: MINIMAL mode", "info");
        return;
      }

      if (arg === "full" || arg === "max") {
        mode = "full";
        enabled = true;
        cmdCtx.ui.setFooter(() => new EmptyFooter());
        applyFooter(cmdCtx);
        startAnimation();
        cmdCtx.ui.notify("⚡ Oracle Bar: FULL mode", "info");
        return;
      }

      if (arg === "stats" || arg === "status") {
        const rollup = state?.lastRollup;
        const model = cmdCtx.model;
        const thinking = pi.getThinkingLevel();
        const usage = cmdCtx.getContextUsage();
        const velRate = velocityTracker.rate();
        const remaining = contextPredictor.estimateRemaining(
          usage?.percent ?? 0,
          usage?.contextWindow ?? model?.contextWindow ?? 0,
        );
        const activity = activityClassifier.getActivityInfo();
        const sessionDur = costProjector.sessionDuration();
        const elapsedMs = Date.now() - costProjector.sessionStartTs;
        const monthlyCost = rollup != null
          ? projectMonthly({ turnCount: rollup.turnCount, elapsedMs, totalCostUsd: rollup.totalCostUsd })
          : null;
        const avgTurn = contextPredictor.avgTurnCost();

        const lines = [
          "═══ ⚡ Oracle Stats ═══",
          `Model: ${model ? `${model.provider}/${model.id}` : "none"}`,
          `Thinking: ${thinking}`,
          `Context: ${usage?.percent ?? "?"}% (${fmtNum(usage?.tokens ?? 0)} / ${fmtNum(model?.contextWindow ?? 0)})`,
          `Est. remaining turns: ${remaining === 0 && (usage?.percent ?? 0) > 95 ? "⚠️ NEAR FULL" : `~${remaining}`}`,
          `Tokens: ↑${fmtNum(rollup?.totalInput ?? 0)} ↓${fmtNum(rollup?.totalOutput ?? 0)}`,
          `Cost: $${(rollup?.totalCostUsd ?? 0).toFixed(4)}`,
          `Projected monthly: ${monthlyCost != null ? `≈ $${monthlyCost.toFixed(2)}/mo` : "—"}`,
          `Avg turn cost: ${fmtNum(Math.round(avgTurn))} tok`,
          `Turns: ${rollup?.turnCount ?? 0}`,
          `Session duration: ${sessionDur}`,
          `Token velocity: ${Math.round(velRate)} tok/s`,
          `Activity: ${activity.icon} ${activity.label}`,
          `Mode: ${mode}`,
          `Git: ${cachedBranch ?? "none"}${branchDirty ? " (dirty)" : ""}`,
          `CWD: ${shortPath(cmdCtx.cwd)}`,
        ];
        for (const l of lines) cmdCtx.ui.notify(l, "info");
        return;
      }

      // ── Revolutionary: Interactive dashboard overlay ────────────────────
      if (arg === "dashboard" || arg === "dash") {
        if (!cmdCtx.hasUI) return;

        const dashboard = new DashboardOverlay(
          cmdCtx,
          velocityTracker,
          contextPredictor,
          activityClassifier,
          costProjector,
          turnCount,
          cachedBranch,
          branchDirty,
          state,
          pi,
        );

        // Poll for live updates inside the dashboard and always clean up.
        let dashTimer: ReturnType<typeof setInterval> | undefined;
        let tuiRef: { requestRender: () => void } | undefined;
        try {
          await cmdCtx.ui.custom<void>((tui, _theme, _kb, done) => {
            // Update velocity samples while dashboard is open
            const currentOutput = state?.lastRollup?.totalOutput ?? 0;
            velocityTracker.snap(currentOutput);

            // Capture tui reference for auto-refresh
            tuiRef = tui as unknown as { requestRender: () => void };
            dashTimer = setInterval(() => {
              const snapshotOutput = state?.lastRollup?.totalOutput ?? 0;
              velocityTracker.snap(snapshotOutput);
              tuiRef?.requestRender();
            }, 500);

            return {
              render(width: number): string[] {
                if (!state) return dashboard.render(width);
                const h = rollupHash(state.lastRollup);
                if (h !== lastDashboardHash) {
                  dashboard.invalidate();
                  lastDashboardHash = h;
                }
                return dashboard.render(width);
              },
              invalidate() { dashboard.invalidate(); },
              handleInput(data: string) {
                // Close on Escape or q
                if (data === "\x1b" || data === "q" || data === "Q") {
                  done(undefined);
                  return;
                }
                tui.requestRender();
              },
              dispose() {
                if (dashTimer) { clearInterval(dashTimer); dashTimer = undefined; }
              },
            };
          }, {
            overlay: true,
            overlayOptions: {
              width: "80%",
              minWidth: 60,
              maxHeight: "70%",
              anchor: "center",
              margin: 1,
            },
          });
        } finally {
          if (dashTimer) { clearInterval(dashTimer); dashTimer = undefined; }
        }
        cmdCtx.ui.notify("Dashboard closed", "info");

        return;
      }

      if (arg === "export-trace") {
        const tail = args.trim().slice(arg.length).trim();
        const target = tail || `oracle-trace-${Date.now()}.jsonl`;
        const r = await writeTraceExport(getSharedTrace(pi), target);
        const msg = `Wrote ${r.events} events to ${r.path}`;
        if (cmdCtx.hasUI) cmdCtx.ui.notify(msg, "info");
        else process.stdout.write(msg + "\n");
        return;
      }

      cmdCtx.ui.notify("Usage: /oracle [minimal|full|stats|dashboard|export-trace]", "warning");
    },
  });
}
