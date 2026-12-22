import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  CiRunJobsError,
  type CiRunJobsInput,
  type CiRunJobsResult,
  type CiRunKey,
} from "@t3tools/contracts/ciRun";
import type {
  WorkflowRun,
  WorkflowRunError,
} from "@t3tools/source-control-core/server/WorkflowRuns";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { ciRunKeyOf, threadCiRunOf } from "./ciRuns.ts";
import * as CiRunSource from "./CiRunSource.ts";

const WATCH_FAILURE = {
  "thread-not-found": "The thread was not found.",
  subagent:
    "This thread is a subagent, so it cannot watch CI runs. Finish your task and report the run to your parent thread instead.",
  unreadable: "No GitHub account T3 Code can use may read that run, or it does not exist.",
  failed: "The run could not be read or watched right now. Try again.",
} as const;

export class CiRunWatchError extends Schema.TaggedError<CiRunWatchError>()("CiRunWatchError", {
  reason: Schema.Literals(["thread-not-found", "subagent", "unreadable", "failed"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return WATCH_FAILURE[this.reason];
  }
}

export class CiRunWatchService extends Context.Service<
  CiRunWatchService,
  {
    /** A run that already ended is returned as it is, without a watch. */
    readonly watch: (
      threadId: ThreadId,
      key: CiRunKey,
    ) => Effect.Effect<WorkflowRun, CiRunWatchError>;
    readonly unwatch: (threadId: ThreadId, key: CiRunKey) => Effect.Effect<void, CiRunWatchError>;
    readonly jobs: (input: CiRunJobsInput) => Effect.Effect<CiRunJobsResult, CiRunJobsError>;
  }
>()("t3/ciRuns/CiRunWatchService") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const source = yield* CiRunSource.CiRunSource;
  const random = yield* SecureRandom.SecureRandom;

  const failed = (cause: unknown) => new CiRunWatchError({ reason: "failed", cause });
  const commandId = (threadId: ThreadId) =>
    random.uuidV4().pipe(
      Effect.orDie,
      Effect.map((uuid) => CommandId.make(`server:ci-run-watch:${threadId}:${uuid}`)),
    );

  return CiRunWatchService.of({
    watch: Effect.fn("CiRunWatchService.watch")(function* (threadId, key) {
      const thread = yield* engine.getThreadShell(threadId).pipe(Effect.mapError(failed));
      if (thread === null || thread.deletedAt !== null) {
        return yield* new CiRunWatchError({ reason: "thread-not-found" });
      }
      if (thread.lineage.relationshipToParent === "subagent") {
        return yield* new CiRunWatchError({ reason: "subagent" });
      }
      const run = yield* source.read(key).pipe(
        Effect.mapError(
          (cause: WorkflowRunError) =>
            new CiRunWatchError({
              reason: cause.reason === "unreadable" ? "unreadable" : "failed",
              cause,
            }),
        ),
      );
      if (run.status === "completed") return run;
      yield* engine
        .dispatch({
          type: "thread.ci-runs.watch",
          commandId: yield* commandId(threadId),
          threadId,
          runs: [threadCiRunOf(run, DateTime.formatIso(yield* DateTime.now))],
        })
        .pipe(Effect.mapError(failed));
      return run;
    }),
    unwatch: Effect.fn("CiRunWatchService.unwatch")(function* (threadId, key) {
      yield* engine
        .dispatch({
          type: "thread.ci-run.unwatch",
          commandId: yield* commandId(threadId),
          threadId,
          host: key.host,
          repository: key.repository,
          runId: key.runId,
        })
        .pipe(Effect.mapError(failed));
    }),
    jobs: Effect.fn("CiRunWatchService.jobs")(function* (input) {
      const thread = yield* engine
        .getThreadShell(input.threadId)
        .pipe(Effect.mapError((cause) => new CiRunJobsError({ reason: "failed", cause })));
      const row = thread?.ciRuns?.find((run) => ciRunKeyOf(run) === ciRunKeyOf(input));
      // Reading any run named by a client would lend it the server's GitHub account.
      if (row === undefined) return yield* new CiRunJobsError({ reason: "not-tracked" });
      const jobs = yield* source.jobs(row).pipe(
        Effect.mapError(
          (cause) =>
            new CiRunJobsError({
              reason: cause.reason === "unreadable" ? "unreadable" : "failed",
              cause,
            }),
        ),
      );
      return { jobs };
    }),
  });
});

export const layer = Layer.effect(CiRunWatchService, make);

export const layerLive = layer.pipe(Layer.provide(CiRunSource.layer));
