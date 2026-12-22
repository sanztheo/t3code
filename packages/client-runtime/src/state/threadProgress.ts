import type {
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ThreadTaskProgress,
} from "@t3tools/contracts/orchestrationV2";
import {
  backgroundWorkHoldsCompletion,
  isPullRequestWatchTask,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import type { EnvironmentThreadShell } from "./models.ts";
import { resolveThreadListStatus, type ThreadListStatusInput } from "./threadStatus.ts";

/** What moves an open thread next. */
export type ThreadProgressWait =
  | { readonly kind: "user" }
  | { readonly kind: "ci"; readonly startedAt: string }
  | { readonly kind: "agents"; readonly count: number }
  | {
      readonly kind: "background";
      readonly work: OrchestrationV2PendingBackgroundTask["kind"] | "pull_request";
    }
  | { readonly kind: "working" };

export interface ThreadProgress {
  /** Null when the thread has no task list. */
  readonly tasks: OrchestrationV2ThreadTaskProgress | null;
  readonly waitsOn: ThreadProgressWait;
}

/**
 * A thread's progress while something in it can still move, else null. Open steps alone never
 * keep it: a list abandoned on an idle thread has nothing left to finish it. Commands and monitors
 * the agent did not say it awaits are often a dev server, so they count only beside a running step.
 */
export function resolveThreadProgress(
  thread: ThreadListStatusInput &
    Pick<EnvironmentThreadShell, "ciRuns" | "runningSubagentCount" | "taskProgress">,
): ThreadProgress | null {
  const tasks = thread.taskProgress ?? null;
  const progress = (waitsOn: ThreadProgressWait): ThreadProgress => ({ tasks, waitsOn });
  const status = resolveThreadListStatus(thread);
  switch (status) {
    case "approval":
    case "input":
    case "action":
    case "request":
      return progress({ kind: "user" });
    case "connecting":
    case "reconnecting":
    case "offline":
      return null;
    default:
  }
  const ciRunStartedAt = (thread.ciRuns ?? []).reduce<string | null>((oldest, run) => {
    const startedAt = run.startedAt ?? run.addedAt;
    return run.watching && (oldest === null || startedAt < oldest) ? startedAt : oldest;
  }, null);
  if (ciRunStartedAt !== null) return progress({ kind: "ci", startedAt: ciRunStartedAt });
  const agents = thread.runningSubagentCount ?? 0;
  if (agents > 0) return progress({ kind: "agents", count: agents });
  const background = thread.pendingBackgroundTasks ?? [];
  const task =
    background.find((candidate) => backgroundWorkHoldsCompletion([candidate])) ??
    ((tasks?.running ?? 0) > 0 ? background[0] : undefined);
  if (task !== undefined) {
    return progress({
      kind: "background",
      work: isPullRequestWatchTask(task) ? "pull_request" : task.kind,
    });
  }
  return status === "preparing" || status === "working" || status === "waiting"
    ? progress({ kind: "working" })
    : null;
}
