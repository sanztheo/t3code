import type { CiJobStatus, CiRunConclusion, CiRunJob, CiRunKey } from "@t3tools/contracts/ciRun";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export interface WorkflowRun extends CiRunKey {
  readonly name: string;
  readonly status: CiJobStatus;
  readonly conclusion: CiRunConclusion | null;
  readonly attempt: number;
  readonly headSha: string;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

/** `unreadable` lasts until someone signs in or grants access; the other reasons pass on their own. */
export class WorkflowRunError extends Schema.TaggedError<WorkflowRunError>()("WorkflowRunError", {
  operation: Schema.String,
  reason: Schema.Literals(["unreadable", "rate-limited", "failed"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `CI run read failed in ${this.operation}: ${this.reason}`;
  }
}

export interface WorkflowRunsApi {
  readonly read: (key: CiRunKey) => Effect.Effect<WorkflowRun, WorkflowRunError>;
  /** The jobs of the run's latest attempt. */
  readonly jobs: (key: CiRunKey) => Effect.Effect<ReadonlyArray<CiRunJob>, WorkflowRunError>;
  readonly forCommit: (input: {
    readonly host: string;
    readonly repository: string;
    readonly headSha: string;
  }) => Effect.Effect<ReadonlyArray<WorkflowRun>, WorkflowRunError>;
  /** The lines that lead to a job's failure, or null when the host kept no log. */
  readonly failureLog: (input: {
    readonly host: string;
    readonly repository: string;
    readonly jobId: number;
  }) => Effect.Effect<string | null>;
}
