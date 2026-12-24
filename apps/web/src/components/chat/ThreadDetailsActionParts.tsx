import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadActionState } from "@t3tools/contracts/threadAction";
import { secondTick, toServerClock } from "@t3tools/client-runtime/clock";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import {
  CircleAlertIcon,
  CircleArrowRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  CircleMinusIcon,
  CircleQuestionMarkIcon,
  CircleSlashIcon,
  CircleStopIcon,
  CircleXIcon,
} from "lucide-react";
import { msg, useMessages, type Msg } from "gt-react";
import { useSyncExternalStore, type ReactNode } from "react";
import { create } from "zustand";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { visibleClock } from "~/lib/visibleClock";
import { cn } from "../../lib/utils";

/**
 * The states of an action, the two that only a GitHub run, job or step has, and `passed`: a step the
 * tool left for the next one, which does not say the step succeeded.
 */
export type ActionTone = ThreadActionState | "queued" | "skipped" | "passed";

export const ACTION_TONES = {
  running: {
    icon: <CircleDotIcon className="text-primary" />,
    bar: "bg-primary",
    label: msg("Running"),
  },
  queued: {
    icon: <CircleIcon className="text-muted-foreground/40" />,
    bar: "bg-muted-foreground/35",
    label: msg({ context: "CI run or job that has not started" })`Queued`,
  },
  succeeded: {
    icon: <CircleCheckIcon className="text-success" />,
    bar: "bg-success",
    label: msg({ context: "CI run or job state" })`Succeeded`,
  },
  warned: {
    icon: <CircleAlertIcon className="text-warning" />,
    bar: "bg-warning",
    label: msg({ context: "state of a command or tool run" })`Finished with a warning`,
  },
  failed: {
    icon: <CircleXIcon className="text-destructive" />,
    bar: "bg-destructive",
    label: msg({ context: "CI run or job state" })`Failed`,
  },
  skipped: {
    icon: <CircleSlashIcon className="text-muted-foreground/60" />,
    bar: "bg-muted-foreground/60",
    label: msg({ context: "CI run or job that was cancelled or skipped" })`Not finished`,
  },
  // Exit code 0 does not prove success, so this one is never green nor a check.
  finished: {
    icon: <CircleMinusIcon className="text-muted-foreground/60" />,
    bar: "bg-muted-foreground/60",
    label: msg({ context: "state of a command: it ended, success unproven" })`Finished`,
  },
  passed: {
    icon: <CircleCheckIcon className="text-muted-foreground/60" />,
    bar: "bg-muted-foreground/60",
    label: msg({ context: "state of a command: it ended, success unproven" })`Finished`,
  },
  stopped: {
    icon: <CircleStopIcon className="text-muted-foreground/60" />,
    bar: "bg-muted-foreground/60",
    label: msg({ context: "state of a command or tool run: someone stopped it" })`Stopped`,
  },
  interrupted: {
    icon: <CircleDashedIcon className="text-muted-foreground/60" />,
    bar: "bg-muted-foreground/60",
    label: msg({ context: "state of a command or tool run" })`Tracking interrupted`,
  },
  unknown: {
    icon: <CircleQuestionMarkIcon className="text-muted-foreground/60" />,
    bar: "bg-muted-foreground/60",
    label: msg({ context: "state of a command or tool run: how it ended" })`Outcome unknown`,
  },
  relayed: {
    icon: <CircleArrowRightIcon className="text-muted-foreground/40" />,
    bar: "bg-muted-foreground/60",
    label: msg({ context: "state of a tool run" })`Continued by the next action`,
  },
} satisfies Record<ActionTone, { icon: ReactNode; bar: string; label: string | Msg }>;

/** What the list can be narrowed to. `finished` holds every end that has no chip of its own. */
export const ACTION_GROUPS = [
  "running",
  "failed",
  "warned",
  "succeeded",
  "finished",
] as const satisfies ReadonlyArray<ActionTone>;
export type ActionGroup = (typeof ACTION_GROUPS)[number];

interface ActionsView {
  readonly collapsed: boolean;
  /** The key of the run or action shown open. */
  readonly openKey: string | null;
  readonly filter: ActionGroup | "all";
}
const DEFAULT_VIEW: ActionsView = { collapsed: false, openKey: null, filter: "all" };

// Outlives the section, which unmounts when the card switches between inline and popover.
const useActionsViewStore = create<{ readonly byThread: Readonly<Record<string, ActionsView>> }>()(
  () => ({ byThread: {} }),
);

export const useActionsView = (threadId: string) =>
  useActionsViewStore((state) => state.byThread[threadId] ?? DEFAULT_VIEW);

export function updateActionsView(threadId: string, change: Partial<ActionsView>) {
  useActionsViewStore.setState(({ byThread }) => ({
    byThread: { ...byThread, [threadId]: { ...(byThread[threadId] ?? DEFAULT_VIEW), ...change } },
  }));
}

export function ToneIcon({ tone }: { readonly tone: ActionTone }) {
  return (
    <span aria-hidden className="flex h-4 shrink-0 items-center [&>svg]:size-3.5">
      {ACTION_TONES[tone].icon}
    </span>
  );
}

/** Ticks by itself, so a running row alone re-renders each second. */
function RunningTime({
  environmentId,
  startedMs,
}: {
  readonly environmentId: EnvironmentId;
  readonly startedMs: number;
}) {
  const m = useMessages();
  const readSeconds = () =>
    Math.max(
      1,
      Math.floor((toServerClock(environmentId, secondTick.getSnapshot()) - startedMs) / 1_000),
    );
  const clock = visibleClock(secondTick, useOwnerWindow());
  const seconds = useSyncExternalStore(clock.subscribe, readSeconds, readSeconds);
  return formatDuration(seconds * 1_000, m);
}

export function ActionTime({
  environmentId,
  startedAt,
  completedAt,
  running,
}: {
  readonly environmentId: EnvironmentId;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly running: boolean;
}) {
  const m = useMessages();
  if (startedAt === null || (!running && completedAt === null)) return null;
  const startedMs = Date.parse(startedAt);
  return (
    <span className="shrink-0 text-3xs/4 text-muted-foreground/50 tabular-nums">
      {running ? (
        <RunningTime environmentId={environmentId} startedMs={startedMs} />
      ) : (
        // GitHub times steps to the second, so a quick one reads as zero.
        formatDuration(Math.max(1_000, Date.parse(completedAt!) - startedMs), m)
      )}
    </span>
  );
}

const STEP_TEXT_CLASS: Partial<Record<ActionTone, string>> = {
  running: "text-foreground/90",
  failed: "text-foreground/90",
  warned: "text-foreground/90",
  succeeded: "text-muted-foreground",
  passed: "text-muted-foreground",
};

/** One step of a job or an action, in the rail under it. */
export function ActionStep({
  environmentId,
  tone,
  name,
  startedAt,
  completedAt,
}: {
  readonly environmentId: EnvironmentId;
  readonly tone: ActionTone;
  readonly name: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}) {
  const m = useMessages();
  return (
    <li className="flex min-w-0 items-start gap-2 py-0.5">
      <ToneIcon tone={tone} />
      <span
        className={cn(
          "min-w-0 flex-1 wrap-anywhere",
          STEP_TEXT_CLASS[tone] ?? "text-muted-foreground/60",
        )}
      >
        <span className="sr-only">{m(ACTION_TONES[tone].label)}: </span>
        {name}
      </span>
      <ActionTime
        environmentId={environmentId}
        startedAt={startedAt}
        completedAt={completedAt}
        running={tone === "running"}
      />
    </li>
  );
}
