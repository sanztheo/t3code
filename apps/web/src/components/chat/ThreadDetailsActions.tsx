import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadCiRun } from "@t3tools/contracts/ciRun";
import type { ThreadAction } from "@t3tools/contracts/threadAction";
import { ChevronDownIcon } from "lucide-react";
import { useGT } from "gt-react";

import { useQuietThreadShellSelector } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  ACTION_TONES,
  type ActionTone,
  updateActionsView,
  useActionsView,
} from "./ThreadDetailsActionParts";
import { ActionRow, actionKey, type ActionNode, actionTree } from "./ThreadDetailsActionRow";
import { CiRunRow, isUnderWay, runKey, runTone } from "./ThreadDetailsCiRuns";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

// Tones that share a color share a segment.
const BAR_ORDER = [
  ...new Set(
    (["succeeded", "warned", "failed", "finished", "running", "queued"] satisfies ActionTone[]).map(
      (tone) => ACTION_TONES[tone].bar,
    ),
  ),
];

type Row =
  | { readonly since: string; readonly run: ThreadCiRun }
  | { readonly since: string; readonly node: ActionNode };

/** Newest first: what just started is what is being waited for. */
const newestFirst = (
  runs: ReadonlyArray<ThreadCiRun>,
  actions: ReadonlyArray<ThreadAction>,
): ReadonlyArray<Row> =>
  [
    ...runs.map((run): Row => ({ since: run.addedAt, run })),
    ...actionTree(actions).map((node): Row => ({ since: node.action.startedAt, node })),
  ]
    .toReversed()
    .toSorted((left, right) => Date.parse(right.since) - Date.parse(left.since));

/** What runs in a row. A child can outlive its parent. */
function runningIn(row: Row): Row | undefined {
  if ("run" in row) return isUnderWay(row.run) ? row : undefined;
  if (row.node.action.state === "running") return row;
  return row.node.children.flatMap((node) => runningIn({ since: row.since, node }) ?? [])[0];
}

export function ActionsSection({
  environmentId,
  threadId,
  runs,
  actions,
  compact,
  onStopWatching,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly runs: ReadonlyArray<ThreadCiRun>;
  readonly actions: ReadonlyArray<ThreadAction>;
  readonly compact: boolean;
  readonly onStopWatching: ((run: ThreadCiRun) => void) | null;
}) {
  const gt = useGT();
  const { collapsed, openKey } = useActionsView(threadId);
  const title = gt({ context: "thread details item: GitHub runs, commands and tools" })`Actions`;
  const tones: ReadonlyArray<ActionTone> = [
    ...runs.map(runTone),
    ...actions.map((action) => action.state),
  ];
  const running =
    runs.filter(isUnderWay).length + actions.filter((action) => action.state === "running").length;
  const failed = tones.filter((tone) => tone === "failed").length;
  const summary = (
    <span
      className={cn(
        "text-2xs font-medium tabular-nums",
        running === 0 && failed > 0 ? "text-destructive-foreground" : "text-muted-foreground",
      )}
    >
      {running > 0
        ? gt`${{ count: running }} running`
        : failed > 0
          ? gt`${{ count: failed }} failed`
          : gt`${{ count: tones.length }} finished`}
    </span>
  );
  const rows = newestFirst(runs, actions);

  if (compact) {
    const shown = rows.flatMap((row) => runningIn(row) ?? [])[0] ?? rows[0];
    return (
      <ThreadDetailsSection
        headingId="thread-details-actions-heading"
        title={title}
        showHeading={false}
        data-thread-details-compact-rows
      >
        <div className="flex h-6 min-w-0 items-center gap-2 px-2.5 text-xs">
          <span className="shrink-0 text-muted-foreground">{title}</span>
          <span className="min-w-0 flex-1 truncate text-left text-foreground/80">
            {shown === undefined
              ? null
              : "run" in shown
                ? shown.run.name
                : (shown.node.action.title ??
                  gt({ context: "a command an agent ran without naming it" })`Command`)}
          </span>
          {summary}
        </div>
      </ThreadDetailsSection>
    );
  }

  const hasOpenRow =
    runs.some((run) => runKey(run) === openKey) ||
    actions.some((action) => actionKey(action) === openKey);
  return (
    <ThreadDetailsSection
      headingId="thread-details-actions-heading"
      title={title}
      actions={
        <Button
          variant="ghost-muted"
          size="micro"
          aria-expanded={!collapsed}
          aria-label={collapsed ? gt`Show actions` : gt`Hide actions`}
          onClick={() => updateActionsView(threadId, { collapsed: !collapsed })}
        >
          {summary}
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", collapsed && "-rotate-90")}
          />
        </Button>
      }
    >
      <div aria-hidden className="mx-2.5 mb-2 flex h-0.75 gap-0.5 overflow-hidden rounded-full">
        {BAR_ORDER.map((bar) => {
          const count = tones.filter((tone) => ACTION_TONES[tone].bar === bar).length;
          return count > 0 ? (
            <div key={bar} className={cn("h-full", bar)} style={{ flexGrow: count }} />
          ) : null;
        })}
      </div>
      {collapsed ? null : (
        // Five rows, and the edge of a sixth to say it scrolls. An action's row has a second line,
        // and an open row needs more room still.
        // Relative, or the absolute sr-only labels escape the list and stretch the card's scroll.
        <ul
          data-thread-details-action-list
          className={cn(
            "relative flex flex-col overflow-y-auto text-xs",
            hasOpenRow ? "max-h-72" : actions.length > 0 ? "max-h-52" : "max-h-33",
          )}
        >
          {rows.map((row) =>
            "run" in row ? (
              <CiRunRow
                key={runKey(row.run)}
                environmentId={environmentId}
                threadId={threadId}
                run={row.run}
                open={openKey === runKey(row.run)}
                onStopWatching={onStopWatching}
              />
            ) : (
              <ActionRow
                key={actionKey(row.node.action)}
                environmentId={environmentId}
                threadId={threadId}
                node={row.node}
                openKey={openKey}
              />
            ),
          )}
        </ul>
      )}
    </ThreadDetailsSection>
  );
}

const NO_RUNS: ReadonlyArray<ThreadCiRun> = [];
const NO_ACTIONS: ReadonlyArray<ThreadAction> = [];

/** What lasts in the thread: its GitHub Actions runs, long commands and announced tools. */
export function ThreadDetailsActions({
  environmentId,
  threadId,
  compact,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly compact: boolean;
}) {
  const threadRef = { environmentId, threadId };
  const runs = useQuietThreadShellSelector(threadRef, (shell) => shell?.ciRuns) ?? NO_RUNS;
  const actions = useQuietThreadShellSelector(threadRef, (shell) => shell?.actions) ?? NO_ACTIONS;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const unwatch = useAtomCommand(threadEnvironment.unwatchCiRun, { label: "CI run unwatch" });
  if (runs.length === 0 && actions.length === 0) return null;
  return (
    <ActionsSection
      environmentId={environmentId}
      threadId={threadId}
      runs={runs}
      actions={actions}
      compact={compact}
      onStopWatching={
        canOperate
          ? ({ host, repository, runId }) =>
              void unwatch({ environmentId, input: { threadId, host, repository, runId } })
          : null
      }
    />
  );
}
