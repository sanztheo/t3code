import type { CiRunKey } from "@t3tools/contracts/ciRun";
import * as Effect from "effect/Effect";

import { parseCiRunUrl } from "../../../ciRuns/ciRuns.ts";
import * as CiRunWatchService from "../../../ciRuns/CiRunWatchService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  CiRunTargetError,
  type CiRunTargetInput,
  CiRunThreadRequiredError,
  CiRunsToolkit,
} from "./tools.ts";

const targetOf = (input: CiRunTargetInput): CiRunKey | null => {
  if (input.url !== undefined) return parseCiRunUrl(input.url);
  if (input.runId === undefined || !/^[\w.-]+\/[\w.-]+$/u.test(input.repository ?? "")) return null;
  return { host: "github.com", repository: input.repository!, runId: input.runId };
};

const make = Effect.gen(function* () {
  const watches = yield* CiRunWatchService.CiRunWatchService;

  const locate = Effect.fn("CiRunsToolkit.locate")(function* (input: CiRunTargetInput) {
    const scope = yield* McpInvocationContext.requireMcpCapability("pull-requests");
    const threadId = input.threadId ?? scope.thread?.threadId;
    if (threadId === undefined) return yield* new CiRunThreadRequiredError();
    const key = targetOf(input);
    if (key === null) return yield* new CiRunTargetError();
    return { threadId, key };
  });

  return {
    watch_ci_run: McpToolAccess.writesThreads(
      (input) => [input.threadId],
      (input) =>
        Effect.gen(function* () {
          const { threadId, key } = yield* locate(input);
          const run = yield* watches.watch(threadId, key);
          return {
            host: run.host,
            repository: run.repository,
            runId: run.runId,
            name: run.name,
            watching: run.status !== "completed",
            conclusion: run.conclusion,
          };
        }),
    ),
    unwatch_ci_run: McpToolAccess.writesThreads(
      (input) => [input.threadId],
      (input) =>
        Effect.gen(function* () {
          const { threadId, key } = yield* locate(input);
          yield* watches.unwatch(threadId, key);
          return { ...key, watching: false as const };
        }),
    ),
  } satisfies McpToolAccess.Handlers<typeof CiRunsToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(CiRunsToolkit, make);
