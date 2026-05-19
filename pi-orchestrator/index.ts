/**
 * pi-orchestrator: durable goal + structured task/process orchestration.
 *
 * Combines what was formerly two extensions (goal.ts + pi-tasks.ts). Single
 * module-level state means no globalThis bridge, no load-order race, and no
 * type-duplication risk. See bugs.md T1-13 / T1-14.
 */
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import {
  setMode as setOrchestratorMode,
  evaluateToolCall,
  currentMode,
} from "./mode-guard";
import { createDraftRegistry, getSharedTrace, publishOrchestratorMode } from "../_lib";
import { readDraftRegistry } from "../pi-drafts/registry-host";

// =============================================================================
// Constants
// =============================================================================
const STATE_TYPE = "pi-orchestrator-state-v1";
const ACTOR = "pi-main";
const DEFAULT_LEASE_SECONDS = 15 * 60;
const MAX_LEASE_SECONDS = 24 * 60 * 60;
const MAX_OBJECTIVE_CHARS = 12_000;
const MAX_PROCESS_OUTPUT_BYTES = 50 * 1024 * 1024;
const SNAPSHOT_THROTTLE = 25;
const SAFE_ENV_KEYS = [
  "PATH", "HOME", "USER", "LANG", "LC_ALL", "LC_CTYPE",
  "TZ", "TERM", "SHELL", "PWD", "TMPDIR", "LOGNAME",
];

// =============================================================================
// Types
// =============================================================================
type TaskStatus = "pending" | "in_progress" | "completed" | "deleted";
type ProcessStatus = "running" | "completed" | "failed" | "stopped" | "lost";
type EvidencePolicy = "required" | "exempt";
type DeletionReason = "duplicate" | "superseded" | "out_of_scope" | "cancelled";
type Json = Record<string, unknown>;

type TaskListRecord = {
  id: string;
  scope_type: "session" | "goal" | "project" | "team";
  scope_id: string;
  title: string;
  created_at: string;
  updated_at: string;
  version: number;
};

type TaskRecord = {
  id: string;
  task_list_id: string;
  seq: number;
  subject: string;
  description: string;
  active_form?: string;
  status: TaskStatus;
  owner?: string;
  lease_until?: string;
  priority: number;
  metadata: Json;
  evidence_policy: EvidencePolicy;
  deletion_reason?: DeletionReason;
  version: number;
  created_at: string;
  updated_at: string;
  started_at?: string;
  completed_at?: string;
  deleted_at?: string;
};

type TaskEvent = {
  id: string;
  task_id: string;
  event_type: string;
  actor: string;
  payload: Json;
  created_at: string;
};

type TaskEvidence = {
  id: string;
  task_id: string;
  evidence_type: string;
  summary: string;
  payload: Json;
  created_at: string;
};

type Dependency = {
  task_id: string;
  blocked_by_task_id: string;
  created_at: string;
};

type ProcessTask = {
  id: string;
  session_id: string;
  goal_id?: string;
  work_task_id?: string;
  command: string;
  cwd: string;
  status: ProcessStatus;
  pid?: number;
  exit_code?: number | null;
  output_file: string;
  output_bytes: number;
  output_truncated: boolean;
  started_at: string;
  finished_at?: string;
  last_seen_at: string;
  metadata: Json;
};

type Store = {
  lists: TaskListRecord[];
  tasks: TaskRecord[];
  dependencies: Dependency[];
  events: TaskEvent[];
  evidence: TaskEvidence[];
  processes: ProcessTask[];
};

type GoalStatus = "active" | "paused" | "abandoned" | "budget_limited" | "complete";
type ValidationCommandProof = string | {
  command: string;
  exitCode?: number;
  evidenceId?: string;
};

type CompletionProof = {
  goalId?: string;
  completedTasks?: string[];
  validationCommands?: ValidationCommandProof[];
  filesChanged?: string[];
  remainingKnownIssues?: string[];
  whyGoalIsDone?: string;
  criteria_checked?: string[];
  files_inspected?: string[];
  failed_checks?: string[];
  no_validation_justification?: string;
  why_complete?: string;
};

type GoalBudget = {
  maxContinuations: number;
  maxWallClockMs: number;
  maxCostUsd: number;
  checkpointEvery: number;
  startedAt: number;
  costAtStart: number;
};

const DEFAULT_GOAL_BUDGET: GoalBudget = {
  maxContinuations: 50,
  maxWallClockMs: 30 * 60_000,
  maxCostUsd: 5,
  checkpointEvery: 10,
  startedAt: 0,
  costAtStart: 0,
};

type Goal = {
  goal_id: string;
  objective: string;
  status: GoalStatus;
  token_budget?: number;
  tokens_used: number;
  time_used_seconds: number;
  task_list_id?: string;
  completion_policy: {
    requireAllTasksTerminal: boolean;
    requireCompletionProof: boolean;
    requireNoRunningProcesses: boolean;
    allowCompleteWithoutTasks: boolean;
  };
  budget: GoalBudget;
  created_at: number;
  updated_at: number;
  completed_at?: number;
  completion_proof?: CompletionProof;
  stop_reason?: string;
};

type PersistedState = {
  store: Store;
  defaultTaskListId?: string;
  goal?: Goal;
  continuationCount: number;
  lastAssistantTotalTokens: number;
  lastAccountedAt: number;
  activeStartedAt?: number;
  lastAutoHadProgress?: boolean;
  lastStopReason?: string;
};

type RuntimeEvent =
  | { type: "TurnStarted" }
  | { type: "ProgressMade" }
  | { type: "TurnFinished"; aborted?: boolean }
  | { type: "MaybeContinueIfIdle" }
  | { type: "TaskAborted"; reason: "interrupt" | "error" | "user_cancel" }
  | { type: "ExternalMutationStarting" }
  | { type: "ExternalSet"; goal: Goal; previousStatus?: GoalStatus }
  | { type: "ExternalClear" }
  | { type: "ThreadResumed" };

// =============================================================================
// Module state
// =============================================================================
const emptyStore = (): Store => ({
  lists: [], tasks: [], dependencies: [],
  events: [], evidence: [], processes: [],
});

const state: PersistedState = {
  store: emptyStore(),
  continuationCount: 0,
  lastAssistantTotalTokens: 0,
  lastAccountedAt: Date.now(),
};

type LiveProc = {
  child: ChildProcess;
  outputFile: string;
  bytes: number;
  truncated: boolean;
};
const liveProcesses = new Map<string, LiveProc>();

// Draft registry for goal create/complete two-phase confirmation (Task 4.4).
const goalDrafts = createDraftRegistry({ ttlMs: 60 * 60_000 });

let ctxRef: ExtensionContext | undefined;
let activeTurn = false;
let nextTurnIsAuto = false;
let currentTurnIsAuto = false;
let currentTurnHadProgress = false;
let currentTurnHadToolError = false;
let continuationTimer: NodeJS.Timeout | undefined;
let mutationInProgress = false;
let mutationsSinceSnapshot = 0;

// =============================================================================
// Helpers
// =============================================================================
const iso = () => new Date().toISOString();
const now = () => Date.now();
const stamp = () => Math.floor(Date.now() / 1000);
const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));

function isFiniteInt(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && Number.isInteger(v);
}

function clampInt(
  v: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(v)));
}

function defaultCompletionPolicy(): Goal["completion_policy"] {
  return {
    requireAllTasksTerminal: true,
    requireCompletionProof: true,
    requireNoRunningProcesses: true,
    allowCompleteWithoutTasks: false,
  };
}

function buildChildEnv(extra?: Json): NodeJS.ProcessEnv {
  // T0-03: do not inherit parent environment wholesale.
  const env: NodeJS.ProcessEnv = {};
  for (const k of SAFE_ENV_KEYS) {
    const v = process.env[k];
    if (typeof v === "string") env[k] = v;
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) {
        throw new Error(`Invalid env var name: ${k}`);
      }
      if (typeof v !== "string" && typeof v !== "number") {
        throw new Error(`env.${k} must be string or number`);
      }
      env[k] = String(v);
    }
  }
  return env;
}

function processContainmentRoot(ctx: ExtensionContext): string {
  return resolve(ctx.cwd, ".pi", "processes");
}

function processOutputPath(ctx: ExtensionContext, id: string): string {
  return join(processContainmentRoot(ctx), `${id}.output`);
}

function ensureWithin(root: string, candidate: string, label: string): string {
  const abs = resolve(candidate);
  const rel = relative(root, abs);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`${label} must be inside ${root}`);
  }
  return abs;
}

function sessionId(ctx?: ExtensionContext): string {
  return ctx?.sessionManager.getSessionFile() ?? ctx?.cwd ?? "ephemeral";
}

// =============================================================================
// Snapshot / restore
// =============================================================================
function snapshotData(): PersistedState & { updatedAt: string } {
  return {
    store: clone(state.store),
    defaultTaskListId: state.defaultTaskListId,
    goal: state.goal ? clone(state.goal) : undefined,
    continuationCount: state.continuationCount,
    lastAssistantTotalTokens: state.lastAssistantTotalTokens,
    lastAccountedAt: state.lastAccountedAt,
    activeStartedAt: state.activeStartedAt,
    lastAutoHadProgress: state.lastAutoHadProgress,
    lastStopReason: state.lastStopReason,
    updatedAt: iso(),
  };
}

function appendSnapshot(pi: ExtensionAPI, force = false) {
  if (!force && mutationsSinceSnapshot < SNAPSHOT_THROTTLE) return;
  pi.appendEntry(STATE_TYPE, snapshotData());
  mutationsSinceSnapshot = 0;
}

function markMutated(pi: ExtensionAPI) {
  // T2-05: throttle session-log writes; force-flush on lifecycle boundaries.
  mutationsSinceSnapshot++;
  if (mutationsSinceSnapshot >= SNAPSHOT_THROTTLE) appendSnapshot(pi, true);
}

function maybeSnapshot(pi: ExtensionAPI, terminal = false): void {
  // Share the module-scope mutation counter with markMutated so the throttle
  // is unified — previously this maintained a parallel `state.writesSinceSnapshot`
  // counter that was never restored on reconstruct (effectively module-only state
  // dressed up as persisted state).
  if (terminal) appendSnapshot(pi, true);
  else markMutated(pi);
}

function syncActiveTools(_pi: ExtensionAPI): void {
  // Cache-stable mode tracking. All orchestrator tools stay registered;
  // the tool_call PreToolUse guard (added in Task 1.4) blocks
  // GOAL_ACTIVE_ONLY tools when state.goal is absent/complete/abandoned.
  // Mutating setActiveTools here would fragment the prompt cache.
  const status = state.goal?.status;
  const mode =
    !state.goal || status === "complete" || status === "abandoned"
      ? "idle"
      : "goal_active";
  setOrchestratorMode(mode);
}

