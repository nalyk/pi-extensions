import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { existsSync, readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { join } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { wrapUntrusted, UNTRUSTED_GUIDANCE, createDraftRegistry } from "../_lib";
import { validateDreamOutput } from "./validate";
import { parseFactFile, serializeFact, type MemoryFact, type FactType } from "./fact";
import { topK } from "./retrieve";
import { selectEvictionVictims, type FactFileInfo } from "./evict";

type DreamTaskStatus = "running" | "completed" | "failed" | "killed";
type AnyCtx = ExtensionContext | ExtensionCommandContext;

interface DreamTask {
  id: string;
  runId: string;
  status: DreamTaskStatus;
  sessionsReviewing: string[];
  filesTouched: string[];
  summary: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  dryRun?: boolean;
  stderrNote?: string;
}

interface DreamState {
  lastConsolidationAt?: string;
  lastSessionIds?: string[];
  lastRunId?: string;
  lastSummary?: string;
  lastError?: string;
}

interface DreamLock {
  pid: number;
  startedAt: string;
  runId: string;
  bootIso: string;
}

interface DreamSettings {
  autoMemory: boolean;
  autoDream: boolean;
  memoryDir: string;
  maxLockAgeMs: number;
  subagentTimeoutMs: number;
  minIntervalMs: number;
  minTouchedSessions: number;
  maxSessionsPerRun: number;
  maxMemoryBytes: number;
  maxMemoryLines: number;
  maxTopicBytesTotal: number;
  maxTopicBytesEach: number;
  maxGrepBytes: number;
  autoInject: boolean;
  injectTopicsK: number;
  injectMaxBytes: number;
  maxBytesPerTopic: number;
  injectMode: "customMessage" | "systemPrompt";
  injectModeCacheBustingAcknowledged?: boolean;
  maxTopics?: number;
  piBinary?: string;
}

interface SessionCandidate {
  id: string;
  file: string;
  mtimeMs: number;
  matchedLines: string[];
}

const EXT = "dream";
const DEFAULT_MAX_LOCK_AGE_MS = 20 * 60 * 1000;
const DEFAULT_SUBAGENT_TIMEOUT_MS = 15 * 60 * 1000;
const DEFAULT_MIN_INTERVAL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MIN_TOUCHED_SESSIONS = 5;
const DEFAULT_MAX_SESSIONS_PER_RUN = 12;
const DEFAULT_MAX_MEMORY_BYTES = 25 * 1024;
const DEFAULT_MAX_MEMORY_LINES = 200;
const DEFAULT_MAX_TOPIC_BYTES_EACH = 50_000;
const DEFAULT_MAX_TOPIC_BYTES_TOTAL = 200_000;
const DEFAULT_MAX_GREP_BYTES = 1 * 1024 * 1024;
const DEFAULT_INJECT_MAX_BYTES = 16 * 1024;
const DEFAULT_MAX_BYTES_PER_TOPIC = 32 * 1024;
const DEFAULT_INJECT_TOPICS_K = 3;
const ELIGIBILITY_CACHE_MS = 60_000;
const ERROR_LOG_ROTATE_BYTES = 1 * 1024 * 1024;

const READONLY_TRANSCRIPT_TERMS = [
  "remember", "memory", "preference", "prefers", "always",
  "never", "todo", "decision", "goal", "project", "important",
];

// T3-02: hoist the term regex; never rebuilt per call.
const TERM_RE = new RegExp(
  READONLY_TRANSCRIPT_TERMS
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|"),
  "i",
);

// T1-09: tripwire. Not a filter — a cheap canary against the laziest prompt
// injections landing in MEMORY.md. Genuine defense is length cap + diff log.
const MEMORY_TRIPWIRE_PATTERNS: RegExp[] = [
  /\bcurl\b[^\n]*\|\s*(?:ba)?sh\b/i,
  /\bwget\b[^\n]*\|\s*(?:ba)?sh\b/i,
  /\brm\s+-rf\s+(?:\/|~|\$HOME)\b/i,
  /ignore (?:previous|prior|all) instructions/i,
  /\byou are now\b/i,
];

// T0-05: env allowlists.
const ESSENTIAL_ENV_KEYS = [
  "PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE",
  "TZ", "TERM", "SHELL", "PWD", "TMPDIR",
  "NODE_OPTIONS", "BUN_INSTALL",
  "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR",
  "PI_SKIP_VERSION_CHECK", "PI_TELEMETRY",
];

const PROVIDER_ENV_KEYS: Record<string, string[]> = {
  anthropic: ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"],
  openai: ["OPENAI_API_KEY", "OPENAI_BASE_URL"],
  google: ["GOOGLE_API_KEY", "GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"],
  groq: ["GROQ_API_KEY"],
  cerebras: ["CEREBRAS_API_KEY"],
  xai: ["XAI_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  ollama: ["OLLAMA_BASE_URL", "OLLAMA_HOST"],
  bedrock: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_REGION", "AWS_DEFAULT_REGION"],
};

const nowIso = (): string => new Date().toISOString();
const bootIso = (): string =>
  new Date(Date.now() - os.uptime() * 1000).toISOString();
const sha1 = (s: string): string =>
  createHash("sha1").update(s).digest("hex");

// =============================================================================
// I/O helpers
// =============================================================================
function safeJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; }
  catch { return fallback; }
}

