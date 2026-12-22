import type {
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ThreadTaskProgress,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadAction } from "@t3tools/contracts/threadAction";
import {
  backgroundWorkHoldsCompletion,
  isPullRequestWatchTask,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import type { EnvironmentThreadShell } from "./models.ts";
import { resolveThreadListStatus, type ThreadListStatusInput } from "./threadStatus.ts";

/** What moves an open thread next. */
export type ThreadProgressWait =
  | { readonly kind: "user" }
  | {
      readonly kind: "action";
      readonly action: Pick<ThreadAction, "title" | "progress" | "startedAt">;
    }
  | { readonly kind: "ci"; readonly startedAt: string }
  | { readonly kind: "agents"; readonly count: number }
  | {
      readonly kind: "background";
      readonly work: OrchestrationV2PendingBackgroundTask["kind"] | "pull_request";
    }
  | { readonly kind: "working" };

export interface ThreadProgress {
  /** Null without a task list, and once every task on it is done. */
  readonly tasks: OrchestrationV2ThreadTaskProgress | null;
  /** Null on an idle thread, whose open tasks wait for the next message. */
  readonly waitsOn: ThreadProgressWait | null;
}

/**
 * A thread's open tasks and what moves it next, or null once neither is left. Commands and monitors
 * the agent did not say it awaits are often a dev server, so they count only beside a running step.
 */
export function resolveThreadProgress(
  thread: ThreadListStatusInput &
    Pick<EnvironmentThreadShell, "actions" | "ciRuns" | "runningSubagentCount" | "taskProgress"> &
    Partial<Pick<EnvironmentThreadShell, "settledOverride">>,
): ThreadProgress | null {
  const list = thread.taskProgress ?? null;
  const tasks = list !== null && list.completed < list.total ? list : null;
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
  // A command that announced nothing is often a dev server. Of the others, the one that counts says
  // the most; without a count, the oldest is the tool that started the rest.
  const announced = (thread.actions ?? []).filter(
    (action) => action.announced && action.state === "running",
  );
  const action =
    announced.find((candidate) => candidate.progress !== null) ??
    announced.sort((left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt))[0];
  if (action !== undefined) return progress({ kind: "action", action });
  const ciRunStartedAt = (thread.ciRuns ?? []).reduce<string | null>((oldest, run) => {
    const startedAt = run.startedAt ?? run.addedAt;
    return run.watching && !run.quiet && (oldest === null || startedAt < oldest)
      ? startedAt
      : oldest;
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
  if (status === "preparing" || status === "working" || status === "waiting") {
    return progress({ kind: "working" });
  }
  return tasks === null || thread.settledOverride === "settled" ? null : { tasks, waitsOn: null };
}