function reconstruct(ctx: ExtensionContext, pi: ExtensionAPI) {
  // T0-01: walk branch (path from root to current leaf), not every entry.
  const branch = ctx.sessionManager.getBranch();
  let latest: Partial<PersistedState> | undefined;
  for (const entry of branch) {
    if (entry.type !== "custom") continue;
    if (entry.customType !== STATE_TYPE) continue;
    const data = entry.data as Partial<PersistedState> | undefined;
    if (data && typeof data === "object") latest = data;
  }

  state.store = emptyStore();
  state.defaultTaskListId = undefined;
  state.goal = undefined;
  state.continuationCount = 0;
  state.lastAssistantTotalTokens = 0;
  state.lastAccountedAt = now();
  state.activeStartedAt = undefined;
  state.lastAutoHadProgress = undefined;
  state.lastStopReason = undefined;

  if (latest) {
    const s = latest.store;
    if (s && typeof s === "object") {
      const valid = Array.isArray(s.lists)
        && Array.isArray(s.tasks)
        && Array.isArray(s.dependencies)
        && Array.isArray(s.events)
        && Array.isArray(s.evidence)
        && Array.isArray(s.processes);
      if (valid) {
        state.store = clone(s);
      } else if (ctx.hasUI) {
        // T2-03: refuse to silently nuke; warn instead.
        ctx.ui.notify(
          "pi-orchestrator: snapshot had malformed arrays; ignored.",
          "warning",
        );
      }
    }
    state.defaultTaskListId = latest.defaultTaskListId;
    state.goal = latest.goal ? clone(latest.goal) : undefined;
    state.continuationCount = isFiniteInt(latest.continuationCount)
      ? latest.continuationCount : 0;
    state.lastAssistantTotalTokens = isFiniteInt(latest.lastAssistantTotalTokens)
      ? latest.lastAssistantTotalTokens : 0;
    state.lastAutoHadProgress = latest.lastAutoHadProgress;
    state.lastStopReason = latest.lastStopReason;
  }
  // T1-12: never trust persisted timing markers across a restore.
  state.lastAccountedAt = now();
  state.activeStartedAt = undefined;

  // Migrate legacy "blocked" stored status (T1-09).
  for (const t of state.store.tasks) {
    if ((t.status as string) === "blocked") t.status = "pending";
    if (!t.evidence_policy) {
      t.evidence_policy = t.metadata?.noEvidenceRequired === true
        ? "exempt"
        : "required";
    }
    if (t.metadata && "noEvidenceRequired" in t.metadata) {
      delete (t.metadata as Json).noEvidenceRequired;
    }
  }

  if (state.goal && !state.goal.completion_policy) {
    state.goal.completion_policy = defaultCompletionPolicy();
  }
  if (state.goal && !state.goal.budget) {
    state.goal.budget = { ...DEFAULT_GOAL_BUDGET, startedAt: Date.now(), costAtStart: 0 };
  }

  let markedLost = false;
  for (const p of state.store.processes) {
    if (p.status === "running" && !liveProcesses.has(p.id)) {
      p.status = "lost";
      p.finished_at = iso();
      p.last_seen_at = iso();
      markedLost = true;
    }
  }

  mutationsSinceSnapshot = 0;
  if (markedLost) maybeSnapshot(pi, true);
}

// =============================================================================
// Task list / task / dependency / evidence
// =============================================================================
function taskById(id: string): TaskRecord | undefined {
  return state.store.tasks.find((t) => t.id === id);
}

function depsOf(taskId: string): Dependency[] {
  return state.store.dependencies.filter((d) => d.task_id === taskId);
}

function dependentsOf(taskId: string): Dependency[] {
  return state.store.dependencies.filter((d) => d.blocked_by_task_id === taskId);
}

function isLeaseActive(t: TaskRecord): boolean {
  return Boolean(
    t.owner && t.lease_until && Date.parse(t.lease_until) > Date.now(),
  );
}

function unresolvedDeps(t: TaskRecord): Dependency[] {
  return depsOf(t.id).filter(
    (d) => taskById(d.blocked_by_task_id)?.status !== "completed",
  );
}

function computedStatus(t: TaskRecord): TaskStatus | "blocked" {
  // "blocked" survives only as a *computed* status driven by deps (T1-09).
  return t.status === "pending" && unresolvedDeps(t).length > 0
    ? "blocked"
    : t.status;
}

function fullTask(taskId: string) {
  const task = taskById(taskId);
  if (!task) return undefined;
  return {
    ...clone(task),
    computedStatus: computedStatus(task),
    blockedBy: depsOf(task.id)
      .map((d) => taskById(d.blocked_by_task_id))
      .filter(Boolean),
    blocks: dependentsOf(task.id)
      .map((d) => taskById(d.task_id))
      .filter(Boolean),
    evidence: state.store.evidence.filter((e) => e.task_id === task.id),
    events: state.store.events.filter((e) => e.task_id === task.id),
    unresolvedBlockerIds: unresolvedDeps(task).map((d) => d.blocked_by_task_id),
  };
}

function hasPath(
  fromTaskId: string,
  toTaskId: string,
  seen = new Set<string>(),
): boolean {
  if (fromTaskId === toTaskId) return true;
  if (seen.has(fromTaskId)) return false;
  seen.add(fromTaskId);
  for (const d of dependentsOf(fromTaskId)) {
    if (hasPath(d.task_id, toTaskId, seen)) return true;
  }
  return false;
}

function addEvent(taskId: string, eventType: string, payload: Json) {
  state.store.events.push({
    id: `tev_${randomUUID()}`,
    task_id: taskId,
    event_type: eventType,
    actor: ACTOR,
    payload: clone(payload),
    created_at: iso(),
  });
}

function addDependency(taskId: string, blockedById: string) {
  if (taskId === blockedById) {
    throw new Error("Task cannot depend on itself.");
  }
  const task = taskById(taskId);
  const blocker = taskById(blockedById);
  if (!task || !blocker) {
    throw new Error("Dependency references unknown task.");
  }
  if (task.status === "deleted" || blocker.status === "deleted") {
    throw new Error("Cannot depend on a deleted task.");
  }
  if (task.status === "completed") {
    throw new Error(
      "Cannot add dependency to completed task unless reopened first.",
    );
  }
  if (task.status === "in_progress" && blocker.status !== "completed") {
    throw new Error(
      "Cannot add an unresolved dependency to an in-progress task.",
    );
  }
  if (hasPath(taskId, blockedById)) {
    throw new Error("Dependency would create a cycle.");
  }
  const exists = state.store.dependencies.some(
    (d) => d.task_id === taskId && d.blocked_by_task_id === blockedById,
  );
  if (!exists) {
    state.store.dependencies.push({
      task_id: taskId,
      blocked_by_task_id: blockedById,
      created_at: iso(),
    });
    addEvent(taskId, "dependency_added", { blocked_by: blockedById });
  }
}

function removeDependency(taskId: string, blockedById: string) {
  const before = state.store.dependencies.length;
  state.store.dependencies = state.store.dependencies.filter(
    (d) => !(d.task_id === taskId && d.blocked_by_task_id === blockedById),
  );
  if (state.store.dependencies.length !== before) {
    addEvent(taskId, "dependency_removed", { blocked_by: blockedById });
  }
}

function clearBlockedBy(taskId: string) {
  const before = state.store.dependencies.length;
  state.store.dependencies = state.store.dependencies.filter(
    (d) => d.task_id !== taskId,
  );
  if (state.store.dependencies.length !== before) {
    addEvent(taskId, "dependency_cleared", {});
  }
}

function findOrCreateTaskList(
  scope_type: TaskListRecord["scope_type"],
  scope_id: string,
  title: string,
): TaskListRecord {
  const existing = state.store.lists.find(
    (l) => l.scope_type === scope_type
      && l.scope_id === scope_id
      && l.title === title,
  );
  if (existing) return existing;
  const list: TaskListRecord = {
    id: `tl_${randomUUID()}`,
    scope_type,
    scope_id,
    title,
    created_at: iso(),
    updated_at: iso(),
    version: 1,
  };
  state.store.lists.push(list);
  return list;
}

function ensureDefaultList(): TaskListRecord {
  let list = state.defaultTaskListId
    ? state.store.lists.find((l) => l.id === state.defaultTaskListId)
    : undefined;
  if (!list) {
    list = findOrCreateTaskList(
      "session",
      sessionId(ctxRef),
      "Session Tasks",
    );
    state.defaultTaskListId = list.id;
  }
  return list;
}

type CreateTaskInput = {
  taskListId?: string;
  subject: string;
  description: string;
  activeForm?: string;
  priority?: number;
  metadata?: Json;
  evidencePolicy?: EvidencePolicy;
};

function createTask(pi: ExtensionAPI, input: CreateTaskInput): TaskRecord {
  const list = input.taskListId
    ? state.store.lists.find((l) => l.id === input.taskListId)
    : ensureDefaultList();
  if (!list) throw new Error(`Unknown taskListId ${input.taskListId}`);
  const seq = Math.max(
    0,
    ...state.store.tasks
      .filter((t) => t.task_list_id === list.id)
      .map((t) => t.seq),
  ) + 1;
  const subject = input.subject.trim();
  const description = input.description.trim();
  if (!subject || !description) {
    throw new Error("subject and description are required.");
  }
  const task: TaskRecord = {
    id: `task_${randomUUID()}`,
    task_list_id: list.id,
    seq,
    subject,
    description,
    active_form: input.activeForm?.trim() || undefined,
    status: "pending",
    priority: clampInt(input.priority, 0, 1000, 100),
    metadata: input.metadata ?? {},
    evidence_policy: input.evidencePolicy ?? "required",
    version: 1,
    created_at: iso(),
    updated_at: iso(),
  };
  state.store.tasks.push(task);
  list.updated_at = iso();
  list.version++;
  addEvent(task.id, "created", { task });
  markMutated(pi);
  currentTurnHadProgress = true;
  return task;
}

type UpdateTaskInput = {
  taskId: string;
  expectedVersion: number;
  status?: TaskStatus;
  subject?: string;
  description?: string;
  activeForm?: string;
  priority?: number;
  metadata?: Json;
  addBlockedBy?: string[];
  removeBlockedBy?: string[];
  addBlocks?: string[];
  removeBlocks?: string[];
  clearBlockedBy?: boolean;
  reopen?: boolean;
  deletion_reason?: DeletionReason;
  force?: boolean;
};

function sanitizeMetadata(md: Json | undefined): Json | undefined {
  if (!md) return md;
  // T0-04: never let LLM-supplied metadata flip evidence policy.
  const copy: Json = {};
  for (const [k, v] of Object.entries(md)) {
    if (k === "noEvidenceRequired" || k === "evidence_policy") continue;
    copy[k] = v;
  }
  return copy;
}

function updateTask(pi: ExtensionAPI, input: UpdateTaskInput): TaskRecord {
  const task = taskById(input.taskId);
  if (!task) throw new Error(`Unknown taskId ${input.taskId}`);
  if (!isFiniteInt(input.expectedVersion)
      || input.expectedVersion !== task.version) {
    throw new Error(
      `Stale task update. expectedVersion ${input.expectedVersion} does not `
      + `match current version ${task.version}. Call TaskGet first.`,
    );
  }

  // T0-06: enforce leases inside updateTask itself.
  if (isLeaseActive(task) && task.owner !== ACTOR && !input.force) {
    throw new Error(
      `Task ${task.id} is leased to ${task.owner} until ${task.lease_until}. `
      + `Use TaskClaim or wait for the lease to expire.`,
    );
  }

  if (task.status === "deleted" && input.status !== "deleted" && !input.reopen) {
    throw new Error("Cannot update a deleted task without reopen=true.");
  }

  // Dependency mutations (T1-10).
  if (input.addBlockedBy) {
    for (const id of input.addBlockedBy) addDependency(task.id, id);
  }
  if (input.addBlocks) {
    for (const id of input.addBlocks) addDependency(id, task.id);
  }
  if (input.removeBlockedBy) {
    for (const id of input.removeBlockedBy) removeDependency(task.id, id);
  }
  if (input.removeBlocks) {
    for (const id of input.removeBlocks) removeDependency(id, task.id);
  }
  if (input.clearBlockedBy) clearBlockedBy(task.id);

  if (input.subject !== undefined) {
    const subject = String(input.subject).trim();
    if (!subject) throw new Error("subject cannot be empty.");
    task.subject = subject;
  }
  if (input.description !== undefined) {
    const description = String(input.description).trim();
    if (!description) throw new Error("description cannot be empty.");
    task.description = description;
  }
  if (input.activeForm !== undefined) {
    task.active_form = String(input.activeForm).trim() || undefined;
  }
  if (input.priority !== undefined) {
    task.priority = clampInt(input.priority, 0, 1000, task.priority);
  }
  if (input.metadata !== undefined) {
    task.metadata = { ...task.metadata, ...(sanitizeMetadata(input.metadata) ?? {}) };
  }

  if (input.status !== undefined) {
    const next = input.status;
    if (task.status === "completed" && next !== "completed" && !input.reopen) {
      throw new Error("Cannot reopen a completed task without reopen=true.");
    }
    if (task.status === "deleted" && next !== "deleted" && !input.reopen) {
      throw new Error("Cannot reopen a deleted task without reopen=true.");
    }
    if (next === "completed") {
      if (unresolvedDeps(task).length) {
        throw new Error("Cannot complete task with unresolved dependencies.");
      }
      // T0-04: evidence_policy is the source of truth, not metadata.
      const hasEvidence = state.store.evidence.some((e) => e.task_id === task.id);
      if (task.evidence_policy === "required" && !hasEvidence) {
        throw new Error(
          "Cannot complete task without TaskEvidenceAdd evidence "
          + "(task evidence_policy=required).",
        );
      }
      task.completed_at = iso();
      task.deleted_at = undefined;
      task.deletion_reason = undefined;
      task.owner = undefined;
      task.lease_until = undefined;
    } else {
      task.completed_at = undefined;
    }
    if (next === "in_progress") {
      if (unresolvedDeps(task).length) {
        throw new Error("Cannot start task with unresolved dependencies.");
      }
      if (!task.started_at) task.started_at = iso();
      task.deleted_at = undefined;
      task.deletion_reason = undefined;
    }
    if (next === "pending") {
      task.deleted_at = undefined;
      task.deletion_reason = undefined;
    }
    if (next === "deleted") {
      // T0-05: deletion requires a justification.
      if (!input.deletion_reason) {
        throw new Error(
          "Deletion requires deletion_reason "
          + "(duplicate | superseded | out_of_scope | cancelled).",
        );
      }
      task.deletion_reason = input.deletion_reason;
      task.deleted_at = iso();
      task.owner = undefined;
      task.lease_until = undefined;
    }
    task.status = next;
  }

  task.version++;
  task.updated_at = iso();
  const list = state.store.lists.find((l) => l.id === task.task_list_id);
  if (list) {
    list.updated_at = iso();
    list.version++;
  }

  // T3-04: don't log expectedVersion in event payload (control field, not data).
  const { expectedVersion: _ev, force: _f, ...payload } = input;
  addEvent(task.id, "updated", payload);
  markMutated(pi);
  currentTurnHadProgress = true;
  return task;
}