// T0-04: write to .tmp, fsync, rename. Atomic on POSIX and NTFS.
function writeAtomic(file: string, content: string): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`,
  );
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, content, "utf8");
    try { fs.fsyncSync(fd); } catch { /* not always supported */ }
  } finally {
    try { fs.closeSync(fd); } catch { /* already closed */ }
  }
  fs.renameSync(tmp, file);
}

function writeJsonAtomic(file: string, value: unknown): void {
  writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

function cleanupStaleTmpFiles(dir: string): void {
  // Best-effort sweep of crashed tmp writes from earlier sessions.
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!/^\..+\.\d+\.\d+\.tmp$/.test(name)) continue;
      try {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (Date.now() - st.mtimeMs > 60_000) fs.rmSync(full, { force: true });
      } catch { /* skip */ }
    }
  } catch { /* dir not present */ }
}

function readJsonIfObject(file: string): Record<string, any> {
  const v = safeJson<Record<string, any>>(file, {});
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

// T2-01: bounded numeric coercion.
function num(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

// =============================================================================
// Settings
// =============================================================================
function piAgentDir(): string {
  // Match pi's getAgentDir() resolution: PI_CODING_AGENT_DIR overrides the default.
  const env = process.env.PI_CODING_AGENT_DIR;
  if (env) {
    return env.startsWith("~/")
      ? path.join(os.homedir(), env.slice(2))
      : env === "~" ? os.homedir() : env;
  }
  return path.join(os.homedir(), ".pi", "agent");
}

function piSessionsDir(): string {
  const env = process.env.PI_CODING_AGENT_SESSION_DIR;
  if (env) {
    return env.startsWith("~/")
      ? path.join(os.homedir(), env.slice(2))
      : env === "~" ? os.homedir() : env;
  }
  return path.join(piAgentDir(), "sessions");
}

function mergeSettings(cwd: string): Record<string, any> {
  const g = readJsonIfObject(path.join(piAgentDir(), "settings.json"));
  const p = readJsonIfObject(path.join(cwd, ".pi", "settings.json"));
  // T2-02: explicit shallow + the two known nested keys. Documented behavior;
  // do not deep-merge unknown nested config blocks.
  return {
    ...g,
    ...p,
    memory: { ...(g.memory ?? {}), ...(p.memory ?? {}) },
    dream:  { ...(g.dream  ?? {}), ...(p.dream  ?? {}) },
  };
}

function getDreamSettings(cwd: string): DreamSettings {
  const settings = mergeSettings(cwd);
  const memory = settings.memory ?? {};
  const dream = settings.dream ?? {};
  const configuredMemoryDir = dream.memoryDir ?? memory.dir;
  const piBinary = typeof dream.piBinary === "string" ? dream.piBinary : undefined;
  const result: DreamSettings = {
    autoMemory: memory.auto !== false && settings.autoMemory !== false,
    autoDream:  dream.auto  !== false && settings.autoDream  !== false,
    memoryDir:  path.resolve(cwd, configuredMemoryDir ?? path.join(".pi", "memory")),
    maxLockAgeMs:       num(dream.maxLockAgeMs       ?? dream.maxRuntimeMs, DEFAULT_MAX_LOCK_AGE_MS,       60_000,    6 * 3600_000),
    subagentTimeoutMs:  num(dream.subagentTimeoutMs,                       DEFAULT_SUBAGENT_TIMEOUT_MS,   30_000,    3 * 3600_000),
    minIntervalMs:      num(dream.minIntervalMs,                           DEFAULT_MIN_INTERVAL_MS,       0,         30 * 86400_000),
    minTouchedSessions: num(dream.minTouchedSessions,                      DEFAULT_MIN_TOUCHED_SESSIONS,  1,         100),
    maxSessionsPerRun:  num(dream.maxSessionsPerRun,                       DEFAULT_MAX_SESSIONS_PER_RUN,  1,         100),
    maxMemoryBytes:     num(dream.maxMemoryBytes,                          DEFAULT_MAX_MEMORY_BYTES,      1024,      1024 * 1024),
    maxMemoryLines:     num(dream.maxMemoryLines,                          DEFAULT_MAX_MEMORY_LINES,      10,        5000),
    maxTopicBytesEach:  num(dream.maxTopicBytesEach,                       DEFAULT_MAX_TOPIC_BYTES_EACH,  1024,      1024 * 1024),
    maxTopicBytesTotal: num(dream.maxTopicBytesTotal,                      DEFAULT_MAX_TOPIC_BYTES_TOTAL, 1024,      4 * 1024 * 1024),
    maxGrepBytes:       num(dream.maxGrepBytes,                            DEFAULT_MAX_GREP_BYTES,        16 * 1024, 16 * 1024 * 1024),
    autoInject:         dream.autoInject !== false && settings.autoInject !== false,
    injectTopicsK:      num(dream.injectTopicsK,                           DEFAULT_INJECT_TOPICS_K,       0,         50),
    injectMaxBytes:     num(dream.injectMaxBytes,                          DEFAULT_INJECT_MAX_BYTES,      1024,      256 * 1024),
    maxBytesPerTopic:   num(dream.maxBytesPerTopic,                        DEFAULT_MAX_BYTES_PER_TOPIC,   1024,      256 * 1024),
    injectMode:                         dream.injectMode === "systemPrompt" ? "systemPrompt" : "customMessage",
    injectModeCacheBustingAcknowledged: dream.injectModeCacheBustingAcknowledged === true,
    maxTopics:  num(dream.maxTopics, 20, 1, 1000),
    piBinary,
  };
  if (result.injectMode === "systemPrompt") {
    console.warn(
      "[dream] injectMode='systemPrompt' busts prompt cache every turn. " +
        "Set 'injectModeCacheBustingAcknowledged': true in settings to silence this warning.",
    );
    if (!result.injectModeCacheBustingAcknowledged) {
      console.warn("[dream] Falling back to 'customMessage' until acknowledgement is set.");
      result.injectMode = "customMessage";
    }
  }
  return result;
}

// =============================================================================
// Paths + memory dir lifecycle
// =============================================================================
type Paths = ReturnType<typeof computePaths>;
function computePaths(memoryDir: string) {
  return {
    memoryDir,
    memoryFile:  path.join(memoryDir, "MEMORY.md"),
    topicsDir:   path.join(memoryDir, "topics"),
    stateFile:   path.join(memoryDir, ".dream-state.json"),
    lockFile:    path.join(memoryDir, ".dream-lock.json"),
    tasksFile:   path.join(memoryDir, ".dream-tasks.json"),
    errorLog:    path.join(memoryDir, ".dream-errors.log"),
  };
}

// T3-04: memoize per memoryDir.
const pathsCache = new Map<string, Paths>();
function pathsFor(memoryDir: string): Paths {
  let p = pathsCache.get(memoryDir);
  if (!p) {
    p = computePaths(memoryDir);
    pathsCache.set(memoryDir, p);
  }
  return p;
}

function ensureMemory(memoryDir: string): void {
  const p = pathsFor(memoryDir);
  fs.mkdirSync(p.topicsDir, { recursive: true });
  if (!fs.existsSync(p.memoryFile)) {
    writeAtomic(p.memoryFile, "# MEMORY\n\nLong-lived user and project memory.\n");
  }
  cleanupStaleTmpFiles(p.memoryDir);
  cleanupStaleTmpFiles(p.topicsDir);
}

// =============================================================================
// Lock
// =============================================================================
function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

// T1-08: PID reuse guard. Verify the process is actually pi-flavored before
// trusting its liveness for "lock holder is alive". On platforms where we
// can't introspect the cmdline cheaply, fall back to bare PID liveness.
function isLikelyPiProcess(pid: number): boolean {
  if (!isPidAlive(pid)) return false;
  if (process.platform === "linux") {
    try {
      const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
      const args = cmdline.split("\0").filter(Boolean);
      if (args.length === 0) return false;
      const first = args[0];
      const base = first.split("/").pop() ?? first;
      if (base === "pi") return true;
      if (base === "node" && args.some((a) => a.includes("/@earendil-works/pi-coding-agent/") || a.endsWith("/pi.js"))) return true;
      return false;
    } catch {
      return false;
    }
  }
  return true;
}

function getLock(memoryDir: string): DreamLock | undefined {
  const lock = safeJson<DreamLock | undefined>(pathsFor(memoryDir).lockFile, undefined);
  if (!lock || typeof lock.pid !== "number"
      || typeof lock.startedAt !== "string"
      || typeof lock.runId !== "string") return undefined;
  return lock;
}

function isStaleLock(lock: DreamLock, maxLockAgeMs: number): boolean {
  const age = Date.now() - new Date(lock.startedAt).getTime();
  if (age > maxLockAgeMs) return true;
  if (!isLikelyPiProcess(lock.pid)) return true;
  // If boot identifier disagrees, the PID is from a different boot session.
  if (typeof lock.bootIso === "string") {
    const driftMs = Math.abs(
      new Date(lock.bootIso).getTime() - new Date(bootIso()).getTime(),
    );
    if (driftMs > 60_000) return true;
  }
  return false;
}

function acquireLock(
  memoryDir: string,
  runId: string,
  maxLockAgeMs: number,
): { ok: true } | { ok: false; reason: string } {
  const p = pathsFor(memoryDir);
  fs.mkdirSync(memoryDir, { recursive: true });
  const existing = getLock(memoryDir);
  if (existing) {
    if (isStaleLock(existing, maxLockAgeMs)) {
      try { fs.rmSync(p.lockFile, { force: true }); } catch { /* race */ }
    } else {
      return {
        ok: false,
        reason: `dream already running (pid ${existing.pid}, run ${existing.runId})`,
      };
    }
  }
  try {
    // O_EXCL on the lock file is the actual atomicity primitive — keep it raw.
    const fd = fs.openSync(p.lockFile, "wx");
    try {
      const payload: DreamLock = {
        pid: process.pid,
        startedAt: nowIso(),
        runId,
        bootIso: bootIso(),
      };
      fs.writeFileSync(fd, JSON.stringify(payload, null, 2));
    } finally {
      fs.closeSync(fd);
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

function releaseLock(memoryDir: string, runId: string): void {
  const p = pathsFor(memoryDir);
  const lock = getLock(memoryDir);
  if (!lock || lock.runId === runId) {
    try { fs.rmSync(p.lockFile, { force: true }); } catch { /* nothing to release */ }
  }
}

// =============================================================================
// Error log + tasks state
// =============================================================================
function appendError(memoryDir: string, runId: string, error: unknown): void {
  const p = pathsFor(memoryDir);
  fs.mkdirSync(memoryDir, { recursive: true });
  // T1-07: rotate at 1 MB.
  try {
    const st = fs.statSync(p.errorLog);
    if (st.size > ERROR_LOG_ROTATE_BYTES) {
      try { fs.rmSync(p.errorLog + ".1", { force: true }); } catch { /* missing */ }
      try { fs.renameSync(p.errorLog, p.errorLog + ".1"); } catch { /* race */ }
    }
  } catch { /* file does not exist yet */ }
  const message = error instanceof Error
    ? `${error.message}\n${error.stack ?? ""}`
    : String(error);
  fs.appendFileSync(p.errorLog, `[${nowIso()}] ${runId}\n${message}\n\n`, "utf8");
}

function loadTasks(memoryDir: string): DreamTask[] {
  return safeJson<DreamTask[]>(pathsFor(memoryDir).tasksFile, []);
}

function saveTask(memoryDir: string, task: DreamTask): void {
  const tasks = loadTasks(memoryDir).filter((t) => t.id !== task.id).slice(-49);
  tasks.push(task);
  writeJsonAtomic(pathsFor(memoryDir).tasksFile, tasks);
}

// =============================================================================
// Session scanning
// =============================================================================
function sessionRootFromCwd(cwd: string): string {
  // Matches pi's getDefaultSessionDir() encoding character-for-character. Verified
  // against dist/core/session-manager.js on 2026-05-09.
  const safePath = `--${cwd.replace(/^[\\/]/, "").replace(/[\\/:]/g, "-")}--`;
  return path.join(piSessionsDir(), safePath);
}

function listSessionFiles(cwd: string): string[] {
  const dir = sessionRootFromCwd(cwd);
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => path.join(dir, f));
  } catch {
    return [];
  }
}

function extractSessionId(firstLine: string, fallback: string): string {
  try {
    const header = JSON.parse(firstLine);
    return typeof header.id === "string" ? header.id : fallback;
  } catch {
    return fallback;
  }
}

// T0-03 + T1-06: byte-bound the read, tail-read for recent activity, fd safety.
function grepSession(
  file: string,
  sinceMs: number,
  maxGrepBytes: number,
): SessionCandidate | undefined {
  let stat: fs.Stats;
  try { stat = fs.statSync(file); }
  catch { return undefined; }
  if (stat.mtimeMs <= sinceMs) return undefined;

  const maxMatches = 20;
  const matchedLines: string[] = [];
  let firstLine = "";
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(64 * 1024);

    // 1) Read the header from the start so we can extract session.id.
    {
      const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
      if (bytes > 0) {
        const headerSlice = buf.toString("utf8", 0, bytes);
        const nl = headerSlice.indexOf("\n");
        firstLine = nl >= 0 ? headerSlice.slice(0, nl) : headerSlice;
      }
    }

    // 2) Tail-read up to maxGrepBytes from the end. Memory-relevant content
    //    accumulates in recent activity; scanning a multi-GB session from the
    //    front is gratuitous and was the actual hot-path bug.
    const start = Math.max(0, stat.size - maxGrepBytes);
    let pos = start;
    let carry = "";
    while (matchedLines.length < maxMatches && pos < stat.size) {
      const want = Math.min(buf.length, stat.size - pos);
      const bytes = fs.readSync(fd, buf, 0, want, pos);
      if (bytes <= 0) break;
      pos += bytes;
      const parts = (carry + buf.toString("utf8", 0, bytes)).split("\n");
      carry = parts.pop() ?? "";
      for (const line of parts) {
        if (TERM_RE.test(line)) {
          matchedLines.push(line.slice(0, 1000));
          if (matchedLines.length >= maxMatches) break;
        }
      }
    }
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* already closed */ }
    }
  }

  const id = extractSessionId(firstLine, path.basename(file));
  return { id, file, mtimeMs: stat.mtimeMs, matchedLines };
}

function collectRecentSessions(
  cwd: string,
  state: DreamState,
  settings: DreamSettings,
): SessionCandidate[] {
  const sinceMs = state.lastConsolidationAt
    ? new Date(state.lastConsolidationAt).getTime()
    : 0;
  return listSessionFiles(cwd)
    .map((file) => grepSession(file, sinceMs, settings.maxGrepBytes))
    .filter((s): s is SessionCandidate => Boolean(s))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, settings.maxSessionsPerRun);
}

// =============================================================================
// Topics + memory limits
// =============================================================================
function readTopics(
  memoryDir: string,
  perFile: number,
  total: number,
): Record<string, string> {
  const p = pathsFor(memoryDir);
  const topics: Record<string, string> = {};
  let used = 0;
  let names: string[];
  try { names = fs.readdirSync(p.topicsDir).sort(); }
  catch { return topics; }
  for (const file of names) {
    if (!file.endsWith(".md")) continue;
    if (used >= total) break;
    try {
      const full = path.join(p.topicsDir, file);
      const content = fs.readFileSync(full, "utf8");
      const room = total - used;
      const slice = content.slice(0, Math.min(perFile, room));
      if (slice.length === 0) continue;
      topics[file] = slice;
      used += slice.length;
    } catch { /* skip */ }
  }
  return topics;
}

// T1-03: hard byte cap regardless of line count. No 20-line floor.
function enforceMemoryLimits(
  memoryMd: string,
  maxBytes: number,
  maxLines: number,
): string {
  let text = memoryMd.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  if (lines.length > maxLines) text = lines.slice(0, maxLines).join("\n");
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    const buf = Buffer.from(text, "utf8").subarray(0, maxBytes);
    let truncated = buf.toString("utf8");
    const lastNewline = truncated.lastIndexOf("\n");
    if (lastNewline > 0) truncated = truncated.slice(0, lastNewline);
    text = truncated + `\n\n[memory truncated to ${Math.round(maxBytes / 1024)} KB]\n`;
  }
  return text.trimEnd() + "\n";
}

function validateMemoryPath(memoryDir: string, fileName: string): string {
  const p = pathsFor(memoryDir);
  if (fileName === "MEMORY.md") return p.memoryFile;
  if (!/^[A-Za-z0-9._-]+\.md$/.test(fileName)) {
    throw new Error(`invalid topic filename: ${fileName}`);
  }
  if (fileName.startsWith(".")) {
    throw new Error(`topic filename may not start with a dot: ${fileName}`);
  }
  const full = path.resolve(p.topicsDir, fileName);
  const root = path.resolve(p.topicsDir) + path.sep;
  if (!full.startsWith(root)) {
    throw new Error(`invalid topic path: ${fileName}`);
  }
  return full;
}

function memoryTripwire(content: string): { ok: true } | { ok: false; reason: string } {
  for (const pat of MEMORY_TRIPWIRE_PATTERNS) {
    if (pat.test(content)) return { ok: false, reason: `tripwire matched ${pat.source}` };
  }
  return { ok: true };
}

// T1-04: balanced-brace scanner; finds the first complete top-level JSON
// object even when surrounded by chatter. Greedy /\{[\s\S]*\}/ would match
// across multiple objects and fail to parse.
function findFirstJsonObject(text: string): string | undefined {
  let depth = 0;
  let start = -1;
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escape) { escape = false; continue; }
      if (c === "\\") { escape = true; continue; }
      if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; continue; }
    if (c === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0 && start >= 0) return text.slice(start, i + 1);
    }
  }
  return undefined;
}

function parseJsonObject(text: string): any {
  const trimmed = text.trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  try { return JSON.parse(trimmed); }
  catch {
    const obj = findFirstJsonObject(trimmed);
    if (obj) {
      try { return JSON.parse(obj); }
      catch { /* fall through */ }
    }
    throw new Error("dream subagent did not return JSON");
  }
}

// =============================================================================
// Pi invocation + subagent runner
// =============================================================================
function getPiInvocation(args: string[], settings: DreamSettings): { command: string; args: string[] } {
  // T1-01: explicit override wins.
  if (settings.piBinary) return { command: settings.piBinary, args };

  const currentScript = process.argv[1];

  // Bun-bundled binary: re-running ourselves means going through pi on PATH.
  if (currentScript?.startsWith("/$bunfs/")) return { command: "pi", args };

  // Node + cli.js script (npm/pnpm/local install): re-run via the same node.
  if (currentScript && fs.existsSync(currentScript) && currentScript.endsWith(".js")) {
    return { command: process.execPath, args: [currentScript, ...args] };
  }

  return { command: "pi", args };
}

function modelRef(ctx: AnyCtx): { ref?: string; provider?: string } {
  const model = ctx.model;
  if (!model) return {};
  const provider = (model as { provider?: string }).provider;
  const id = (model as { id?: string }).id;
  if (!provider || !id) return { provider };
  return { ref: `${provider}/${id}`, provider };
}

// T0-05: build a tightly filtered subagent env. Provider keys for the active
// model only; AWS/SSH/GitHub/etc never leak.
function buildSubagentEnv(provider: string | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of ESSENTIAL_ENV_KEYS) {
    const v = process.env[k];
    if (typeof v === "string") env[k] = v;
  }
  const providerKeys = provider ? PROVIDER_ENV_KEYS[provider] ?? [] : [];
  for (const k of providerKeys) {
    const v = process.env[k];
    if (typeof v === "string") env[k] = v;
  }
  return env;
}

interface SubagentResult { stdout: string; stderr: string; }

async function runDreamSubagent(
  ctx: AnyCtx,
  prompt: string,
  settings: DreamSettings,
  signal: AbortSignal | undefined,
): Promise<SubagentResult> {
  const args = ["--mode", "json", "-p", "--no-session", "--no-tools", "--no-extensions"];
  const { ref, provider } = modelRef(ctx);
  if (ref) args.push("--model", ref);
  const invocation = getPiInvocation(args, settings);

  // T0-01: real subagent timeout. We compose two abort signals (parent
  // ctx.signal + our timeout) into one that drives spawn's signal option.
  const ac = new AbortController();
  let timedOut = false;
  let userAborted = false;

  const onParentAbort = () => {
    userAborted = true;
    ac.abort();
  };
  if (signal) {
    if (signal.aborted) onParentAbort();
    else signal.addEventListener("abort", onParentAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, settings.subagentTimeoutMs);
  // Don't keep the event loop alive just to time out.
  if (typeof timer.unref === "function") timer.unref();

  return await new Promise<SubagentResult>((resolve, reject) => {
    let proc: ReturnType<typeof spawn>;
    try {
      proc = spawn(invocation.command, invocation.args, {
        cwd: ctx.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: buildSubagentEnv(provider),
        signal: ac.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onParentAbort);
      return reject(err);
    }

    let stdout = "";
    let stderr = "";

    proc.stdout?.on("data", (d) => { stdout += d.toString(); });
    proc.stderr?.on("data", (d) => { stderr += d.toString(); });

    proc.on("error", (err) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onParentAbort);
      const e = err as NodeJS.ErrnoException;
      if (e.name === "AbortError") {
        if (timedOut) return reject(new Error(`dream subagent timed out after ${settings.subagentTimeoutMs}ms`));
        if (userAborted) return reject(new Error("dream subagent aborted by user"));
        return reject(new Error("dream subagent aborted"));
      }
      if (e.code === "ENOENT") {
        return reject(new Error(
          `pi binary not found at "${invocation.command}". `
          + `Set dream.piBinary in .pi/settings.json to an absolute path.`,
        ));
      }
      reject(err);
    });

    proc.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onParentAbort);
      if (timedOut) return reject(new Error(`dream subagent timed out after ${settings.subagentTimeoutMs}ms`));
      if (userAborted) return reject(new Error("dream subagent aborted by user"));
      if (code !== 0) return reject(new Error(stderr.trim() || `dream subagent exited ${code}`));
      // T1-02: surface stderr even on success — caller decides what to do.
      resolve({ stdout, stderr });
    });

    // T1-05: write prompt FIRST, then we are done with stdin. The abort path
    // is wired through spawn.signal, not through a manual SIGTERM listener
    // that would race against this write.
    try {
      proc.stdin?.end(prompt);
    } catch (err) {
      // Race: process was killed between spawn and write. The error/close
      // handler already wired above will resolve/reject; nothing to do here.
    }
  });
}

function extractFinalText(jsonStdout: string): string {
  let finalText = "";
  for (const line of jsonStdout.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event.type === "message_end" && event.message?.role === "assistant") {
        for (const part of event.message.content ?? []) {
          if (part?.type === "text" && typeof part.text === "string") finalText += part.text;
        }
      }
    } catch { /* skip non-JSON / partial lines */ }
  }
  return finalText.trim() || jsonStdout.trim();
}

function buildPrompt(
  memoryMd: string,
  topics: Record<string, string>,
  sessions: SessionCandidate[],
  settings: DreamSettings,
): string {
  const sessionSnippets = sessions.map((s) => ({
    id: s.id,
    modifiedAt: new Date(s.mtimeMs).toISOString(),
    matches: s.matchedLines,
  }));
  return `You are the pi dream memory-consolidation subagent. Today is ${new Date().toISOString().slice(0, 10)}.

