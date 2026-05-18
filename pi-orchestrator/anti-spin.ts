export type WriteKind =
  | "task_created"
  | "task_completed"
  | "task_deleted"
  | "process_started"
  | "process_finished"
  | "goal_updated"
  | "evidence_note"
  | "metadata_only"
  | "tool_error";

const MEANINGFUL: ReadonlySet<WriteKind> = new Set([
  "task_created",
  "task_completed",
  "task_deleted",
  "process_started",
  "process_finished",
  "goal_updated",
]);

export interface AntiSpinOptions {
  staleLimit: number;
}

export interface AntiSpinEvent {
  kind: WriteKind;
  taskId?: string;
  reason?: string;
}

export class AntiSpin {
  private staleCount = 0;
  constructor(private opts: AntiSpinOptions) {}

  record(e: AntiSpinEvent): void {
    if (MEANINGFUL.has(e.kind)) this.staleCount = 0;
    else this.staleCount++;
  }

  shouldPause(): boolean {
    return this.staleCount >= this.opts.staleLimit;
  }

  reset(): void {
    this.staleCount = 0;
  }
}
