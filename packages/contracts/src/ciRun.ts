import * as Schema from "effect/Schema";

import { IsoDateTime, PositiveInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const CiRunKey = Schema.Struct({
  host: TrimmedNonEmptyString,
  /** `owner/name`. */
  repository: TrimmedNonEmptyString,
  runId: PositiveInt,
});
export type CiRunKey = typeof CiRunKey.Type;

export const CiRunConclusion = Schema.Literals(["success", "failed", "cancelled", "skipped"]);
export type CiRunConclusion = typeof CiRunConclusion.Type;

export const CiJobStatus = Schema.Literals(["queued", "running", "completed"]);
export type CiJobStatus = typeof CiJobStatus.Type;

/** A CI run T3 follows for a thread. `watching` means its result is still owed to the agent. */
export const ThreadCiRun = Schema.Struct({
  ...CiRunKey.fields,
  name: TrimmedNonEmptyString,
  /** `unreadable`: no signed-in account can read the run, so T3 stopped looking. */
  status: Schema.Literals([...CiJobStatus.literals, "unreadable"]),
  conclusion: Schema.NullOr(CiRunConclusion),
  attempt: PositiveInt,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  addedAt: IsoDateTime,
  watching: Schema.Boolean,
  /** The agent already heard that a job of this attempt failed. */
  failureTold: Schema.optional(Schema.Boolean),
  /** A subagent started it: the thread shows the run, and its agent is not told the result. */
  quiet: Schema.optional(Schema.Literal(true)),
});
export type ThreadCiRun = typeof ThreadCiRun.Type;

/** What a wake reports about one run, for clients to show without parsing its text. */
export const CiRunReport = Schema.Struct({
  ...CiRunKey.fields,
  name: TrimmedNonEmptyString,
  conclusion: Schema.Union([CiRunConclusion, Schema.Literal("unreadable")]),
  job: Schema.optional(Schema.String),
  step: Schema.optional(Schema.String),
  durationMs: Schema.optional(Schema.Number),
  log: Schema.optional(Schema.String),
});
export type CiRunReport = typeof CiRunReport.Type;

const CiProgress = {
  name: Schema.String,
  status: CiJobStatus,
  conclusion: Schema.NullOr(CiRunConclusion),
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
};

export const CiRunStep = Schema.Struct({ ...CiProgress, number: Schema.Number });
export type CiRunStep = typeof CiRunStep.Type;

export const CiRunJob = Schema.Struct({
  ...CiProgress,
  id: PositiveInt,
  url: Schema.NullOr(Schema.String),
  steps: Schema.Array(CiRunStep),
});
export type CiRunJob = typeof CiRunJob.Type;

export const CiRunJobsInput = Schema.Struct({ threadId: ThreadId, ...CiRunKey.fields });
export type CiRunJobsInput = typeof CiRunJobsInput.Type;

export const CiRunJobsResult = Schema.Struct({ jobs: Schema.Array(CiRunJob) });
export type CiRunJobsResult = typeof CiRunJobsResult.Type;

export class CiRunJobsError extends Schema.TaggedError<CiRunJobsError>()("CiRunJobsError", {
  reason: Schema.Literals(["not-tracked", "unreadable", "failed"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason === "not-tracked"
      ? "This thread does not follow that run."
      : "The run's jobs could not be read.";
  }
}