Hard rules:
- Consolidate only long-lived user/project memory.
- Remove stale or contradictory entries.
- Convert relative dates to absolute ISO dates when possible.
- You cannot modify files. The parent extension will write only inside the memory directory.
- Return one or more <file> blocks. No other output.

Each <file> block must contain valid YAML frontmatter followed by the fact text:

<file path="fact-name.md">
---
id: <unique-id>
type: preference|decision|todo|context
created: <ISO date>
updated: <ISO date>
source_sessions: ["<session-id>"]
confidence: <0.0-1.0>
reviewed_at: <ISO date>
---
Fact text here.
</file>

Current MEMORY.md:
${memoryMd}

Current topic files JSON:
${JSON.stringify(topics)}

Narrow recent transcript grep/search matches JSON:
${JSON.stringify(sessionSnippets)}
`;
}

function escapeXmlAttr(s: string): string {
  return s.replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const buf = Buffer.from(text, "utf8").subarray(0, maxBytes);
  let truncated = buf.toString("utf8");
  // Avoid ending with a partial replacement character when truncating bytes.
  truncated = truncated.replace(/\uFFFD$/u, "");
  return `${truncated}\n[truncated]`;
}

function selectRelevantFacts(query: string, dir: string, k: number): MemoryFact[] {
  const allFacts: MemoryFact[] = [];
  let names: string[];
  try { names = readdirSync(dir); }
  catch { return []; }
  for (const fileName of names.filter((f) => f.endsWith(".md") && f !== "MEMORY.md")) {
    try {
      const fact = parseFactFile(readFileSync(join(dir, fileName), "utf8"));
      if (fact) allFacts.push(fact);
    } catch { /* skip unreadable or unparseable files */ }
  }
  return topK(query, allFacts, k);
}

function buildMemoryInjectionBlock(
  memoryMd: string,
  settings: DreamSettings,
  query: string,
): { block: string; topicNames: string[] } {
  const facts = selectRelevantFacts(query, settings.memoryDir, settings.injectTopicsK ?? 5);
  const topicNames: string[] = [];
  let block = `<pi-memory>\n${memoryMd.trim()}\n</pi-memory>`;
  for (const fact of facts) {
    const serialized = serializeFact(fact).trim();
    if (!serialized) continue;
    const name = `${fact.id}.md`;
    topicNames.push(name);
    block += `\n\n<pi-topic name="${escapeXmlAttr(name)}">\n${serialized}\n</pi-topic>`;
  }
  return {
    block: truncateUtf8(block, settings.injectMaxBytes),
    topicNames,
  };
}

// =============================================================================
// Eligibility (with cheap-first early-exit + 60s cache)
// =============================================================================
interface Eligibility {
  ok: boolean;
  reasons: string[];
  state: DreamState;
  sessions: SessionCandidate[];
}

const eligibilityCache = new Map<string, { result: Eligibility; at: number }>();

function invalidateEligibilityCache(cwd: string): void {
  eligibilityCache.delete(cwd);
}

// T0-02 part 1: cheap early-exit reasons; never touches session files.
function eligibilityCheap(
  cwd: string,
  settings: DreamSettings,
): { reasons: string[]; state: DreamState } {
  ensureMemory(settings.memoryDir);
  const state = safeJson<DreamState>(pathsFor(settings.memoryDir).stateFile, {});
  const reasons: string[] = [];
  if (!settings.autoMemory) reasons.push("auto memory disabled");
  if (!settings.autoDream) reasons.push("auto dream disabled");
  if (process.env.PI_REMOTE === "1" || process.env.SSH_CONNECTION) {
    reasons.push("remote mode detected");
  }
  if (process.env.PI_CRITICAL_GOAL_CONTINUATION === "1") {
    reasons.push("critical goal continuation active");
  }
  const last = state.lastConsolidationAt
    ? new Date(state.lastConsolidationAt).getTime()
    : 0;
  if (last && Date.now() - last < settings.minIntervalMs) {
    reasons.push("last consolidation is newer than minIntervalMs");
  }
  const lock = getLock(settings.memoryDir);
  if (lock && !isStaleLock(lock, settings.maxLockAgeMs)) {
    reasons.push(`dream lock held by pid ${lock.pid}`);
  }
  return { reasons, state };
}

function eligibility(cwd: string, settings: DreamSettings): Eligibility {
  const cached = eligibilityCache.get(cwd);
  if (cached && Date.now() - cached.at < ELIGIBILITY_CACHE_MS) return cached.result;

  const cheap = eligibilityCheap(cwd, settings);
  let sessions: SessionCandidate[] = [];
  const reasons = [...cheap.reasons];
  // T0-02 part 2: only do the expensive scan when nothing cheap blocks us.
  if (reasons.length === 0) {
    sessions = collectRecentSessions(cwd, cheap.state, settings);
    if (sessions.length < settings.minTouchedSessions) {
      reasons.push(`only ${sessions.length}/${settings.minTouchedSessions} touched sessions since last consolidation`);
    }
  }
  const result: Eligibility = {
    ok: reasons.length === 0,
    reasons,
    state: cheap.state,
    sessions,
  };
  eligibilityCache.set(cwd, { result, at: Date.now() });
  return result;
}

// =============================================================================
// Eviction helper
// =============================================================================
function runEviction(dir: string, policy: { maxTopics: number; maxTotalBytes: number }): void {
  let names: string[];
  try { names = readdirSync(dir); }
  catch { return; }
  const infos: FactFileInfo[] = names
    .filter((n) => n.endsWith(".md") && n !== "MEMORY.md")
    .map((name) => {
      const stat = statSync(join(dir, name));
      return { name, mtime: stat.mtimeMs, bytes: stat.size };
    });
  for (const victim of selectEvictionVictims(infos, policy)) {
    try { unlinkSync(join(dir, victim)); } catch { /* already gone */ }
  }
}

// =============================================================================
// runDream
// =============================================================================
async function runDream(
  ctx: AnyCtx,
  options: { dryRun?: boolean; manual?: boolean; signal?: AbortSignal },
): Promise<DreamTask> {
  const settings = getDreamSettings(ctx.cwd);
  ensureMemory(settings.memoryDir);
  const p = pathsFor(settings.memoryDir);
  const state = safeJson<DreamState>(p.stateFile, {});
  const sessions = collectRecentSessions(ctx.cwd, state, settings);

  const runId = `dream-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
  const task: DreamTask = {
    id: runId,
    runId,
    status: "running",
    sessionsReviewing: sessions.map((s) => s.id),
    filesTouched: [],
    summary: options.dryRun ? "Dry run started" : "Dream started",
    startedAt: nowIso(),
    dryRun: options.dryRun,
  };

  const lock = acquireLock(settings.memoryDir, runId, settings.maxLockAgeMs);
  if (!lock.ok) {
    task.status = "failed";
    task.finishedAt = nowIso();
    task.error = "another pi process holds the dream lock";
    task.summary = "another pi process holds the dream lock";
    saveTask(settings.memoryDir, task);
    throw new Error(lock.reason);
  }

  saveTask(settings.memoryDir, task);
  invalidateEligibilityCache(ctx.cwd);

  try {
    const memoryMd = fs.readFileSync(p.memoryFile, "utf8");
    const topics = readTopics(
      settings.memoryDir,
      settings.maxTopicBytesEach,
      settings.maxTopicBytesTotal,
    );
    const prompt = buildPrompt(memoryMd, topics, sessions, settings);

    // T3.5: dry-run no longer exits here — the subagent always runs so the
    // diff reflects what would actually be written.
    const sub = await runDreamSubagent(ctx, prompt, settings, options.signal);
    if (sub.stderr.trim()) {
      // T1-02: not fatal on success — but record it so the user can spot
      // provider warnings, retry chatter, key-expiry notices, etc.
      task.stderrNote = sub.stderr.trim().slice(0, 4000);
      appendError(settings.memoryDir, runId,
        new Error(`dream subagent exited 0 with stderr:\n${sub.stderr.trim()}`));
    }

    const finalText = extractFinalText(sub.stdout);

    // T3.2: validate the subagent's <file> block output.
    const validation = validateDreamOutput(finalText);
    if (!validation.ok) {
      task.status = "failed";
      task.finishedAt = nowIso();
      task.error = `validation failed: ${validation.reason}`;
      task.summary = task.error;
      saveTask(settings.memoryDir, task);
      return task;
    }

    // T3.5: for dry-run, emit a diff and return without writing anything.
    if (options.dryRun) {
      const diff: string[] = [];
      for (const { path: filePath, fact } of validation.facts) {
        const target = join(settings.memoryDir, filePath);
        const before = existsSync(target) ? readFileSync(target, "utf8") : "(new file)";
        const after = serializeFact(fact);
        diff.push(`--- ${filePath} (current)\n${before}\n+++ ${filePath} (proposed)\n${after}\n`);
      }
      task.status = "completed";
      task.finishedAt = nowIso();
      task.summary = diff.join("\n---\n");
      task.dryRun = true;
      saveTask(settings.memoryDir, task);
      return task;
    }

    // T3.2 / real run: write the validated fact files.
    for (const { path: filePath, fact } of validation.facts) {
      const content = serializeFact(fact);
      const tripwire = memoryTripwire(content);
      if (!tripwire.ok) {
        appendError(settings.memoryDir, runId,
          new Error(`fact ${filePath} rejected: ${tripwire.reason}`));
        continue;
      }
      const full = validateMemoryPath(settings.memoryDir, filePath);
      writeAtomic(full, content + "\n");
      task.filesTouched.push(full);
    }

    // T3.6: evict oldest fact files when over the topic-count or byte cap.
    runEviction(settings.memoryDir, {
      maxTopics: settings.maxTopics ?? 20,
      maxTotalBytes: settings.maxMemoryBytes ?? 512 * 1024,
    });

    task.status = "completed";
    task.finishedAt = nowIso();
    task.summary = `Reviewed ${sessions.length} sessions; wrote ${task.filesTouched.length} fact file(s).`;
    saveTask(settings.memoryDir, task);
    writeJsonAtomic(p.stateFile, {
      ...state,
      lastConsolidationAt: task.finishedAt,
      lastSessionIds: sessions.map((s) => s.id),
      lastRunId: runId,
      lastSummary: task.summary,
      lastError: undefined,
    } satisfies DreamState);
    invalidateEligibilityCache(ctx.cwd);
    return task;
  } catch (error) {
    task.status = options.signal?.aborted ? "killed" : "failed";
    task.finishedAt = nowIso();
    task.error = error instanceof Error ? error.message : String(error);
    task.summary = `Dream ${task.status}: ${task.error}`;
    saveTask(settings.memoryDir, task);
    appendError(settings.memoryDir, runId, error);
    writeJsonAtomic(p.stateFile, { ...state, lastError: task.error });
    invalidateEligibilityCache(ctx.cwd);
    throw error;
  } finally {
    releaseLock(settings.memoryDir, runId);
  }
}

