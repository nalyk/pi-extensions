import { extractFinalAssistantText, parseUsageTotals, type UsageTotals } from "./parse-output";

export interface SubagentBudget {
  maxWallClockMs: number;
  maxCostUsd: number;
}

export type Isolation = "none" | "worktree";

export interface SubagentInput {
  task: string;
  allowedTools: readonly string[];
  budget: SubagentBudget;
  isolation: Isolation;
  cwd?: string;
  spawn?: SubagentSpawn;
  piBinary?: string;
}

export type SubagentSpawn = (
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal },
) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

export type SubagentStatus = "ok" | "failed" | "budget_exhausted" | "isolation_error";

export interface SubagentResult {
  status: SubagentStatus;
  summary: string;
  usage: UsageTotals;
  rawExitCode?: number;
  rawStderr?: string;
}

const SAFE_ENV_KEYS = [
  "PATH", "HOME", "USER", "LANG", "LC_ALL", "LC_CTYPE",
  "TZ", "TERM", "SHELL", "PWD", "TMPDIR", "LOGNAME",
];

function buildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of SAFE_ENV_KEYS) {
    const v = process.env[k];
    if (v) env[k] = v;
  }
  for (const k of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY"]) {
    const v = process.env[k];
    if (v) env[k] = v;
  }
  return env;
}

async function defaultSpawn(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal },
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const { spawn } = await import("node:child_process");
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d) => { stdout += d.toString(); });
    child.stderr?.on("data", (d) => { stderr += d.toString(); });
    child.on("error", reject);
    child.on("close", (exitCode) => resolve({ stdout, stderr, exitCode: exitCode ?? -1 }));
    if (opts.signal) {
      const abort = () => { try { child.kill("SIGTERM"); } catch { /* best effort */ } };
      if (opts.signal.aborted) abort();
      else opts.signal.addEventListener("abort", abort, { once: true });
    }
  });
}

export async function runSubagent(input: SubagentInput): Promise<SubagentResult> {
  const spawn = input.spawn ?? defaultSpawn;
  const ac = new AbortController();
  const timeout = setTimeout(() => ac.abort(), input.budget.maxWallClockMs);

  const args = [
    "-p", input.task,
    "--allowed-tools", input.allowedTools.join(","),
    "--json",
  ];

  try {
    const result = await Promise.race([
      spawn(input.piBinary ?? "pi", args, {
        cwd: input.cwd,
        env: buildEnv(),
        signal: ac.signal,
      }),
      new Promise<{ stdout: string; stderr: string; exitCode: number }>((_, reject) => {
        ac.signal.addEventListener("abort", () => reject(new Error("BUDGET_EXHAUSTED")));
      }),
    ]);
    clearTimeout(timeout);
    if (result.exitCode !== 0) {
      return {
        status: "failed",
        summary: extractFinalAssistantText(result.stdout) || "(no output)",
        usage: parseUsageTotals(result.stdout),
        rawExitCode: result.exitCode,
        rawStderr: result.stderr.slice(0, 2000),
      };
    }
    return {
      status: "ok",
      summary: extractFinalAssistantText(result.stdout),
      usage: parseUsageTotals(result.stdout),
      rawExitCode: 0,
    };
  } catch (err) {
    clearTimeout(timeout);
    if ((err as Error).message === "BUDGET_EXHAUSTED" || ac.signal.aborted) {
      return {
        status: "budget_exhausted",
        summary: "Subagent exceeded wall-clock budget.",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      };
    }
    return {
      status: "failed",
      summary: `Spawn error: ${(err as Error).message}`,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
  }
}
