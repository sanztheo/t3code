import { PositiveInt, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { CiRunConclusion, CiRunKey } from "@t3tools/contracts/ciRun";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { McpCapabilityUnavailableError } from "@t3tools/contracts/previewAutomation";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import { CiRunWatchError } from "../../../ciRuns/CiRunWatchService.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  Orchestrator.OrchestratorV2,
];

export class CiRunTargetError extends Schema.TaggedError<CiRunTargetError>()(
  "CiRunTargetError",
  {},
) {
  override get message(): string {
    return "Pass url (https://HOST/OWNER/REPO/actions/runs/ID), or repository and runId.";
  }
}

export class CiRunThreadRequiredError extends Schema.TaggedError<CiRunThreadRequiredError>()(
  "CiRunThreadRequiredError",
  {},
) {
  override get message(): string {
    return "Pass threadId: this MCP client is not running inside a T3 thread.";
  }
}

const CiRunToolError = Schema.Union([
  McpCapabilityUnavailableError,
  OrchestratorMcpFailure,
  CiRunTargetError,
  CiRunThreadRequiredError,
  CiRunWatchError,
]);

export const CiRunTargetInput = Schema.Struct({
  url: Schema.optional(TrimmedNonEmptyString.annotate({ description: "The run's web URL." })),
  repository: Schema.optional(
    TrimmedNonEmptyString.annotate({ description: '"OWNER/REPO", with runId.' }),
  ),
  runId: Schema.optional(PositiveInt),
  threadId: Schema.optional(
    ThreadId.annotate({ description: "Thread to act on. Omit for this thread." }),
  ),
});
export type CiRunTargetInput = typeof CiRunTargetInput.Type;

const WatchCiRunTool = Tool.make("watch_ci_run", {
  description:
    "Follow a GitHub Actions run of any repository for this thread. T3 wakes you at its first failed job, with the log, or when it succeeds, so end your turn instead of polling. Runs your commands start or name are followed already.",
  parameters: CiRunTargetInput,
  success: Schema.Struct({
    ...CiRunKey.fields,
    name: Schema.String,
    watching: Schema.Boolean.annotate({ description: "False when the run had already ended." }),
    conclusion: Schema.NullOr(CiRunConclusion),
  }),
  failure: CiRunToolError,
  dependencies,
})
  .annotate(Tool.Title, "Watch CI run")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromSubagents);

const UnwatchCiRunTool = Tool.make("unwatch_ci_run", {
  description: "Stop following a GitHub Actions run for this thread. The run itself goes on.",
  parameters: CiRunTargetInput,
  success: Schema.Struct({ ...CiRunKey.fields, watching: Schema.Literal(false) }),
  failure: CiRunToolError,
  dependencies,
})
  .annotate(Tool.Title, "Stop watching CI run")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromSubagents);

export const CiRunsToolkit = Toolkit.make(WatchCiRunTool, UnwatchCiRunTool);