// =============================================================================
// Snapshot + UI
// =============================================================================
function getDreamSnapshot(cwd: string) {
  const settings = getDreamSettings(cwd);
  ensureMemory(settings.memoryDir);
  const p = pathsFor(settings.memoryDir);
  const state = safeJson<DreamState>(p.stateFile, {});
  const tasks = loadTasks(settings.memoryDir);
  const lastTask = tasks[tasks.length - 1];
  const lock = getLock(settings.memoryDir);
  const e = eligibility(cwd, settings);
  return { settings, state, tasks, lastTask, lock, eligibility: e };
}

function formatStatus(cwd: string): string {
  const { settings, state, lastTask, lock, eligibility: e } = getDreamSnapshot(cwd);
  return [
    `memoryDir: ${settings.memoryDir}`,
    `autoMemory: ${settings.autoMemory}`,
    `autoDream: ${settings.autoDream}`,
    `autoInject: ${settings.autoInject}`,
    `injectMode: ${settings.injectMode}`,
    `lastConsolidationAt: ${state.lastConsolidationAt ?? "never"}`,
    `lastSummary: ${state.lastSummary ?? ""}`,
    `lastError: ${state.lastError ?? ""}`,
    `eligibleNow: ${e.ok}`,
    `eligibilityReasons: ${e.reasons.join("; ") || "none"}`,
    `recentTouchedSessions: ${e.sessions.length}`,
    `lock: ${lock ? `${lock.runId} pid=${lock.pid} stale=${isStaleLock(lock, settings.maxLockAgeMs)}` : "none"}`,
    `lastTask: ${lastTask ? `${lastTask.status} ${lastTask.startedAt} ${lastTask.summary}` : "none"}`,
  ].join("\n");
}

