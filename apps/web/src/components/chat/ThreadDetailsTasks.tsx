import type { OrchestrationV2PlanStep } from "@t3tools/contracts/orchestrationV2";
import { CheckIcon, ChevronDownIcon, CircleDotIcon, CircleIcon, ListIcon } from "lucide-react";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { create } from "zustand";

import { textDirection } from "~/textDirection";
import { cn } from "../../lib/utils";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { type TaskListPlan } from "../../session-logic";
import { Button } from "../ui/button";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const STATUS_LABEL = {
  pending: msg({ context: "task step that has not started" })`Pending`,
  running: msg("Running"),
  completed: msg("Completed"),
} satisfies Record<OrchestrationV2PlanStep["status"], string | Msg>;

type StepStatus = OrchestrationV2PlanStep["status"];
type TaskFilter = StepStatus | "all";
const FILTER_ORDER = [
  "running",
  "pending",
  "completed",
] as const satisfies ReadonlyArray<StepStatus>;

interface TasksView {
  readonly expanded: boolean;
  readonly filter: TaskFilter;
}
const DEFAULT_VIEW: TasksView = { expanded: false, filter: "all" };

// Kept outside the component: the section unmounts when the list empties, the card switches
// between inline and popover, or its neighbors regroup, and the user's choice must outlive that.
const useTasksViewStore = create<{ readonly byThread: Readonly<Record<string, TasksView>> }>()(
  () => ({ byThread: {} }),
);

function updateTasksView(threadId: string, change: Partial<TasksView>) {
  useTasksViewStore.setState(({ byThread }) => ({
    byThread: { ...byThread, [threadId]: { ...(byThread[threadId] ?? DEFAULT_VIEW), ...change } },
  }));
}

function StepIcon({ status }: { readonly status: StepStatus }) {
  return status === "completed" ? (
    <CheckIcon className="text-success" />
  ) : status === "running" ? (
    <CircleDotIcon className="text-primary" />
  ) : (
    <CircleIcon className="text-muted-foreground/40" />
  );
}

/** The agent's latest task list; collapsed, or in a short card, it keeps only the current step. */
export function ThreadDetailsTasks({
  plan,
  compact,
}: {
  readonly plan: TaskListPlan;
  readonly compact: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { expanded, filter } = useTasksViewStore(
    (state) => state.byThread[plan.threadId] ?? DEFAULT_VIEW,
  );
  const counts = { running: 0, pending: 0, completed: 0 } satisfies Record<StepStatus, number>;
  for (const step of plan.steps) counts[step.status] += 1;
  const done = counts.completed;
  const current =
    plan.steps.find((step) => step.status === "running") ??
    plan.steps.find((step) => step.status === "pending");
  const shownSteps = expanded
    ? plan.steps.filter((step) => filter === "all" || step.status === filter)
    : current
      ? [current]
      : [];
  const count = (
    <span
      className={cn(
        "text-2xs font-medium tabular-nums",
        done === plan.steps.length ? "text-success-foreground" : "text-muted-foreground",
      )}
    >
      {done}/{plan.steps.length}
    </span>
  );

  if (compact) {
    const label = current?.text ?? gt`All done`;
    return (
      <ThreadDetailsSection
        headingId="thread-details-tasks-heading"
        title={gt`Tasks`}
        showHeading={false}
        data-thread-details-compact-rows
      >
        <div className="flex h-6 min-w-0 items-center gap-2 px-2.5 text-xs">
          <span className="shrink-0 text-muted-foreground">{gt`Tasks`}</span>
          <span
            className="min-w-0 flex-1 truncate text-left text-foreground/80"
            dir={textDirection(label)}
          >
            {label}
          </span>
          {count}
        </div>
      </ThreadDetailsSection>
    );
  }

  return (
    <ThreadDetailsSection
      headingId="thread-details-tasks-heading"
      title={gt`Tasks`}
      actions={
        <Button
          variant="ghost-muted"
          size="micro"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? gt`Collapse tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
              : gt`Expand tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
          }
          onClick={() => updateTasksView(plan.threadId, { expanded: !expanded })}
        >
          {count}
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
          />
        </Button>
      }
    >
      <div aria-hidden className="mx-2.5 mb-2 flex h-0.75 gap-0.5 overflow-hidden rounded-full">
        {FILTER_ORDER.map((status) =>
          counts[status] > 0 ? (
            <div
              key={status}
              className={cn(
                "h-full",
                status === "completed"
                  ? "bg-success"
                  : status === "running"
                    ? "bg-primary"
                    : "bg-muted-foreground/35",
              )}
              style={{ flexGrow: counts[status] }}
            />
          ) : null,
        )}
      </div>
      {expanded ? (
        <div
          role="group"
          aria-labelledby="thread-details-tasks-heading"
          data-thread-details-task-filters
          className="flex gap-1 px-2.5 pb-1.5"
        >
          {(["all", ...FILTER_ORDER] as const).map((status) => {
            const label = status === "all" ? gt`Tasks` : m(STATUS_LABEL[status]);
            const pressed = filter === status;
            return (
              <Button
                key={status}
                variant="ghost-muted"
                size="micro"
                title={label}
                aria-pressed={pressed}
                data-pressed={pressed ? "" : undefined}
                disabled={status !== "all" && !pressed && counts[status] === 0}
                onClick={() => updateTasksView(plan.threadId, { filter: pressed ? "all" : status })}
              >
                {status === "all" ? <ListIcon /> : <StepIcon status={status} />}
                <span className="sr-only">{label} </span>
                <span className="tabular-nums">
                  {status === "all" ? plan.steps.length : counts[status]}
                </span>
              </Button>
            );
          })}
        </div>
      ) : null}
      <ul
        data-thread-details-task-list
        aria-keyshortcuts="Space Shift+Space"
        className="relative flex max-h-48 flex-col overflow-y-auto text-xs"
      >
        {shownSteps.length === 0 ? (
          <li className="px-2.5 py-1 text-muted-foreground/60">
            {expanded ? gt`Nothing under these filters` : gt`All done`}
          </li>
        ) : null}
        {shownSteps.map((step) => (
          <li key={step.id} className="flex min-w-0 items-start gap-2 px-2.5 py-1">
            <span aria-hidden className="flex h-4 shrink-0 items-center [&>svg]:size-3.5">
              <StepIcon status={step.status} />
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 wrap-anywhere",
                step.status === "completed"
                  ? "text-muted-foreground/60"
                  : step.status === "running"
                    ? "text-foreground/90"
                    : "text-muted-foreground",
              )}
            >
              <span className="sr-only">{m(STATUS_LABEL[step.status])}: </span>
              {step.text}
            </span>
            {step.durationMs !== undefined ? (
              <span className="shrink-0 text-3xs/4 text-muted-foreground/50 tabular-nums">
                {formatDuration(step.durationMs, m)}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </ThreadDetailsSection>
  );
}
