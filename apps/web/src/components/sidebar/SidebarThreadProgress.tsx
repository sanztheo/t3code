import { toServerClock } from "@t3tools/client-runtime/clock";
import { formatWorkingDurationLabel } from "@t3tools/client-runtime/state/models";
import type {
  ThreadProgress,
  ThreadProgressWait,
} from "@t3tools/client-runtime/state/thread-progress";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { n, part, plural, useGT, useMessages } from "gt-react";

import { cn } from "~/lib/utils";
import { useNowMinute } from "../../hooks/useNowMinute";

/** Subscribes to the minute tick itself, so only rows with an open run render on it. */
function CiRunWait(props: { environmentId: EnvironmentId; startedAt: string }) {
  const gt = useGT();
  const messages = useMessages();
  const now = toServerClock(props.environmentId, Date.parse(`${useNowMinute()}:00.000Z`));
  const age = formatWorkingDurationLabel(
    Math.max(60_000, now - Date.parse(props.startedAt)),
    messages,
  );
  return gt({ context: "a thread waits on a GitHub Actions run of this age" })`CI ${{ age }}`;
}

function WaitWord(props: { environmentId: EnvironmentId; waitsOn: ThreadProgressWait }) {
  const gt = useGT();
  const { waitsOn } = props;
  switch (waitsOn.kind) {
    case "user":
      return gt({ context: "what a thread waits on" })`waiting for you`;
    case "ci":
      return <CiRunWait environmentId={props.environmentId} startedAt={waitsOn.startedAt} />;
    case "agents":
      return gt`${plural(
        { count: waitsOn.count },
        { one: part`${n} agent`, other: part`${n} agents` },
      )}`;
    case "background":
      switch (waitsOn.work) {
        case "command":
          return gt({ context: "what a thread waits on" })`command`;
        case "monitor":
          return gt({ context: "what a thread waits on" })`monitor`;
        case "pull_request":
          return gt({ context: "what a thread waits on" })`pull request`;
        default:
          return gt({ context: "what a thread waits on" })`background`;
      }
    case "working":
      return gt({ context: "what a thread waits on: its own turn" })`working`;
  }
}

/**
 * A thread's task bar, count and what it waits for, on one line. The bar comes last in a reversed
 * wrapping line, so where all three do not fit it wraps out of sight and the word gets its room.
 */
export function SidebarThreadProgress(props: {
  environmentId: EnvironmentId;
  progress: ThreadProgress;
}) {
  const { tasks, waitsOn } = props.progress;
  const segments =
    tasks === null
      ? []
      : ([
          ["bg-success", tasks.completed],
          ["bg-primary", tasks.running],
          ["bg-muted-foreground/35", tasks.total - tasks.completed - tasks.running],
        ] as const);
  return (
    <span
      data-sidebar-progress
      className="flex h-4 min-w-0 flex-row-reverse flex-wrap content-start justify-end gap-x-2 overflow-hidden"
    >
      <span className="flex h-4 min-w-0 items-center gap-2">
        {tasks === null ? null : (
          <span className="shrink-0 text-sidebar-foreground/75 tabular-nums">
            {tasks.completed}/{tasks.total}
          </span>
        )}
        {waitsOn === null ? null : (
          <span
            className={cn(
              "min-w-0 truncate tabular-nums",
              waitsOn.kind === "user"
                ? "text-warning-foreground"
                : waitsOn.kind !== "working" && "text-info-foreground",
            )}
          >
            <WaitWord environmentId={props.environmentId} waitsOn={waitsOn} />
          </span>
        )}
      </span>
      {tasks === null ? null : (
        <span
          aria-hidden
          data-sidebar-progress-bar
          className="flex h-4 w-11.5 shrink-0 items-center"
        >
          <span className="flex h-0.75 flex-1 gap-0.5 overflow-hidden rounded-full">
            {segments.map(([color, steps]) =>
              steps > 0 ? (
                <span
                  key={color}
                  className={cn("h-full min-w-0.5 basis-0", color)}
                  style={{ flexGrow: steps }}
                />
              ) : null,
            )}
          </span>
        </span>
      )}
    </span>
  );
}