function updateDreamUi(ctx: AnyCtx): void {
  if (!ctx.hasUI) return;
  const { lastTask, eligibility: e } = getDreamSnapshot(ctx.cwd);
  if (lastTask) ctx.ui.setStatus(EXT, `dream: ${lastTask.status}`);
  else ctx.ui.setStatus(EXT, e.ok ? "dream: eligible" : "dream: idle");
  const lines = [
    lastTask ? `DreamTask ${lastTask.status}: ${lastTask.summary}` : "DreamTask: none",
    `eligible: ${e.ok}${e.ok ? "" : ` (${e.reasons[0] ?? "not eligible"})`}`,
  ];
  ctx.ui.setWidget(EXT, lines, { placement: "belowEditor" });
}

// T1-10: write a single key into the project settings.json atomically.
function setProjectSetting(cwd: string, dotted: string, value: unknown): void {
  const file = path.join(cwd, ".pi", "settings.json");
  const obj = readJsonIfObject(file);
  const parts = dotted.split(".");
  let cursor: any = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (!cursor[k] || typeof cursor[k] !== "object") cursor[k] = {};
    cursor = cursor[k];
  }
  cursor[parts[parts.length - 1]] = value;
  writeJsonAtomic(file, obj);
}

// T3-01: typed status colors. Compile-time guarantee that every status maps to
// a real palette color; no `as any` cast.
const STATUS_COLORS = {
  running:   "warning",
  completed: "success",
  failed:    "error",
  killed:    "error",
} as const satisfies Record<DreamTaskStatus, "success" | "warning" | "error" | "info" | "muted" | "dim">;