type ClaimInput = {
  taskId: string;
  expectedVersion: number;
  owner?: string;
  leaseSeconds?: number;
};

function claimTask(pi: ExtensionAPI, input: ClaimInput): TaskRecord {
  const task = taskById(input.taskId);
  if (!task) throw new Error(`Unknown taskId ${input.taskId}`);
  const owner = input.owner ?? ACTOR;
  if (isLeaseActive(task) && task.owner !== owner) {
    throw new Error(
      `Task is leased to ${task.owner} until ${task.lease_until}.`,
    );
  }
  if (!isFiniteInt(input.expectedVersion)
      || input.expectedVersion !== task.version) {
    throw new Error(
      `Stale claim. expectedVersion ${input.expectedVersion} does not match `
      + `current version ${task.version}.`,
    );
  }
  if (unresolvedDeps(task).length) {
    throw new Error("Cannot claim a task with unresolved dependencies.");
  }
  if (task.status === "deleted" || task.status === "completed") {
    throw new Error(`Cannot claim a ${task.status} task.`);
  }
  const lease = clampInt(
    input.leaseSeconds,
    1,
    MAX_LEASE_SECONDS,
    DEFAULT_LEASE_SECONDS,
  );
  task.owner = owner;
  task.lease_until = new Date(Date.now() + lease * 1000).toISOString();
  if (task.status !== "in_progress") {
    if (!task.started_at) task.started_at = iso();
    task.status = "in_progress";
  }
  task.version++;
  task.updated_at = iso();
  addEvent(task.id, "claimed", { owner, leaseSeconds: lease });
  markMutated(pi);
  currentTurnHadProgress = true;
  return task;
}

type ReleaseInput = {
  taskId: string;
  expectedVersion: number;
};

function releaseTask(pi: ExtensionAPI, input: ReleaseInput): TaskRecord {
  const task = taskById(input.taskId);
  if (!task) throw new Error(`Unknown taskId ${input.taskId}`);
  if (!isFiniteInt(input.expectedVersion)
      || input.expectedVersion !== task.version) {
    throw new Error(
      `Stale release. expectedVersion ${input.expectedVersion} does not match `
      + `current version ${task.version}.`,
    );
  }
  task.owner = undefined;
  task.lease_until = undefined;
  // T1-08: release always returns the task to the queue. No zombie state.
  if (task.status === "in_progress") task.status = "pending";
  task.version++;
  task.updated_at = iso();
  addEvent(task.id, "released", {});
  markMutated(pi);
  currentTurnHadProgress = true;
  return task;
}

type EvidenceInput = {
  taskId: string;
  evidenceType: string;
  summary: string;
  payload?: Json;
};

const REQUIRED_PAYLOAD_BY_TYPE: Record<string, string[]> = {
  command: ["command", "exitCode"],
  test_result: ["command", "exitCode"],
  file_change: ["files"],
  artifact: ["path"],
  inspection: ["files"],
  note: [],
};

function addEvidence(pi: ExtensionAPI, input: EvidenceInput): TaskEvidence {
  const task = taskById(input.taskId);
  if (!task) throw new Error(`Unknown taskId ${input.taskId}`);
  if (task.status === "deleted") {
    throw new Error("Cannot add evidence to a deleted task.");
  }
  // T2-08: per-type payload requirements.
  const required = REQUIRED_PAYLOAD_BY_TYPE[input.evidenceType] ?? [];
  for (const field of required) {
    if (!input.payload || !(field in input.payload)) {
      throw new Error(
        `evidence.payload.${field} is required for type ${input.evidenceType}`,
      );
    }
  }
  const summary = input.summary.trim();
  if (!summary) throw new Error("Evidence summary is required.");
  if (input.evidenceType === "note" && summary.length < 10) {
    throw new Error("note evidence requires a summary of at least 10 characters.");
  }
  const ev: TaskEvidence = {
    id: `ev_${randomUUID()}`,
    task_id: task.id,
    evidence_type: input.evidenceType,
    summary,
    payload: input.payload ?? {},
    created_at: iso(),
  };
  state.store.evidence.push(ev);
  addEvent(task.id, "evidence_added", {
    evidenceId: ev.id,
    evidenceType: ev.evidence_type,
    summary,
  });
  task.version++;
  task.updated_at = iso();
  markMutated(pi);
  currentTurnHadProgress = true;
  return ev;
}

function evidenceById(id: string): TaskEvidence | undefined {
  return state.store.evidence.find((e) => e.id === id);
}

function readyList(taskListId?: string): TaskRecord[] {
  const listId = taskListId ?? ensureDefaultList().id;
  return state.store.tasks
    .filter((t) =>
      t.task_list_id === listId
      && t.status === "pending"
      && unresolvedDeps(t).length === 0
      && !isLeaseActive(t)
    )
    .sort((a, b) => a.priority - b.priority || a.seq - b.seq);
}

function taskListSummary(taskListId?: string) {
  const list = state.store.lists.find(
    (l) => l.id === (taskListId ?? ensureDefaultList().id),
  );
  if (!list) {
    return {
      total: 0,
      completed: 0,
      inProgress: undefined as TaskRecord | undefined,
      blocked: 0,
      runningProcesses: 0,
      lastValidation: undefined as TaskEvidence | undefined,
    };
  }
  const tasks = state.store.tasks.filter(
    (t) => t.task_list_id === list.id && t.status !== "deleted",
  );
  // T1-07: scope process count strictly via list scope, not optional metadata.
  const goalScope = list.scope_type === "goal" ? list.scope_id : undefined;
  const taskIdSet = new Set(tasks.map((t) => t.id));
  const runningProcesses = state.store.processes.filter((p) => {
    if (p.status !== "running") return false;
    if (goalScope) return p.goal_id === goalScope;
    if (p.work_task_id && taskIdSet.has(p.work_task_id)) return true;
    return false;
  }).length;
  const concrete = state.store.evidence.filter((e) =>
    taskIdSet.has(e.task_id)
    && (e.evidence_type === "command" || e.evidence_type === "test_result"),
  );
  // T2-10: pick lastValidation by created_at, not array position.
  let lastValidation: TaskEvidence | undefined;
  for (const e of concrete) {
    if (!lastValidation
        || Date.parse(e.created_at) > Date.parse(lastValidation.created_at)) {
      lastValidation = e;
    }
  }
  return {
    total: tasks.length,
    completed: tasks.filter((t) => t.status === "completed").length,
    inProgress: tasks.find((t) => t.status === "in_progress"),
    blocked: tasks.filter((t) => computedStatus(t) === "blocked").length,
    runningProcesses,
    lastValidation,
  };
}

function processesForGoal(
  goalId: string,
  status?: ProcessStatus[],
): ProcessTask[] {
  // T1-11: include processes whose work_task_id targets a task in the goal's
  // list, even when goal_id wasn't recorded on the process.
  const goalListIds = new Set(
    state.store.lists
      .filter((l) => l.scope_type === "goal" && l.scope_id === goalId)
      .map((l) => l.id),
  );
  const taskIdsInGoal = new Set(
    state.store.tasks
      .filter((t) => goalListIds.has(t.task_list_id))
      .map((t) => t.id),
  );
  return state.store.processes.filter((p) => {
    const inScope = p.goal_id === goalId
      || (p.work_task_id !== undefined && taskIdsInGoal.has(p.work_task_id));
    if (!inScope) return false;
    return !status?.length || status.includes(p.status);
  });
}

// =============================================================================
// Process subsystem
// =============================================================================
type StartProcessInput = {
  command: string;
  cwd?: string;
  goalId?: string;
  workTaskId?: string;
  timeoutMs?: number;
  outputFile?: string;
  env?: Json;
  metadata?: Json;
};

function killTree(child: ChildProcess, signal: NodeJS.Signals) {
  // T0-07: kill the whole process group (negative pid), not just the shell.
  if (typeof child.pid !== "number") return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // already gone
    }
  }
}

