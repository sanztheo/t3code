import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const ThreadActionState = Schema.Literals([
  "running",
  /** The tool announced success, and no exit code says otherwise. */
  "succeeded",
  /** The tool announced a warning, or died after it said what to show if it stops. */
  "warned",
  "failed",
  /** A command without an announcement exited with code 0, which does not prove success. */
  "finished",
  /** The user or the agent stopped it. */
  "stopped",
  /** It died without an end or an exit code. */
  "interrupted",
  "unknown",
  /** `exec`: the next action of the same process took over. */
  "relayed",
]);
export type ThreadActionState = typeof ThreadActionState.Type;

export const ThreadActionProgress = Schema.Struct({
  done: NonNegativeInt,
  total: PositiveInt,
  unit: Schema.NullOr(TrimmedNonEmptyString),
});
export type ThreadActionProgress = typeof ThreadActionProgress.Type;

/** Something an agent runs that lasts: a long command, or what a tool announces about itself. */
export const ThreadAction = Schema.Struct({
  id: TrimmedNonEmptyString,
  parentId: Schema.NullOr(TrimmedNonEmptyString),
  /** Null when neither the agent nor the tool named it. Never the text of the command. */
  title: Schema.NullOr(TrimmedNonEmptyString),
  announced: Schema.Boolean,
  state: ThreadActionState,
  /** With a `failed` state, `ok` means the tool announced success and its command failed. */
  announcedEnd: Schema.NullOr(Schema.Literals(["ok", "warn", "fail"])),
  exitCode: Schema.NullOr(Schema.Int),
  note: Schema.NullOr(TrimmedNonEmptyString),
  step: Schema.NullOr(TrimmedNonEmptyString),
  progress: Schema.NullOr(ThreadActionProgress),
  /** http or https only. */
  url: Schema.NullOr(TrimmedNonEmptyString),
  startedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
  /** The last news from the tool or its command. */
  updatedAt: IsoDateTime,
});
export type ThreadAction = typeof ThreadAction.Type;

export const ThreadActionStep = Schema.Struct({
  name: TrimmedNonEmptyString,
  startedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
});
export type ThreadActionStep = typeof ThreadActionStep.Type;

export const ThreadActionStepsInput = Schema.Struct({
  threadId: ThreadId,
  actionId: TrimmedNonEmptyString,
});
export type ThreadActionStepsInput = typeof ThreadActionStepsInput.Type;

export const ThreadActionStepsResult = Schema.Struct({ steps: Schema.Array(ThreadActionStep) });
export type ThreadActionStepsResult = typeof ThreadActionStepsResult.Type;

export class ThreadActionStepsError extends Schema.TaggedError<ThreadActionStepsError>()(
  "ThreadActionStepsError",
  {
    reason: Schema.Literals(["not-tracked", "failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason === "not-tracked"
      ? "This thread does not have that action."
      : "The action's steps could not be read.";
  }
}