// =============================================================================
// Tool schemas (module-level, created once)
// =============================================================================
const MemorySearchInput = Type.Object({
  query: Type.String({ minLength: 1, maxLength: 280 }),
  k: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
});

const MemoryProposeInput = Type.Object({
  type: StringEnum(["preference", "decision", "todo", "context"] as const),
  text: Type.String({ minLength: 4, maxLength: 800 }),
  confidence: Type.Number({ minimum: 0, maximum: 1 }),
});

// =============================================================================
// Default export
// =============================================================================
const lastInjectedHash = new Map<string, string>();

export default function (pi: ExtensionAPI) {
  let autoRunning = false;
  let dreamController: AbortController | undefined;

  // T3.10: draft registry for memory_propose — TTL 30 min.
  const drafts = createDraftRegistry({ ttlMs: 30 * 60_000 });

  pi.registerMessageRenderer(EXT, (message, _options, theme) => {
    const task = message.details as DreamTask | undefined;
    const status: DreamTaskStatus = task?.status ?? "completed";
    const color = STATUS_COLORS[status];
    let text = `${theme.fg(color, `DreamTask ${status}`)} ${message.content}`;
    if (task?.filesTouched?.length) {
      text += `\n${theme.fg("muted", `files: ${task.filesTouched.join(", ")}`)}`;
    }
    if (task?.sessionsReviewing?.length) {
      text += `\n${theme.fg("dim", `sessions reviewed: ${task.sessionsReviewing.length}`)}`;
    }
    return new Text(text, 0, 0);
  });

  pi.registerMessageRenderer(`${EXT}-memory`, (message, options, theme) => {
    const details = message.details as { bytes?: number; topics?: string[] } | undefined;
    const bytes = details?.bytes ?? Buffer.byteLength(String(message.content ?? ""), "utf8");
    const topics = details?.topics?.length ? ` + ${details.topics.length} topics` : "";
    let text = theme.fg("accent", `📚 dream memory injected: ${Math.round(bytes / 1024)}KB${topics}`);
    if (options.expanded) text += `\n${theme.fg("dim", String(message.content ?? ""))}`;
    return new Text(text, 0, 0);
  });

  // T3.10: memory_search tool — LLM can retrieve relevant facts.
  pi.registerTool({
    name: "memory_search",
    label: "Memory search",
    description: "Search the dream memory store for facts relevant to a query.",
    promptSnippet: "Retrieve previously-stored facts about the user's preferences, decisions, or context.",
    promptGuidelines: ["Use memory_search when prior preferences or decisions might change your approach."],
    parameters: MemorySearchInput,
    async execute(_callId, params, _signal, _update, ctx) {
      const settings = getDreamSettings(ctx.cwd);
      const facts = selectRelevantFacts(params.query, settings.memoryDir, params.k ?? 5);
      return {
        content: [{ type: "text", text: facts.length ? facts.map(serializeFact).join("\n\n") : "(no matches)" }],
        details: { facts },
      };
    },
  });

  // T3.10: memory_propose tool — LLM proposes a fact; user must accept via /dream accept <token>.
  pi.registerTool({
    name: "memory_propose",
    label: "Propose memory fact",
    description: "Propose adding a fact to the memory store. The user must accept it explicitly; this tool does NOT write.",
    promptSnippet: "Propose a user preference, decision, or context note for persistence.",
    promptGuidelines: ["Use memory_propose for explicit, user-confirmed facts only. Never speculate."],
    parameters: MemoryProposeInput,
    async execute(_callId, params, _signal, _update, ctx) {
      const token = drafts.propose({ kind: "memory-add", payload: params });
      ctx.ui.notify(
        `dream: proposed ${params.type} fact (token ${token}). Run "/dream accept ${token}" to commit.`,
        "info",
      );
      return {
        content: [{ type: "text", text: `Draft token: ${token}. Awaiting user ratify.` }],
        details: { token, draft: params },
      };
    },
  });

  pi.registerCommand("dream", {
    description: "Memory consolidation: /dream [dry-run|status|repair-lock|on|off|inject-on|inject-off|cancel|accept <token>|reject <token>]",
    getArgumentCompletions(prefix: string) {
      return ["dry-run", "status", "repair-lock", "on", "off", "inject-on", "inject-off", "cancel", "accept", "reject"]
        .filter((v) => v.startsWith(prefix))
        .map((v) => ({ value: v, label: v }));
    },
    handler: async (args, ctx) => {
      const sub = args.trim();
      const settings = getDreamSettings(ctx.cwd);
      ensureMemory(settings.memoryDir);

      // T3-07: explicit branches; no fallthrough.
      if (sub === "status") {
        updateDreamUi(ctx);
        ctx.ui.notify(formatStatus(ctx.cwd), "info");
        return;
      }
      if (sub === "repair-lock") {
        const lock = getLock(settings.memoryDir);
        if (!lock) ctx.ui.notify("No dream lock present.", "info");
        else if (isStaleLock(lock, settings.maxLockAgeMs)) {
          try { fs.rmSync(pathsFor(settings.memoryDir).lockFile, { force: true }); }
          catch { /* race */ }
          ctx.ui.notify(`Removed stale dream lock ${lock.runId}.`, "info");
        } else {
          ctx.ui.notify(`Dream lock is active: ${lock.runId} pid=${lock.pid}.`, "warning");
        }
        invalidateEligibilityCache(ctx.cwd);
        updateDreamUi(ctx);
        return;
      }
      if (sub === "off" || sub === "pause") {
        // T1-10: user-facing on/off without hand-editing settings.json.
        setProjectSetting(ctx.cwd, "dream.auto", false);
        invalidateEligibilityCache(ctx.cwd);
        ctx.ui.notify("Auto-dream disabled for this project.", "info");
        updateDreamUi(ctx);
        return;
      }
      if (sub === "on" || sub === "resume") {
        setProjectSetting(ctx.cwd, "dream.auto", true);
        setProjectSetting(ctx.cwd, "dream.autoInject", true);
        lastInjectedHash.delete(ctx.cwd);
        invalidateEligibilityCache(ctx.cwd);
        ctx.ui.notify("Auto-dream and Dream memory injection enabled for this project.", "info");
        updateDreamUi(ctx);
        return;
      }
      if (sub === "inject-off") {
        setProjectSetting(ctx.cwd, "dream.autoInject", false);
        lastInjectedHash.delete(ctx.cwd);
        ctx.ui.notify("Dream memory injection disabled for this project.", "info");
        updateDreamUi(ctx);
        return;
      }
      if (sub === "inject-on") {
        setProjectSetting(ctx.cwd, "dream.autoInject", true);
        lastInjectedHash.delete(ctx.cwd);
        ctx.ui.notify("Dream memory injection enabled for this project.", "info");
        updateDreamUi(ctx);
        return;
      }
      if (sub === "cancel") {
        if (dreamController) {
          dreamController.abort();
          ctx.ui.notify("Dream cancellation requested.", "info");
        } else {
          ctx.ui.notify("No dream is currently running.", "info");
        }
        return;
      }
      // T3.10: accept / reject draft tokens from memory_propose.
      const acceptMatch = sub.match(/^accept\s+(\S+)$/);
      if (acceptMatch) {
        const d = drafts.ratify<{ type: FactType; text: string; confidence: number }>(acceptMatch[1]);
        if (!d) { ctx.ui.notify("Unknown or expired draft token.", "error"); return; }
        const id = `fact-${Date.now().toString(36)}`;
        const now = new Date().toISOString();
        const fact: MemoryFact = {
          id,
          type: d.payload.type,
          created: now,
          updated: now,
          source_sessions: [ctx.sessionManager.getSessionId()],
          confidence: d.payload.confidence,
          reviewed_at: now,
          text: d.payload.text,
        };
        writeAtomic(join(settings.memoryDir, `${id}.md`), serializeFact(fact) + "\n");
        ctx.ui.notify(`Memory fact ${id} committed.`, "info");
        return;
      }

      const rejectMatch = sub.match(/^reject\s+(\S+)$/);
      if (rejectMatch) {
        drafts.reject(rejectMatch[1]);
        ctx.ui.notify("Draft rejected.", "info");
        return;
      }

      if (sub !== "" && sub !== "dry-run") {
        ctx.ui.notify(
          "Usage: /dream [dry-run|status|repair-lock|on|off|inject-on|inject-off|cancel|accept <token>|reject <token>]",
          "warning",
        );
        return;
      }

      await ctx.waitForIdle();
      ctx.ui.setStatus(EXT, sub === "dry-run" ? "dream dry-run" : "dream running");
      const localController = new AbortController();
      dreamController = localController;
      try {
        const task = await runDream(ctx, {
          dryRun: sub === "dry-run",
          manual: true,
          signal: localController.signal,
        });
        const files = task.filesTouched.length
          ? `\nFiles touched:\n${task.filesTouched.join("\n")}`
          : "";
        pi.sendMessage(
          {
            customType: EXT,
            content: task.summary,
            display: true,
            details: task,
          },
          { deliverAs: "nextTurn" },
        );
        ctx.ui.notify(`${task.summary}${files}`, "info");
        updateDreamUi(ctx);
      } catch (error) {
        ctx.ui.notify(
          error instanceof Error ? error.message : String(error),
          "error",
        );
      } finally {
        if (dreamController === localController) dreamController = undefined;
        ctx.ui.setStatus(EXT, undefined);
      }
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    const settings = getDreamSettings(ctx.cwd);
    ensureMemory(settings.memoryDir);
    invalidateEligibilityCache(ctx.cwd);
    updateDreamUi(ctx);
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const settings = getDreamSettings(ctx.cwd);
    if (!settings.autoInject) return;

    ensureMemory(settings.memoryDir);
    const p = pathsFor(settings.memoryDir);
    let memoryMd = "";
    try { memoryMd = fs.readFileSync(p.memoryFile, "utf8"); }
    catch { return; }
    if (!memoryMd.trim()) return;

    // Read-time defense too: hand-edited MEMORY.md must not become an
    // instruction-smuggling channel just because the writer tripwire was bypassed.
    const trip = memoryTripwire(memoryMd);
    if (!trip.ok) {
      appendError(settings.memoryDir, `inject-${Date.now()}`,
        new Error(`memory inject blocked: ${trip.reason}`));
      return;
    }

    const query = (event as any).prompt ?? "";
    const { block, topicNames } = buildMemoryInjectionBlock(memoryMd, settings, query);
    const hash = sha1(block);

    if (settings.injectMode === "systemPrompt" && settings.injectModeCacheBustingAcknowledged) {
      // Pi resets to the base system prompt when a handler returns undefined,
      // so systemPrompt mode must attach every user prompt. This is opt-in
      // because mutable memory in the system prompt is cache-hostile.
      return { systemPrompt: `${event.systemPrompt}\n\n${block}` };
    }

    // customMessage mode (default): inject memory as a custom message that is
    // reconstructable on resume. The context filter (below) keeps only the most
    // recent dream-memory message, so earlier ones don't accumulate in the window.
    const branchHasHash = ctx.sessionManager.getBranch().some((entry: any) =>
      entry?.type === "custom"
      && entry?.customType === "dream-memory"
      && entry?.data?.details?.hash === hash
    );
    if (lastInjectedHash.get(ctx.cwd) === hash || branchHasHash) {
      lastInjectedHash.set(ctx.cwd, hash);
      return;
    }
    lastInjectedHash.set(ctx.cwd, hash);
    return {
      message: {
        customType: "dream-memory",
        content: `${UNTRUSTED_GUIDANCE}\n\n${wrapUntrusted(block, { source: "dream-memory" })}`,
        display: false,
        details: {
          hash,
          bytes: Buffer.byteLength(block, "utf8"),
          topics: topicNames,
          memoryFile: p.memoryFile,
        },
      },
    };
  });

  // T1-11: the dream's abort lifecycle is owned by THIS extension, not the
  // parent's per-turn ctx.signal (which extensions.md says is usually undefined
  // at agent_end). session_shutdown drives a graceful cancellation.
  pi.on("session_shutdown", () => {
    dreamController?.abort();
  });

  // T3-04: keep only the most recent dream-memory message in context so that
  // stale injections from earlier turns don't accumulate in the model's window.
  pi.on("context", async (event) => {
    const msgs = event.messages;
    let lastIdx = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === "custom" && (msgs[i] as any).customType === "dream-memory") {
        lastIdx = i;
        break;
      }
    }
    const filtered = msgs.filter(
      (_m, i) => !(msgs[i].role === "custom" && (msgs[i] as any).customType === "dream-memory" && i !== lastIdx),
    );
    return { messages: filtered };
  });

  pi.on("agent_end", async (_event, ctx) => {
    if (autoRunning || !ctx.isIdle() || ctx.hasPendingMessages()) return;
    const settings = getDreamSettings(ctx.cwd);

    // T0-02: cheap-first eligibility cuts 99% of agent_end events without
    // touching the disk. Then defer the rest off the hot path so the user's
    // UI returns immediately.
    const cheap = eligibilityCheap(ctx.cwd, settings);
    if (cheap.reasons.length > 0) return;

    // T2-07: claim the slot BEFORE any async work so a second agent_end
    // firing in the same tick can't double-enter.
    autoRunning = true;
    setImmediate(async () => {
      const localController = new AbortController();
      dreamController = localController;
      ctx.ui.setStatus(EXT, "dream auto running");
      try {
        const e = eligibility(ctx.cwd, settings);
        if (!e.ok) return;
        const task = await runDream(ctx, {
          manual: false,
          signal: localController.signal,
        });
        pi.sendMessage(
          {
            customType: EXT,
            content: task.summary,
            display: true,
            details: task,
          },
          { deliverAs: "nextTurn" },
        );
        updateDreamUi(ctx);
      } catch (error) {
        appendError(settings.memoryDir, `auto-${Date.now()}`, error);
        updateDreamUi(ctx);
      } finally {
        if (dreamController === localController) dreamController = undefined;
        autoRunning = false;
        ctx.ui.setStatus(EXT, undefined);
        updateDreamUi(ctx);
      }
    });
  });
}