function startProcess(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  input: StartProcessInput,
  signal: AbortSignal | undefined,
): ProcessTask {
  const id = `proc_${randomUUID()}`;

  // T0-02: cwd must be inside ctx.cwd.
  const requestedCwd = input.cwd ? resolve(ctx.cwd, input.cwd) : ctx.cwd;
  const cwd = ensureWithin(resolve(ctx.cwd), requestedCwd, "cwd");

  // T0-02: outputFile must be inside the per-project containment root.
  const containment = processContainmentRoot(ctx);
  const outputFile = input.outputFile
    ? ensureWithin(
        containment,
        resolve(containment, input.outputFile),
        "outputFile",
      )
    : processOutputPath(ctx, id);
  mkdirSync(dirname(outputFile), { recursive: true });

  const header = `$ ${input.command}\n\n`;
  appendFileSync(outputFile, header);
  let bytesWritten = Buffer.byteLength(header, "utf8");
  let truncated = false;

  // T1-11: validate workTaskId / infer goalId from list scope.
  let goalId = input.goalId;
  let workTaskId = input.workTaskId;
  if (workTaskId) {
    const t = taskById(workTaskId);
    if (!t) throw new Error(`Unknown workTaskId ${workTaskId}`);
    if (t.status === "deleted") {
      throw new Error(`workTaskId ${workTaskId} is deleted`);
    }
    const list = state.store.lists.find((l) => l.id === t.task_list_id);
    if (list?.scope_type === "goal") {
      if (goalId && goalId !== list.scope_id) {
        throw new Error(
          `workTaskId belongs to goal ${list.scope_id}, not ${goalId}`,
        );
      }
      goalId = list.scope_id;
    }
  }

  const childEnv = buildChildEnv(input.env);
  const child = spawn(input.command, {
    cwd,
    shell: true,
    env: childEnv,
    detached: true, // T0-07: own process group
    stdio: ["ignore", "pipe", "pipe"],
    // Deliberately NOT passing `signal` to spawn: Node's spawn-signal option
    // calls child.kill(SIGTERM) which only signals the shell PID. With
    // detached:true the actual command runs in its own process group and
    // would survive. We register an abort listener below that calls killTree
    // so T1-16 (cooperative abort) and T0-07 (kill the whole tree) hold
    // simultaneously.
  });

  // T1-16: cooperative abort, applied to the whole process group.
  if (signal) {
    const onAbort = () => {
      if (liveProcesses.has(id)) stopProcess(pi, id, "SIGTERM", 2000);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  const proc: ProcessTask = {
    id,
    session_id: sessionId(ctx),
    goal_id: goalId,
    work_task_id: workTaskId,
    command: input.command,
    cwd,
    status: "running",
    pid: child.pid,
    output_file: outputFile,
    output_bytes: bytesWritten,
    output_truncated: false,
    started_at: iso(),
    last_seen_at: iso(),
    metadata: input.metadata ?? {},
  };
  state.store.processes.push(proc);

  const live: LiveProc = { child, outputFile, bytes: bytesWritten, truncated: false };
  liveProcesses.set(id, live);

  const append = (d: Buffer | string) => {
    const buf = Buffer.isBuffer(d) ? d : Buffer.from(String(d));
    if (live.truncated) return;
    if (live.bytes + buf.length > MAX_PROCESS_OUTPUT_BYTES) {
      // T1-15: cap process output and stop the runaway producer.
      const note = `\n[output truncated at ${MAX_PROCESS_OUTPUT_BYTES} bytes]\n`;
      try {
        appendFileSync(outputFile, note);
      } catch {
        // best effort
      }
      live.bytes += Buffer.byteLength(note);
      live.truncated = true;
      proc.output_truncated = true;
      proc.output_bytes = live.bytes;
      try {
        stopProcess(pi, id, "SIGTERM", 1000);
      } catch {
        // already gone
      }
      return;
    }
    try {
      appendFileSync(outputFile, buf);
      live.bytes += buf.length;
      proc.output_bytes = live.bytes;
    } catch {
      // disk error; let the close handler record exit
    }
  };

  child.stdout?.on("data", append);
  child.stderr?.on("data", append);

  child.on("error", (err) => {
    proc.status = "failed";
    proc.finished_at = iso();
    proc.last_seen_at = iso();
    liveProcesses.delete(id);
    try {
      appendFileSync(outputFile, `\n[process error: ${err.message}]\n`);
    } catch {
      // best effort
    }
    maybeSnapshot(pi, true); // process_finished (error)
  });

  child.on("close", (code, sig) => {
    proc.exit_code = code;
    if (proc.status === "running") {
      // signal=null means natural exit; otherwise treated as stopped by signal
      proc.status = code === 0 ? "completed" : sig ? "stopped" : "failed";
    }
    proc.finished_at = proc.finished_at ?? iso();
    proc.last_seen_at = iso();
    liveProcesses.delete(id);
    try {
      appendFileSync(
        outputFile,
        `\n[process exited code=${code ?? "?"} signal=${sig ?? "-"}]\n`,
      );
    } catch {
      // best effort
    }
    maybeSnapshot(pi, true); // process_finished (close)
  });

  if (input.timeoutMs !== undefined) {
    const timeout = clampInt(
      input.timeoutMs,
      100,
      24 * 3600 * 1000,
      24 * 3600 * 1000,
    );
    setTimeout(() => {
      if (liveProcesses.has(id)) stopProcess(pi, id, "SIGTERM", 2000);
    }, timeout);
  }

  maybeSnapshot(pi, true); // process spawn: significant one-shot state change
  currentTurnHadProgress = true;
  return proc;
}

function readProcess(id: string, tailBytes = 20000) {
  const p = state.store.processes.find((x) => x.id === id);
  if (!p) throw new Error(`Unknown processTaskId ${id}`);
  const cap = clampInt(tailBytes, 1, 1_000_000, 20000);
  // T1-01 convention: throw on read failure instead of returning the error
  // text in the output field — that path was indistinguishable to the LLM
  // from a process that actually printed "Cannot read output file …".
  try {
    statSync(p.output_file);
    const text = readFileSync(p.output_file).toString("utf8").slice(-cap);
    p.last_seen_at = iso();
    return { process: p, output: text };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`Cannot read output file ${p.output_file} for ${id}: ${msg}`);
  }
}

function stopProcess(
  pi: ExtensionAPI,
  id: string,
  signal: NodeJS.Signals = "SIGTERM",
  killAfterMs = 5000,
): ProcessTask {
  const p = state.store.processes.find((x) => x.id === id);
  if (!p) throw new Error(`Unknown processTaskId ${id}`);
  if (p.status !== "running") return p;
  const live = liveProcesses.get(id);
  if (!live) {
    p.status = "lost";
    p.finished_at = iso();
    p.last_seen_at = iso();
    maybeSnapshot(pi, true); // process_finished (lost)
    return p;
  }
  killTree(live.child, signal);
  const after = clampInt(killAfterMs, 0, 60_000, 5000);
  setTimeout(() => {
    if (liveProcesses.has(id)) killTree(live.child, "SIGKILL");
  }, after);
  p.status = "stopped";
  p.finished_at = iso();
  p.last_seen_at = iso();
  maybeSnapshot(pi, true); // process_finished (stopped)
  return p;
}

// =============================================================================
// Goal runtime
// =============================================================================
function renderGoal(goal: Goal | undefined): string {
  if (!goal) return "No active persisted goal.";
  const budget = goal.token_budget
    ? `, budget ${goal.tokens_used}/${goal.token_budget} tok`
    : `, ${goal.tokens_used} tok`;
  const summary = goal.task_list_id
    ? taskListSummary(goal.task_list_id)
    : undefined;
  const tasks = summary
    ? `\nTasks: ${summary.completed}/${summary.total} complete, `
      + `${summary.blocked} blocked, ${summary.runningProcesses} running `
      + `processes`
      + (summary.inProgress ? `, active: ${summary.inProgress.subject}` : "")
      + (summary.lastValidation
          ? `\nLast validation: ${summary.lastValidation.summary}`
          : "")
    : "";
  return `Goal ${goal.goal_id.slice(0, 8)}: ${goal.status}${budget}, `
    + `${goal.time_used_seconds}s`
    + (goal.task_list_id
        ? `, taskList=${goal.task_list_id.slice(0, 10)}`
        : "")
    + `\n${goal.objective}${tasks}`;
}

function assistantTokenTotal(ctx: ExtensionContext): number {
  let total = 0;
  for (const entry of ctx.sessionManager.getBranch()) {
    if (entry.type !== "message") continue;
    const msg = entry.message;
    if (msg.role !== "assistant") continue;
    const u = msg.usage;
    if (!u) continue;
    total += Number(u.input ?? 0)
      + Number(u.output ?? 0)
      + Number(u.cacheRead ?? 0)
      + Number(u.cacheWrite ?? 0);
  }
  return total;
}

function accountUsage(pi: ExtensionAPI, ctx: ExtensionContext) {
  const goal = state.goal;
  if (!goal || goal.status === "complete") return;
  const t = now();
  if (state.activeStartedAt) {
    const elapsed = Math.max(
      0,
      Math.floor((t - state.lastAccountedAt) / 1000),
    );
    if (elapsed > 0) goal.time_used_seconds += elapsed;
  }
  state.lastAccountedAt = t;
  const total = assistantTokenTotal(ctx);
  const delta = Math.max(0, total - state.lastAssistantTotalTokens);
  if (delta > 0) goal.tokens_used += delta;
  state.lastAssistantTotalTokens = total;

  if (goal.status === "active"
      && goal.token_budget
      && goal.tokens_used >= goal.token_budget) {
    goal.status = "budget_limited";
    goal.stop_reason = "token budget exhausted";
    state.lastStopReason = goal.stop_reason;
    if (ctx.hasUI) {
      ctx.ui.notify(
        `Goal budget limited: ${goal.tokens_used}/${goal.token_budget} tokens`,
        "warning",
      );
    }
    syncActiveTools(pi);
  }
  goal.updated_at = stamp();
  // No appendSnapshot here — called frequently. Throttle handles persistence.
  mutationsSinceSnapshot++;
}

function ensureGoalTaskList(goal: Goal): string | undefined {
  if (goal.task_list_id) return goal.task_list_id;
  const list = findOrCreateTaskList(
    "goal",
    goal.goal_id,
    `Goal ${goal.goal_id.slice(0, 8)}`,
  );
  goal.task_list_id = list.id;
  return goal.task_list_id;
}

function createOrReplaceGoal(
  pi: ExtensionAPI,
  objective: string,
  token_budget?: number,
  budget?: Partial<Omit<GoalBudget, "startedAt" | "costAtStart">>,
): Goal {
  const goalId = randomUUID();
  const list = findOrCreateTaskList(
    "goal",
    goalId,
    `Goal ${goalId.slice(0, 8)}`,
  );
  const g: Goal = {
    goal_id: goalId,
    objective: objective.trim(),
    status: "active",
    token_budget,
    tokens_used: 0,
    time_used_seconds: 0,
    task_list_id: list.id,
    completion_policy: defaultCompletionPolicy(),
    budget: {
      ...DEFAULT_GOAL_BUDGET,
      ...budget,
      startedAt: Date.now(),
      costAtStart: 0,
    },
    created_at: stamp(),
    updated_at: stamp(),
  };
  state.goal = g;
  state.continuationCount = 0;
  state.lastAutoHadProgress = undefined;
  state.lastStopReason = undefined;
  state.lastAssistantTotalTokens = ctxRef ? assistantTokenTotal(ctxRef) : 0;
  state.lastAccountedAt = now();
  syncActiveTools(pi);
  maybeSnapshot(pi, true); // goal created (terminal lifecycle event)
  return g;
}

function validateObjective(objective: string): string | undefined {
  const text = objective.trim();
  if (!text) return "Objective is empty.";
  if (text.length > MAX_OBJECTIVE_CHARS) {
    return `Objective is too long (${text.length}/${MAX_OBJECTIVE_CHARS}).`;
  }
  return undefined;
}

function parseBudgetArg(text: string): {
  objective: string;
  token_budget?: number;
} {
  // T3-06: last-occurrence wins, all flags stripped.
  const re = /(?:^|\s)--tokens(?:=|\s+)(\d+)(?=\s|$)/g;
  let token_budget: number | undefined;
  const stripped = text
    .replace(re, (_m, n) => {
      const parsed = Number(n);
      if (Number.isFinite(parsed) && parsed > 0) {
        token_budget = clampInt(parsed, 1, 10_000_000, parsed);
      }
      return " ";
    })
    .trim();
  return { objective: stripped, token_budget };
}

function normalizeCompletionProof(raw: unknown): CompletionProof | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const proof = { ...(raw as Record<string, unknown>) } as CompletionProof & {
    validation_commands?: unknown;
  };
  // Legacy compatibility only: public schema exposes validationCommands as the
  // single field, but older transcripts may resume with validation_commands.
  if (!proof.validationCommands && Array.isArray(proof.validation_commands)) {
    proof.validationCommands = proof.validation_commands as ValidationCommandProof[];
  }
  delete proof.validation_commands;
  return proof;
}

function completionProblem(
  goal: Goal,
  proof: CompletionProof | undefined,
): string | undefined {
  if (!proof) return "completion_proof is required.";
  if (proof.failed_checks?.length || proof.remainingKnownIssues?.length) {
    return "Cannot complete while failed checks or known issues remain.";
  }
  const hasValidation = Boolean(proof.validationCommands?.length)
    || Boolean(proof.no_validation_justification?.trim());
  if (!hasValidation) {
    return "Provide validationCommands or no_validation_justification.";
  }
  if (!(proof.why_complete?.trim() || proof.whyGoalIsDone?.trim())) {
    return "why_complete or whyGoalIsDone is required.";
  }
  if (goal.status !== "active") {
    return `Only active goals can be completed; current status is ${goal.status}.`;
  }

  // T2-02: cross-validate proof against the store.
  if (proof.goalId && proof.goalId !== goal.goal_id) {
    return `proof.goalId mismatch (expected ${goal.goal_id}).`;
  }
  const taskListId = ensureGoalTaskList(goal);
  const allTasks = taskListId
    ? state.store.tasks.filter(
        (t) => t.task_list_id === taskListId && t.status !== "deleted",
      )
    : [];
  const tasksById = new Map(state.store.tasks.map((t) => [t.id, t]));

  for (const id of proof.completedTasks ?? []) {
    const t = tasksById.get(id);
    if (!t) {
      return `proof.completedTasks references unknown task ${id}.`;
    }
    if (t.status !== "completed") {
      return `proof says ${id} is completed but status is ${t.status}.`;
    }
  }
  for (const v of proof.validationCommands ?? []) {
    if (typeof v === "string") {
      if (!v.trim()) return "validationCommands contains an empty command.";
      continue;
    }
    if (v.exitCode !== undefined && v.exitCode !== 0) {
      return `validationCommands include non-zero exit ${v.exitCode}.`;
    }
    if (v.evidenceId) {
      if (!evidenceById(v.evidenceId)) {
        return `validationCommands.evidenceId ${v.evidenceId} not found.`;
      }
    }
  }

  const running = processesForGoal(goal.goal_id, ["running"]);
  if (goal.completion_policy.requireNoRunningProcesses && running.length) {
    return `Cannot complete while linked process tasks are running: `
      + `${running.map((p) => p.id).join(", ")}.`;
  }
  if (taskListId && allTasks.length === 0
      && !goal.completion_policy.allowCompleteWithoutTasks
      && !proof.no_validation_justification?.toLowerCase().includes("no task")) {
    return "Goal has no linked tasks. Either create/complete tasks first, or "
      + "explicitly justify why no tasks were needed in no_validation_justification.";
  }
  const inProgress = allTasks.filter((t) => t.status === "in_progress");
  if (inProgress.length) {
    return `Cannot complete while tasks are in_progress: `
      + `${inProgress.map((t) => t.id).join(", ")}.`;
  }
  const computedBlocked = allTasks.filter(
    (t) => computedStatus(t) === "blocked",
  );
  if (computedBlocked.length) {
    return `Cannot complete while tasks are blocked by deps: `
      + `${computedBlocked.map((t) => t.id).join(", ")}.`;
  }
  // T0-05: deletion is non-terminal unless deletion_reason is set.
  const incomplete = allTasks.filter((t) =>
    t.status !== "completed"
    && !(t.status === "deleted" && t.deletion_reason),
  );
  if (goal.completion_policy.requireAllTasksTerminal && incomplete.length) {
    return `Cannot complete until all linked tasks are completed or `
      + `justifiably deleted. Outstanding: `
      + `${incomplete.map((t) => `${t.id}:${t.status}`).join(", ")}.`;
  }
  return undefined;
}

