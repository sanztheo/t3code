import {
  ThreadActionStepsError,
  type ThreadActionStepsInput,
  type ThreadActionStepsResult,
} from "@t3tools/contracts/threadAction";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { actionPaths } from "./actionProgram.ts";
import { ACTION_ID, NOTHING_ANNOUNCED, readAnnouncement } from "./announcement.ts";
import { readAnnouncementFile } from "./announcementFile.ts";

export class ThreadActionService extends Context.Service<
  ThreadActionService,
  {
    /** The steps a tool announced, which its row on the thread leaves out. */
    readonly steps: (
      input: ThreadActionStepsInput,
    ) => Effect.Effect<ThreadActionStepsResult, ThreadActionStepsError>;
  }
>()("t3/actions/ThreadActionService") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const path = yield* Path.Path;
  const { log } = actionPaths((yield* ServerConfig.ServerConfig).stateDir, path);

  return ThreadActionService.of({
    steps: Effect.fn("ThreadActionService.steps")(function* ({ threadId, actionId }) {
      const thread = yield* engine
        .getThreadShell(threadId)
        .pipe(Effect.mapError((cause) => new ThreadActionStepsError({ reason: "failed", cause })));
      const row = thread?.actions?.find((action) => action.id === actionId);
      if (row === undefined) return yield* new ThreadActionStepsError({ reason: "not-tracked" });
      if (!row.announced || !ACTION_ID.test(actionId)) return { steps: [] };
      const file = yield* readAnnouncementFile(path.join(log, actionId), 0);
      if (file === null) return { steps: [] };
      const said = readAnnouncement(NOTHING_ANNOUNCED, file.text, yield* Clock.currentTimeMillis);
      const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
      return {
        steps: said.steps.map(({ name, startedAt, endedAt }) => ({
          name,
          startedAt: iso(startedAt),
          // A tool that died left its last step open.
          endedAt: endedAt === null ? row.endedAt : iso(endedAt),
        })),
      };
    }),
  });
});

export const layer = Layer.effect(ThreadActionService, make);
