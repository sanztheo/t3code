import {
  ThreadActionStepsError,
  type ThreadActionStepsInput,
  type ThreadActionStepsResult,
} from "@t3tools/contracts/threadAction";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";

export class ThreadActionService extends Context.Service<
  ThreadActionService,
  {
    readonly steps: (
      input: ThreadActionStepsInput,
    ) => Effect.Effect<ThreadActionStepsResult, ThreadActionStepsError>;
  }
>()("t3/actions/ThreadActionService") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;

  return ThreadActionService.of({
    steps: Effect.fn("ThreadActionService.steps")(function* (input) {
      const thread = yield* engine
        .getThreadShell(input.threadId)
        .pipe(Effect.mapError((cause) => new ThreadActionStepsError({ reason: "failed", cause })));
      if (!thread?.actions?.some((action) => action.id === input.actionId)) {
        return yield* new ThreadActionStepsError({ reason: "not-tracked" });
      }
      return { steps: [] };
    }),
  });
});

export const layer = Layer.effect(ThreadActionService, make);