function continuationPrompt(goal: Goal): string {
  return [
    `You are continuing goal ${goal.goal_id}: ${goal.objective}.`,
    `Budget: ${state.continuationCount}/${goal.budget.maxContinuations} continuations spent.`,
    `Call TaskReadyList for the current work queue, ProcessTaskList for running processes, get_goal for goal status.`,
    `Pick the single next action that makes the most measurable progress. When the goal looks complete, call update_goal_draft with status='ready_for_review'.`,
  ].join("\n");
}

function scheduleMaybeContinue(pi: ExtensionAPI, delay = 80) {
  if (continuationTimer) clearTimeout(continuationTimer);
  continuationTimer = setTimeout(
    () => void goalRuntimeApply(pi, { type: "MaybeContinueIfIdle" }),
    delay,
  );
}

async function maybeContinueIfIdle(pi: ExtensionAPI) {
  const ctx = ctxRef;
  const goal = state.goal;
  if (!ctx || !goal || goal.status !== "active") return;
  if (mutationInProgress || activeTurn || !ctx.isIdle()) return;
  if (ctx.hasPendingMessages()) return;
  if (state.continuationCount >= goal.budget.maxContinuations) {
    goal.status = "paused";
    goal.stop_reason = "anti-spin maximum continuation count reached";
    state.lastStopReason = goal.stop_reason;
    if (ctx.hasUI) {
      ctx.ui.notify(
        "Goal paused: maximum continuation count reached.",
        "warning",
      );
    }
    syncActiveTools(pi);
    maybeSnapshot(pi, true); // goal_updated_terminal (paused: max continuations)
    return;
  }
  const elapsed = Date.now() - goal.budget.startedAt;
  if (elapsed > goal.budget.maxWallClockMs) {
    goal.status = "paused";
    goal.stop_reason = "wall-clock budget exhausted";
    state.lastStopReason = goal.stop_reason;
    if (ctx.hasUI) {
      ctx.ui.notify(
        `Goal paused: wall-clock budget exhausted (${Math.round(elapsed / 1000)}s).`,
        "warning",
      );
    }
    syncActiveTools(pi);
    maybeSnapshot(pi, true); // goal_updated_terminal (paused: wall-clock)
    return;
  }
  // T2-06: gate on real progress, not just any tool call.
  if (state.lastAutoHadProgress === false) {
    goal.status = "paused";
    goal.stop_reason = "anti-spin: previous continuation produced no progress";
    state.lastStopReason = goal.stop_reason;
    if (ctx.hasUI) {
      ctx.ui.notify(
        "Goal paused: previous automatic continuation produced no progress.",
        "warning",
      );
    }
    syncActiveTools(pi);
    maybeSnapshot(pi, true); // goal_updated_terminal (paused: no progress)
    return;
  }

  state.continuationCount++;
  nextTurnIsAuto = true;
  maybeSnapshot(pi); // non-terminal: continuation increment
  pi.sendUserMessage(continuationPrompt(goal));
}

async function goalRuntimeApply(pi: ExtensionAPI, event: RuntimeEvent) {
  const ctx = ctxRef;
  switch (event.type) {
    case "TurnStarted":
      activeTurn = true;
      currentTurnIsAuto = nextTurnIsAuto;
      nextTurnIsAuto = false;
      currentTurnHadProgress = false;
      currentTurnHadToolError = false;
      state.activeStartedAt = now();
      state.lastAccountedAt = now();
      if (ctx) accountUsage(pi, ctx);
      break;
    case "ProgressMade":
      if (ctx) accountUsage(pi, ctx);
      break;
    case "TurnFinished": {
      if (ctx) accountUsage(pi, ctx);
      activeTurn = false;
      state.activeStartedAt = undefined;
      if (event.aborted) {
        // T1-06: detect abort, pause the goal, do not schedule another continuation.
        if (state.goal?.status === "active") {
          state.goal.status = "paused";
          state.goal.stop_reason = "user interrupt";
          state.goal.updated_at = stamp();
          state.lastStopReason = state.goal.stop_reason;
          if (ctx?.hasUI) {
            ctx.ui.notify("Goal paused: user interrupt.", "warning");
          }
          syncActiveTools(pi);
        }
        if (continuationTimer) {
          clearTimeout(continuationTimer);
          continuationTimer = undefined;
        }
        currentTurnIsAuto = false;
        maybeSnapshot(pi, true); // goal_updated_terminal (paused: user interrupt)
        break;
      }
      if (currentTurnIsAuto) {
        // A tool/schema/runtime error is not the same as a no-op spin. Give the
        // model one more continuation to correct the payload instead of pausing.
        state.lastAutoHadProgress = currentTurnHadToolError
          ? undefined
          : currentTurnHadProgress;
      }
      currentTurnIsAuto = false;
      currentTurnHadToolError = false;
      maybeSnapshot(pi); // non-terminal: end of turn
      scheduleMaybeContinue(pi, 120);
      break;
    }
    case "MaybeContinueIfIdle":
      await maybeContinueIfIdle(pi);
      break;
    case "TaskAborted":
      if (state.goal?.status === "active") {
        state.goal.status = "paused";
        state.goal.stop_reason = `paused on ${event.reason}`;
        state.goal.updated_at = stamp();
        syncActiveTools(pi);
      }
      activeTurn = false;
      if (continuationTimer) {
        clearTimeout(continuationTimer);
        continuationTimer = undefined;
      }
      maybeSnapshot(pi, true); // goal_updated_terminal (TaskAborted: paused)
      break;
    case "ExternalMutationStarting":
      mutationInProgress = true;
      if (ctx) accountUsage(pi, ctx);
      break;
    case "ExternalSet":
      mutationInProgress = false;
      maybeSnapshot(pi, true); // goal set lifecycle (terminal one-shot)
      scheduleMaybeContinue(pi);
      break;
    case "ExternalClear":
      mutationInProgress = false;
      maybeSnapshot(pi, true); // goal clear lifecycle (terminal one-shot)
      break;
    case "ThreadResumed":
      if (ctx) accountUsage(pi, ctx);
      scheduleMaybeContinue(pi, 250);
      break;
  }
}

// =============================================================================
// Helpers for tool result shape
// =============================================================================
function ok(text: string, details: Json = {}) {
  return { content: [{ type: "text" as const, text }], details };
}

const STORED_STATUS_ENUM = StringEnum([
  "pending", "in_progress", "completed", "deleted",
] as const);
const FILTER_STATUS_ENUM = StringEnum([
  "pending", "in_progress", "blocked", "completed", "deleted",
] as const);
const PROCESS_STATUS_ENUM = StringEnum([
  "running", "completed", "failed", "stopped", "lost",
] as const);
const EVIDENCE_TYPE_ENUM = StringEnum([
  "command", "file_change", "test_result", "note", "artifact", "inspection",
] as const);
const DELETION_REASON_ENUM = StringEnum([
  "duplicate", "superseded", "out_of_scope", "cancelled",
] as const);

// =============================================================================
// Default export: register everything
// =============================================================================
export default function (pi: ExtensionAPI) {
  publishOrchestratorMode(pi, () => currentMode());

  // Custom message renderer for goal banner.
  pi.registerMessageRenderer("goal", (message, _opts, theme) => {
    const text = typeof message.content === "string"
      ? message.content
      : JSON.stringify(message.content);
    return {
      render: (width: number) =>
        text.split("\n").map((l) =>
          theme.fg("accent", "◉ goal ")
            + l.slice(0, Math.max(0, width - 7))
        ),
      invalidate() {},
    } as any;
  });

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------
  pi.on("session_start", (event, ctx) => {
    ctxRef = ctx;
    reconstruct(ctx, pi);
    syncActiveTools(pi);
    ensureDefaultList();
    // Task 4.4: one-time migration warning for sessions with legacy TodoWrite results.
    const hasLegacyTodoWrite = ctx.sessionManager.getBranch().some(
      (e) => e.type === "custom" && (e as any).customType === "tool-result" && (e as any).data?.toolName === "TodoWrite",
    );
    if (hasLegacyTodoWrite) {
      console.warn(
        "[orchestrator] This session contains legacy TodoWrite tool results. "
        + "The TodoWrite tool has been removed; existing entries are still readable "
        + "in the transcript but cannot be invoked.",
      );
    }
    void goalRuntimeApply(pi, {
      type: event.reason === "resume" ? "ThreadResumed" : "MaybeContinueIfIdle",
    });
  });

  // T0-01: re-run reconstruction on tree navigation and compaction.
  pi.on("session_tree", (_event, ctx) => {
    ctxRef = ctx;
    reconstruct(ctx, pi);
  });
  pi.on("session_compact", async (_event, ctx) => {
    ctxRef = ctx;
    reconstruct(ctx, pi);
    syncActiveTools(pi);
    if (state.goal?.status === "active") {
      await pi.sendMessage(
        {
          customType: "goal-resume-after-compact",
          content: continuationPrompt(state.goal),
          display: false,
        },
        { triggerTurn: false, deliverAs: "nextTurn" },
      );
    }
  });

  pi.on("agent_start", () => void goalRuntimeApply(pi, { type: "TurnStarted" }));

  pi.on("tool_execution_end", (event) => {
    if (event.isError) currentTurnHadToolError = true;
    void goalRuntimeApply(pi, { type: "ProgressMade" });
  });

  pi.on("agent_end", (event) => {
    // T1-06: detect abort by inspecting last assistant stopReason and signal.
    const messages = (event.messages ?? []) as Array<{
      role?: string;
      stopReason?: string;
    }>;
    const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
    const stop = lastAssistant?.stopReason;
    const aborted = ctxRef?.signal?.aborted === true
      || stop === "abort"
      || stop === "cancelled"
      || stop === "interrupted";
    void goalRuntimeApply(pi, { type: "TurnFinished", aborted });
  });

  pi.on("session_shutdown", () => {
    maybeSnapshot(pi, true); // terminal: session ending
    if (continuationTimer) {
      clearTimeout(continuationTimer);
      continuationTimer = undefined;
    }
    activeTurn = false;
    for (const id of Array.from(liveProcesses.keys())) {
      try {
        stopProcess(pi, id, "SIGTERM", 1000);
      } catch {
        // best effort
      }
    }
  });

  // ---------------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------------
  pi.registerCommand("tasks", {
    description: "Show the current Pi task board summary",
    handler: async (_args, ctx) => {
      ctxRef = ctx;
      ensureDefaultList();
      const lines = state.store.lists.map((l) => {
        const s = taskListSummary(l.id);
        return `${l.title} (${l.id.slice(0, 10)}): ${s.completed}/${s.total} `
          + `complete, ${s.blocked} blocked, `
          + (s.inProgress
              ? `active: ${s.inProgress.subject}`
              : "no active task");
      });
      const text = lines.join("\n") || "No task lists.";
      // T2-07: branch on hasUI; non-interactive modes get nothing from notify.
      if (ctx.hasUI) ctx.ui.notify(text, "info");
      else process.stdout.write(text + "\n");
    },
  });

  pi.registerCommand("goal", {
    description: "Codex-style durable autonomous goal: show, set, pause, resume, clear, budget",
    getArgumentCompletions: (prefix: string) =>
      ["pause", "resume", "clear", "status", "budget", "accept", "reject", "accept-completion"]
        .filter((v) => v.startsWith(prefix))
        .map((value) => ({ value, label: value })),
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      ctxRef = ctx;
      await goalRuntimeApply(pi, { type: "ExternalMutationStarting" });
      const raw = args.trim();
      const sub = raw.split(/\s+/, 1)[0]?.toLowerCase() ?? "";
      const tail = raw.slice(sub.length).trim();
      const notify = (msg: string, type: "info" | "warning" | "error" = "info") => {
        if (ctx.hasUI) ctx.ui.notify(msg, type);
        else process.stdout.write(msg + "\n");
      };
      try {
        if (!raw || sub === "status") {
          notify(renderGoal(state.goal));
          return;
        }
        if (sub === "pause") {
          if (!state.goal) return notify("No goal to pause.", "warning");
          state.goal.status = "paused";
          state.goal.stop_reason = "user pause";
          state.goal.updated_at = stamp();
          syncActiveTools(pi);
          maybeSnapshot(pi, true); // goal_updated_terminal (paused by user)
          notify("Goal paused.");
          return;
        }
        if (sub === "resume") {
          if (!state.goal) return notify("No goal to resume.", "warning");
          if (state.goal.status === "complete" || state.goal.status === "abandoned") {
            return notify(
              `Goal is ${state.goal.status}; create a new /goal to continue.`,
              "warning",
            );
          }
          if (state.goal.status === "budget_limited") {
            // T1-03: explicit budget extension required.
            return notify(
              "Goal is budget-limited. Use `/goal budget set --continuations=N --wall=Ns --cost=N` to extend.",
              "warning",
            );
          }
          // Per-goal budget: refuse silent continuation-count reset on resume.
          notify(
            `Resume requires a new budget. Current state: ${state.continuationCount}/${state.goal.budget.maxContinuations} continuations spent. `
            + `Run /goal budget set --continuations=N --wall=Ns --cost=N to extend before resuming.`,
            "warning",
          );
          return;
        }
        if (sub === "budget") {
          if (!state.goal) return notify("No goal.", "warning");
          const budgetSub = tail.split(/\s+/, 1)[0]?.toLowerCase() ?? "";
          const budgetTail = tail.slice(budgetSub.length).trim();
          if (budgetSub === "set") {
            // Parse --continuations=N --wall=Ns --cost=N flags
            const contMatch = budgetTail.match(/--continuations=(\d+)/);
            const wallMatch = budgetTail.match(/--wall=(\d+)s?/);
            const costMatch = budgetTail.match(/--cost=([\d.]+)/);
            const oldBudget = { ...state.goal.budget };
            if (contMatch) {
              const n = clampInt(Number(contMatch[1]), 1, 500, 50);
              state.goal.budget.maxContinuations = n;
            }
            if (wallMatch) {
              const ms = clampInt(Number(wallMatch[1]) * 1000, 60_000, 8 * 60 * 60_000, 30 * 60_000);
              state.goal.budget.maxWallClockMs = ms;
            }
            if (costMatch) {
              const c = Math.min(Math.max(Number(costMatch[1]), 0.1), 100);
              state.goal.budget.maxCostUsd = c;
            }
            if (!contMatch && !wallMatch && !costMatch) {
              return notify(
                "Usage: /goal budget set --continuations=N --wall=Ns --cost=N",
                "error",
              );
            }
            const newBudget = { ...state.goal.budget };
            pi.appendEntry("goal-budget-update", {
              goalId: state.goal.goal_id,
              oldBudget,
              newBudget,
              ratifiedBy: "user",
            });
            if (state.goal.status === "budget_limited" || state.goal.status === "paused") {
              state.goal.status = "active";
              state.goal.stop_reason = undefined;
            }
            state.goal.updated_at = stamp();
            syncActiveTools(pi);
            maybeSnapshot(pi, true); // goal_updated_terminal (budget changed)
            notify(
              `Goal budget updated: maxContinuations=${newBudget.maxContinuations}, `
              + `maxWallClockMs=${newBudget.maxWallClockMs}, maxCostUsd=${newBudget.maxCostUsd}.`,
            );
            scheduleMaybeContinue(pi);
            return;
          }
          // Legacy: /goal budget <positive integer> sets token budget
          const n = Number(budgetSub || tail);
          if (!Number.isFinite(n) || n <= 0) {
            return notify(
              "Usage: /goal budget set --continuations=N --wall=Ns --cost=N\n"
              + "  or: /goal budget <positive integer> (token budget, legacy)",
              "error",
            );
          }
          state.goal.token_budget = clampInt(n, 1, 10_000_000, n);
          if (state.goal.status === "budget_limited") {
            state.goal.status = "active";
            state.goal.stop_reason = undefined;
          }
          state.goal.updated_at = stamp();
          syncActiveTools(pi);
          maybeSnapshot(pi, true); // goal_updated_terminal (legacy token budget set)
          notify(`Goal token budget set to ${state.goal.token_budget}.`);
          scheduleMaybeContinue(pi);
          return;
        }
        if (sub === "clear") {
          state.goal = undefined;
          state.continuationCount = 0;
          state.lastAutoHadProgress = undefined;
          syncActiveTools(pi);
          maybeSnapshot(pi, true); // goal_updated_terminal (cleared)
          notify("Goal cleared.");
          return;
        }

        // Task 4.4: /goal accept <token> — ratify a create-goal draft
        if (sub === "accept") {
          const token = tail.trim();
          if (!token) return notify("Usage: /goal accept <token>", "error");
          const draft = goalDrafts.ratify<{
            objective: string;
            token_budget?: number;
            budget?: Partial<Omit<GoalBudget, "startedAt" | "costAtStart">>;
          }>(token);
          if (!draft) return notify(`Unknown or expired token: ${token}`, "error");
          if (draft.kind !== "create-goal") {
            return notify(`Token ${token} is for '${draft.kind}', not create-goal. Use /goal accept-completion for completion tokens.`, "error");
          }
          pi.appendEntry("goal-draft-event", { event: "ratified", token, kind: "create-goal", objective: draft.payload.objective });
          const err = validateObjective(draft.payload.objective);
          if (err) return notify(err, "error");
          const previous = state.goal?.status;
          const goal = createOrReplaceGoal(pi, draft.payload.objective, draft.payload.token_budget, draft.payload.budget);
          pi.sendMessage({
            customType: "goal",
            content: `Set goal ${goal.goal_id.slice(0, 8)}: ${draft.payload.objective}`,
            display: true,
          });
          notify(`Goal active${previous ? ` (replaced ${previous} goal)` : ""}.`);
          await goalRuntimeApply(pi, { type: "ExternalSet", goal, previousStatus: previous });
          return;
        }

        // Task 4.4: /goal reject <token> — reject a pending draft
        if (sub === "reject") {
          const token = tail.trim();
          if (!token) return notify("Usage: /goal reject <token>", "error");
          const existing = goalDrafts.peek(token);
          if (!existing) return notify(`Unknown or expired token: ${token}`, "error");
          goalDrafts.reject(token);
          pi.appendEntry("goal-draft-event", { event: "rejected", token, kind: existing.kind });
          notify(`Draft ${token} rejected.`);
          return;
        }

        // Task 4.4: /goal accept-completion <token> — ratify a completion draft
        if (sub === "accept-completion") {
          const token = tail.trim();
          if (!token) return notify("Usage: /goal accept-completion <token>", "error");
          const draft = goalDrafts.ratify<{ goalId: string; proof: CompletionProof }>(token);
          if (!draft) return notify(`Unknown or expired token: ${token}`, "error");
          if (draft.kind !== "complete-goal") {
            return notify(`Token ${token} is for '${draft.kind}', not complete-goal.`, "error");
          }
          const goal = state.goal;
          if (!goal) return notify("No active goal.", "error");
          if (goal.goal_id !== draft.payload.goalId) {
            return notify(`Token is for goal ${draft.payload.goalId}, current goal is ${goal.goal_id}.`, "error");
          }
          pi.appendEntry("goal-draft-event", { event: "ratified", token, kind: "complete-goal", goalId: goal.goal_id });
          goal.status = "complete";
          goal.completed_at = stamp();
          goal.completion_proof = draft.payload.proof;
          goal.updated_at = stamp();
          syncActiveTools(pi);
          maybeSnapshot(pi, true); // goal_updated_terminal (complete via accept-completion)
          if (ctx.hasUI) ctx.ui.notify(`Goal complete: ${goal.goal_id.slice(0, 8)}`, "info");
          notify(`Goal ${goal.goal_id} marked complete.`);
          return;
        }

        const { objective, token_budget } = parseBudgetArg(raw);
        const err = validateObjective(objective);
        if (err) return notify(err, "error");
        const previous = state.goal?.status;
        const goal = createOrReplaceGoal(pi, objective, token_budget);
        pi.sendMessage({
          customType: "goal",
          content: `Set goal ${goal.goal_id.slice(0, 8)}: ${objective}`,
          display: true,
        });
        notify(`Goal active${previous ? ` (replaced ${previous} goal)` : ""}.`);
        await goalRuntimeApply(pi, {
          type: "ExternalSet",
          goal,
          previousStatus: previous,
        });
      } finally {
        mutationInProgress = false;
      }
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: TaskCreate
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "TaskCreate",
    label: "Task Create",
    description:
      "Create a structured work task. Use for complex multi-step work, goal "
      + "execution, explicit task lists, or plan decomposition. Call TaskList "
      + "first to avoid duplicates unless the list is empty.",
    promptSnippet: "Create a structured work task with subject, description, optional priority/metadata.",
    promptGuidelines: [
      "Use TaskCreate to decompose non-trivial goals into concrete tasks with acceptance criteria; do not use it for one trivial action.",
    ],
    executionMode: "sequential", // T1-05
    parameters: Type.Object({
      taskListId: Type.Optional(Type.String()),
      subject: Type.String(),
      description: Type.String(),
      activeForm: Type.Optional(Type.String()),
      priority: Type.Optional(Type.Integer({
        minimum: 0, maximum: 1000,
        description: "Sort priority. Lower number runs first. Default 100.",
      })),
      metadata: Type.Optional(
        Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]), {
          maxProperties: 16,
        })
      ),
    }),
    async execute(_id, params) {
      // T1-01: throw on error; never return {isError: true}.
      const task = createTask(pi, {
        taskListId: params.taskListId,
        subject: params.subject,
        description: params.description,
        activeForm: params.activeForm,
        priority: params.priority,
        metadata: sanitizeMetadata(params.metadata as Json | undefined),
        evidencePolicy: "required",
      });
      return ok(
        `Created ${task.id} (#${task.seq}): ${task.subject}`,
        { task: clone(task) },
      );
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: TaskList (read)
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "TaskList",
    label: "Task List",
    description:
      "List work tasks with status, owner, blockers, and version. Empty args "
      + "default to the current session task list.",
    parameters: Type.Object({
      taskListId: Type.Optional(Type.String()),
      includeDeleted: Type.Optional(Type.Boolean()),
      status: Type.Optional(Type.Array(FILTER_STATUS_ENUM)),
    }),
    async execute(_id, params) {
      const listId = params.taskListId ?? ensureDefaultList().id;
      const statusFilter = params.status as
        | (TaskStatus | "blocked")[]
        | undefined;
      const tasks = state.store.tasks
        .filter((t) =>
          t.task_list_id === listId
          && (params.includeDeleted || t.status !== "deleted")
          && (!statusFilter?.length
              || statusFilter.includes(computedStatus(t)))
        )
        .sort((a, b) => a.priority - b.priority || a.seq - b.seq);
      const text = tasks
        .map((t) =>
          `${t.seq}. ${computedStatus(t)} v${t.version} ${t.id}: ${t.subject}`
            + (t.owner ? ` owner=${t.owner}` : "")
            + (unresolvedDeps(t).length
                ? ` blockedBy=${unresolvedDeps(t).map((d) => d.blocked_by_task_id).join(",")}`
                : "")
        )
        .join("\n") || "No tasks.";
      return ok(text, {
        taskListId: listId,
        tasks: tasks.map((t) => ({
          ...clone(t),
          computedStatus: computedStatus(t),
          unresolvedBlockerIds: unresolvedDeps(t).map((d) => d.blocked_by_task_id),
        })),
      });
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: TaskReadyList (read)
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "TaskReadyList",
    label: "Task Ready List",
    description:
      "List tasks ready to work on now: pending, no unresolved dependencies, "
      + "no active owner lease. Prefer lowest priority then lowest seq.",
    promptSnippet: "List tasks ready to claim and work on now.",
    promptGuidelines: [
      "Use TaskReadyList before goal continuation work to choose the next runnable task.",
    ],
    parameters: Type.Object({ taskListId: Type.Optional(Type.String()) }),
    async execute(_id, params) {
      const tasks = readyList(params.taskListId);
      const text = tasks
        .map((t) => `${t.seq}. ready v${t.version} ${t.id}: ${t.subject}`)
        .join("\n") || "No ready tasks.";
      return ok(text, { tasks: tasks.map(clone) });
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: TaskGet (read)
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "TaskGet",
    label: "Task Get",
    description:
      "Get full task details including dependencies, dependents, evidence, "
      + "events, and current version. Call before TaskUpdate or TaskClaim.",
    parameters: Type.Object({ taskId: Type.String() }),
    async execute(_id, params) {
      const task = fullTask(params.taskId);
      if (!task) throw new Error(`Unknown taskId ${params.taskId}`);
      return ok(JSON.stringify(task, null, 2), { task });
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: TaskUpdate
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "TaskUpdate",
    label: "Task Update",
    description:
      "Update task status/details/dependencies. Requires expectedVersion from "
      + "TaskGet. Never mark completed while tests fail, implementation is "
      + "partial, blockers remain, or validation evidence is missing. To take "
      + "ownership and a lease, use TaskClaim. To release, use TaskRelease.",
    promptSnippet: "Update a task's status/details/dependencies (use TaskClaim for ownership).",
    promptGuidelines: [
      "Before TaskUpdate, call TaskGet and pass expectedVersion.",
      "Use TaskUpdate status='completed' only after TaskEvidenceAdd records concrete proof.",
      "To delete a task, set status='deleted' AND deletion_reason. Deletion without justification is rejected.",
    ],
    executionMode: "sequential",
    parameters: Type.Object({
      taskId: Type.String(),
      expectedVersion: Type.Integer({ minimum: 1 }),
      status: Type.Optional(STORED_STATUS_ENUM),
      subject: Type.Optional(Type.String()),
      description: Type.Optional(Type.String()),
      activeForm: Type.Optional(Type.String()),
      priority: Type.Optional(Type.Integer({
        minimum: 0, maximum: 1000,
        description: "Sort priority. Lower number runs first.",
      })),
      metadata: Type.Optional(
        Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]), {
          maxProperties: 16,
        })
      ),
      addBlockedBy: Type.Optional(Type.Array(Type.String())),
      removeBlockedBy: Type.Optional(Type.Array(Type.String())),
      addBlocks: Type.Optional(Type.Array(Type.String())),
      removeBlocks: Type.Optional(Type.Array(Type.String())),
      clearBlockedBy: Type.Optional(Type.Boolean()),
      reopen: Type.Optional(Type.Boolean()),
      deletion_reason: Type.Optional(DELETION_REASON_ENUM),
      // T0-06: owner/leaseSeconds removed; use TaskClaim/TaskRelease.
    }),
    async execute(_id, params) {
      const task = updateTask(pi, params as UpdateTaskInput);
      return ok(
        `Updated ${task.id} v${task.version}: ${task.status}`,
        { task: fullTask(task.id) },
      );
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: TaskClaim
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "TaskClaim",
    label: "Task Claim",
    description:
      "Claim a ready task for an owner with a lease. Fails if another live "
      + "owner lease exists. Sets status=in_progress.",
    promptSnippet: "Take ownership of a ready task with an exclusive time-bound lease.",
    promptGuidelines: [
      "Use TaskClaim before doing task work. TaskClaim fails if another agent holds an active lease — wait or stop and report.",
    ],
    executionMode: "sequential",
    parameters: Type.Object({
      taskId: Type.String(),
      expectedVersion: Type.Integer({ minimum: 1 }),
      owner: Type.Optional(Type.String()),
      leaseSeconds: Type.Optional(Type.Integer({
        minimum: 1, maximum: MAX_LEASE_SECONDS,
      })),
    }),
    async execute(_id, params) {
      const task = claimTask(pi, params);
      return ok(`Claimed ${task.id} for ${task.owner}`, { task: clone(task) });
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: TaskRelease
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "TaskRelease",
    label: "Task Release",
    description:
      "Release ownership/lease on a task and return it to the queue (status "
      + "becomes pending if it was in_progress).",
    executionMode: "sequential",
    parameters: Type.Object({
      taskId: Type.String(),
      expectedVersion: Type.Integer({ minimum: 1 }),
    }),
    async execute(_id, params) {
      const task = releaseTask(pi, params);
      return ok(`Released ${task.id}`, { task: clone(task) });
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: TaskEvidenceAdd
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "TaskEvidenceAdd",
    label: "Task Evidence Add",
    description:
      "Attach proof to a task after commands, tests, file inspections, file "
      + "changes, artifacts, or manual checks. Per-type payload requirements "
      + "are enforced. Completion without evidence is forbidden for required "
      + "tasks.",
    promptSnippet: "Attach concrete evidence (command output, test result, file change, etc.) to a task.",
    promptGuidelines: [
      "Use TaskEvidenceAdd before marking validation or implementation tasks completed. 'note' evidence is not concrete proof.",
    ],
    executionMode: "sequential",
    parameters: Type.Object({
      taskId: Type.String(),
      evidenceType: EVIDENCE_TYPE_ENUM,
      summary: Type.String(),
      payload: Type.Optional(Type.Record(Type.String(), Type.Any())),
    }),
    async execute(_id, params) {
      const evidence = addEvidence(pi, {
        taskId: params.taskId,
        evidenceType: params.evidenceType,
        summary: params.summary,
        payload: params.payload as Json | undefined,
      });
      return ok(
        `Added evidence ${evidence.id} to ${params.taskId}`,
        { evidence: clone(evidence) },
      );
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: ProcessTaskStart
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "ProcessTaskStart",
    label: "Process Task Start",
    description:
      "Start a background shell command and register it as a listable "
      + "process task with output file. cwd and outputFile are constrained to "
      + "the project. Environment is filtered. Use for long-running tests, "
      + "servers, watchers, or logs.",
    promptSnippet: "Start a long-running shell command tracked as a process task.",
    executionMode: "sequential",
    parameters: Type.Object({
      command: Type.String(),
      cwd: Type.Optional(Type.String()),
      goalId: Type.Optional(Type.String()),
      workTaskId: Type.Optional(Type.String()),
      timeoutMs: Type.Optional(Type.Integer({
        minimum: 100, maximum: 24 * 3600 * 1000,
      })),
      outputFile: Type.Optional(Type.String()),
      env: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number()]))),
      metadata: Type.Optional(
        Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]), {
          maxProperties: 16,
        })
      ),
      accepted_token: Type.Optional(Type.String({
        description: "If provided, ratifies a previously proposed ProcessTaskStart draft and executes immediately.",
      })),
    }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prepareArguments(args: any): any {
      if (args && typeof args === "object" && "env" in args && args.env && typeof args.env === "object") {
        const env: Record<string, string> = {};
        for (const [k, v] of Object.entries(args.env as Record<string, unknown>)) {
          if (typeof v === "string") env[k] = v;
          else if (typeof v === "number" && Number.isFinite(v)) env[k] = String(v);
        }
        return { ...args, env };
      }
      return args;
    },
    async execute(_id, params, signal, _onUpdate, ctx) {
      const registry = readDraftRegistry(pi);

      if (registry && !params.accepted_token) {
        const { accepted_token: _omit, ...payload } = params as Record<string, unknown>;
        const token = registry.propose({ kind: "ProcessTaskStart", payload });
        pi.appendEntry("pi-draft-event", { event: "proposed", kind: "ProcessTaskStart", token, command: (params as any).command });
        const msg = `ProcessTaskStart proposed (token ${token}). Run /accept ${token} to execute.`;
        if (ctx?.hasUI) ctx.ui.notify(msg, "info");
        return {
          content: [{ type: "text" as const, text: msg }],
          details: { token, kind: "ProcessTaskStart", command: (params as any).command },
        };
      }

      if (params.accepted_token && registry) {
        const d = registry.ratify(params.accepted_token);
        if (!d || d.kind !== "ProcessTaskStart") {
          throw new Error(`Invalid or expired token for ProcessTaskStart: ${params.accepted_token}`);
        }
        const ratified = d.payload as StartProcessInput;
        const p = startProcess(pi, ctx as ExtensionContext, ratified, signal);
        return ok(`Process started: ${p.id}`, { proc: clone(p) });
      }

      const p = startProcess(pi, ctx as ExtensionContext, params as StartProcessInput, signal);
      return ok(
        `Started ${p.id} pid=${p.pid} output=${p.output_file}`,
        { process: clone(p) },
      );
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: ProcessTaskList (read)
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "ProcessTaskList",
    label: "Process Task List",
    description:
      "List background process tasks by status, goalId, or workTaskId.",
    parameters: Type.Object({
      status: Type.Optional(Type.Array(PROCESS_STATUS_ENUM)),
      goalId: Type.Optional(Type.String()),
      workTaskId: Type.Optional(Type.String()),
    }),
    async execute(_id, params) {
      const ps = state.store.processes.filter((p) =>
        (!params.status?.length
          || (params.status as ProcessStatus[]).includes(p.status))
        && (!params.goalId || p.goal_id === params.goalId)
        && (!params.workTaskId || p.work_task_id === params.workTaskId)
      );
      const text = ps
        .map((p) =>
          `${p.id} ${p.status} pid=${p.pid ?? "?"} exit=${p.exit_code ?? "?"} `
            + `${p.command} output=${p.output_file}`
        )
        .join("\n") || "No process tasks.";
      return ok(text, { processes: ps.map(clone) });
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: ProcessTaskRead (read) + TaskOutput alias (deprecated)
  // ---------------------------------------------------------------------------
  const readTool = async (_id: string, params: any) => {
    const r = readProcess(
      params.processTaskId ?? params.task_id,
      params.tailBytes ?? 20000,
    );
    return ok(r.output, { process: clone(r.process) });
  };
  pi.registerTool({
    name: "ProcessTaskRead",
    label: "Process Task Read",
    description:
      "Read/tail output from a background process task.",
    parameters: Type.Object({
      processTaskId: Type.String(),
      tailBytes: Type.Optional(Type.Integer({
        minimum: 1, maximum: 1_000_000,
      })),
    }),
    async execute(id, params) { return readTool(id, params); },
  });
  pi.registerTool({
    name: "TaskOutput",
    label: "Task Output",
    description: "Deprecated Claude-compatible alias for ProcessTaskRead.",
    parameters: Type.Object({
      task_id: Type.String(),
      tailBytes: Type.Optional(Type.Integer({
        minimum: 1, maximum: 1_000_000,
      })),
    }),
    async execute(id, params) { return readTool(id, params); },
  });

  // ---------------------------------------------------------------------------
  // Tool: ProcessTaskStop + TaskStop alias
  // ---------------------------------------------------------------------------
  const stopTool = async (_id: string, params: any) => {
    const sig = params.signal ?? "SIGTERM";
    const p = stopProcess(
      pi,
      params.processTaskId ?? params.task_id,
      sig as NodeJS.Signals,
      params.killAfterMs ?? 5000,
    );
    return ok(`Stopped ${p.id}: ${p.status}`, { process: clone(p) });
  };
  pi.registerTool({
    name: "ProcessTaskStop",
    label: "Process Task Stop",
    description: "Stop a running background process task by id.",
    executionMode: "sequential",
    parameters: Type.Object({
      processTaskId: Type.String(),
      signal: Type.Optional(StringEnum(["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP"] as const)),
      killAfterMs: Type.Optional(Type.Integer({
        minimum: 0, maximum: 60_000,
      })),
    }),
    async execute(id, params) { return stopTool(id, params); },
  });
  pi.registerTool({
    name: "TaskStop",
    label: "Task Stop",
    description: "Claude-compatible alias for ProcessTaskStop.",
    executionMode: "sequential",
    parameters: Type.Object({
      task_id: Type.String(),
      signal: Type.Optional(StringEnum(["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP"] as const)),
      killAfterMs: Type.Optional(Type.Integer({
        minimum: 0, maximum: 60_000,
      })),
    }),
    async execute(id, params) { return stopTool(id, params); },
  });

  // ---------------------------------------------------------------------------
  // Tool: ProcessTaskCleanup
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "ProcessTaskCleanup",
    label: "Process Task Cleanup",
    description:
      "Remove non-running process task records, optionally only older than "
      + "N seconds. Does not delete output files.",
    executionMode: "sequential",
    parameters: Type.Object({
      olderThanSeconds: Type.Optional(Type.Integer({
        minimum: 0, maximum: 30 * 24 * 3600,
      })),
    }),
    async execute(_id, params) {
      const before = state.store.processes.length;
      const minAgeMs = clampInt(
        params.olderThanSeconds ?? 0,
        0,
        30 * 24 * 3600,
        0,
      ) * 1000;
      const cutoff = Date.now();
      state.store.processes = state.store.processes.filter((p) => {
        if (p.status === "running") return true;
        const t = Date.parse(p.finished_at ?? p.started_at);
        return Number.isFinite(t) ? (cutoff - t) < minAgeMs : true;
      });
      if (state.store.processes.length !== before) {
        maybeSnapshot(pi, true); // terminal: process records purged
      }
      return ok(
        `Cleaned ${before - state.store.processes.length} process records.`,
        { before, after: state.store.processes.length },
      );
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: get_goal
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "get_goal",
    label: "Get Goal",
    description: "Read the current persisted /goal state for this thread.",
    promptSnippet: "Read the current durable goal state.",
    parameters: Type.Object({}),
    async execute() {
      return ok(
        renderGoal(state.goal),
        { goal: state.goal ? clone(state.goal) : null },
      );
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: create_goal_draft  (Task 4.4 — two-phase confirmation)
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "create_goal_draft",
    label: "Create Goal (Draft)",
    description:
      "Propose a new durable goal — issues a draft token that must be "
      + "confirmed via `/goal accept <token>` before state is mutated. "
      + "Only call when the user explicitly requests goal mode.",
    promptSnippet: "Propose a new durable goal. User must run /goal accept <token> to start.",
    promptGuidelines: [
      "Use create_goal_draft only when the user explicitly asked for durable goal mode.",
      "After calling this tool, remind the user to run /goal accept <token> to start the goal.",
    ],
    parameters: Type.Object({
      objective: Type.String({
        description: "The explicit user-requested durable objective.",
      }),
      token_budget: Type.Optional(Type.Integer({
        minimum: 1, maximum: 10_000_000,
        description: "Optional token budget, only if explicitly provided by the user.",
      })),
      budget: Type.Optional(Type.Object({
        maxContinuations: Type.Integer({ minimum: 1, maximum: 500 }),
        maxWallClockMs: Type.Integer({ minimum: 60_000, maximum: 8 * 60 * 60_000 }),
        maxCostUsd: Type.Number({ minimum: 0.1, maximum: 100 }),
        checkpointEvery: Type.Integer({ minimum: 1, maximum: 100 }),
      })),
      user_requested_goal_mode: Type.Boolean({
        description: "Must be true only if the user explicitly asked to create a durable goal.",
      }),
    }),
    executionMode: "sequential",
    async execute(_id, params, _signal, _onUpdate, ctx) {
      if (state.goal) {
        throw new Error(
          "A goal already exists. Only the user/runtime may replace it with /goal.",
        );
      }
      if (!params.user_requested_goal_mode) {
        throw new Error(
          "create_goal_draft requires explicit user request for durable goal mode.",
        );
      }
      const err = validateObjective(params.objective);
      if (err) throw new Error(err);
      const token = goalDrafts.propose({ kind: "create-goal", payload: params });
      pi.appendEntry("goal-draft-event", { event: "proposed", token, kind: "create-goal", objective: params.objective });
      const msg = `Goal proposed (token ${token}). Run /goal accept ${token} to start.`;
      if (ctx?.hasUI) ctx.ui.notify(msg, "info");
      return {
        content: [{ type: "text" as const, text: `Draft token: ${token}` }],
        details: { token, draft: params },
      };
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: update_goal_draft  (Task 4.4 — two-phase confirmation)
  // Narrows status to paused/abandoned/ready_for_review; drops "complete".
  // "complete" now requires ratify_goal_completion with a draft token.
  // This also fixes the pre-existing tsc error at ~line 2684 (prepareArguments
  // return type must match the narrowed parameter schema).
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "update_goal_draft",
    label: "Update Goal (Draft)",
    description:
      "Pause, abandon, or mark the active goal ready for review. "
      + "For completion, use status='ready_for_review' — this issues a "
      + "draft token the user must confirm via `/goal accept-completion <token>`. "
      + "Cannot directly complete; use the two-phase path.",
    promptSnippet: "Pause/abandon a goal or signal completion readiness (requires user confirmation).",
    promptGuidelines: [
      "Use update_goal_draft status='ready_for_review' when the objective is fully satisfied; include a completion_proof and expected_goal_id.",
      "Use update_goal_draft status='paused' only to pause an active goal; include stop_reason.",
      "Use update_goal_draft status='abandoned' to abandon a goal that cannot be completed.",
      "Completion is NOT immediate: the user must run /goal accept-completion <token> to finalise.",
    ],
    executionMode: "sequential",
    parameters: Type.Object({
      expected_goal_id: Type.String(),
      status: StringEnum(["paused", "abandoned", "ready_for_review"] as const),
      stop_reason: Type.Optional(Type.String()),
      completion_proof: Type.Optional(Type.Object({
        goalId: Type.Optional(Type.String()),
        completedTasks: Type.Optional(Type.Array(Type.String())),
        validationCommands: Type.Optional(Type.Array(Type.Union([
          Type.String(),
          Type.Object({
            command: Type.String(),
            exitCode: Type.Optional(Type.Integer()),
            evidenceId: Type.Optional(Type.String()),
          }),
        ]))),
        filesChanged: Type.Optional(Type.Array(Type.String())),
        remainingKnownIssues: Type.Optional(Type.Array(Type.String())),
        whyGoalIsDone: Type.Optional(Type.String()),
        criteria_checked: Type.Optional(Type.Array(Type.String())),
        files_inspected: Type.Optional(Type.Array(Type.String())),
        failed_checks: Type.Optional(Type.Array(Type.String())),
        no_validation_justification: Type.Optional(Type.String()),
        why_complete: Type.Optional(Type.String()),
      })),
    }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prepareArguments(args: any): any {
      if (!args || typeof args !== "object") return args;
      const input = { ...args };
      const rawProof = input.completion_proof;
      if (rawProof && typeof rawProof === "object") {
        const proof = { ...(rawProof as Record<string, unknown>) };
        if (proof.validationCommands === undefined
            && proof.validation_commands !== undefined) {
          proof.validationCommands = proof.validation_commands;
        }
        delete proof.validation_commands;
        input.completion_proof = proof;
      }
      return input;
    },
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const goal = state.goal;
      if (!goal) throw new Error("No goal exists.");
      if (params.expected_goal_id !== goal.goal_id) {
        throw new Error(`Stale goal update. Current goal_id is ${goal.goal_id}.`);
      }
      if (params.status === "ready_for_review") {
        const proof = normalizeCompletionProof(params.completion_proof);
        const problem = completionProblem(goal, proof);
        if (problem) throw new Error(problem);
        const token = goalDrafts.propose({
          kind: "complete-goal",
          payload: { goalId: goal.goal_id, proof },
        });
        pi.appendEntry("goal-draft-event", { event: "proposed", token, kind: "complete-goal", goalId: goal.goal_id });
        const msg = `Goal ready for review (token ${token}). Run /goal accept-completion ${token} to mark complete.`;
        if (ctx?.hasUI) ctx.ui.notify(msg, "info");
        return {
          content: [{ type: "text" as const, text: `Completion draft token: ${token}` }],
          details: { token, goalId: goal.goal_id },
        };
      }
      // paused / abandoned — preserve the user's intent (status now includes "abandoned")
      goal.status = params.status;
      goal.stop_reason = params.stop_reason?.trim() ?? params.status;
      goal.updated_at = stamp();
      syncActiveTools(pi);
      maybeSnapshot(pi, true); // goal_updated_terminal (paused/abandoned)
      if (ctxRef?.hasUI) {
        ctxRef.ui.notify(`Goal ${params.status}: ${goal.goal_id.slice(0, 8)}`, "info");
      }
      return ok(`Goal ${goal.goal_id} ${params.status}.`, { goal: clone(goal) });
    },
  });

  // ---------------------------------------------------------------------------
  // Tool: ratify_goal_completion  (Task 4.4)
  // Marks the active goal complete. Requires a valid completion-draft token.
  // Direct tool calls without a token are blocked by the tool_call handler below.
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "ratify_goal_completion",
    label: "Ratify Goal Completion",
    description:
      "Mark the active goal as complete. REQUIRES prior /goal accept-completion of a "
      + "completion draft. The harness blocks direct calls; only ratified tokens succeed.",
    executionMode: "sequential",
    parameters: Type.Object({ token: Type.String() }),
    async execute(_id, params) {
      const d = goalDrafts.ratify<{ goalId: string; proof: CompletionProof }>(params.token);
      if (!d) {
        return ok("Unknown or expired token.");
      }
      const goal = state.goal;
      if (!goal) {
        return ok("No active goal.");
      }
      if (goal.goal_id !== d.payload.goalId) {
        return ok(`Token is for goal ${d.payload.goalId}, current goal is ${goal.goal_id}.`);
      }
      pi.appendEntry("goal-draft-event", { event: "ratified", token: params.token, kind: "complete-goal", goalId: goal.goal_id });
      goal.status = "complete";
      goal.completed_at = stamp();
      goal.completion_proof = d.payload.proof;
      goal.updated_at = stamp();
      syncActiveTools(pi);
      maybeSnapshot(pi, true); // goal_updated_terminal (ratify_goal_completion: complete)
      if (ctxRef?.hasUI) {
        ctxRef.ui.notify(`Goal complete: ${goal.goal_id.slice(0, 8)}`, "info");
      }
      return {
        content: [{ type: "text" as const, text: `Goal ${goal.goal_id} marked complete.` }],
        details: { goal: clone(goal) },
        terminate: true,
      };
    },
  });

  // ---------------------------------------------------------------------------
  // Cache-stable mode gate: block GOAL_ACTIVE_ONLY tools when mode is idle.
  // Replaces the legacy pi.setActiveTools() visibility flip in syncActiveTools.
  // ---------------------------------------------------------------------------
  pi.on("tool_call", (event) => {
    const decision = evaluateToolCall(event.toolName);
    if (decision) {
      getSharedTrace(pi).record({
        type: "mode_denied",
        ts: Date.now(),
        toolName: event.toolName,
        mode: currentMode(),
      });
      return decision;
    }
  });

  // ---------------------------------------------------------------------------
  // tool_call guard: block direct ratify_goal_completion without a valid token.
  // ---------------------------------------------------------------------------
  pi.on("tool_call", (event) => {
    if (event.toolName === "ratify_goal_completion") {
      const token = (event.input as { token?: string }).token;
      if (!token || !goalDrafts.peek(token)) {
        return {
          block: true,
          reason:
            "ratify_goal_completion requires a token from a prior /goal accept-completion draft. "
            + "Propose completion via update_goal_draft status=ready_for_review first.",
        };
      }
    }
  });
}
