import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadAction } from "@t3tools/contracts/threadAction";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { formatWorkingDurationLabel } from "@t3tools/client-runtime/state/models";
import * as Equal from "effect/Equal";
import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { T, msg, useGT, useMessages } from "gt-react";
import { memo, useState, type ReactElement } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import type { MessageResolver } from "~/i18n/messages";
import { useEnvironmentQuery } from "~/state/query";
import { threadActionEnvironment } from "~/state/threadActions";
import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  ACTION_TONES,
  ActionStep,
  ActionTime,
  ToneIcon,
  updateActionsView,
} from "./ThreadDetailsActionParts";

const SILENT_AFTER_MS = 5 * 60_000;

export interface ActionNode {
  readonly action: ThreadAction;
  readonly children: ReadonlyArray<ActionNode>;
}

/** An action goes under its parent, unless the list no longer holds that parent. */
export function actionTree(actions: ReadonlyArray<ThreadAction>): ReadonlyArray<ActionNode> {
  const ids = new Set(actions.map((action) => action.id));
  const nodeOf = (action: ThreadAction): ActionNode => ({
    action,
    children: actions.filter((child) => child.parentId === action.id).map(nodeOf),
  });
  return actions.filter(({ parentId }) => parentId === null || !ids.has(parentId)).map(nodeOf);
}

export const actionKey = (action: ThreadAction) => `action:${action.id}`;

/** Where a running action is, or how one ended. Null when its icon says it all. */
function describeAction(action: ThreadAction, m: MessageResolver): string | null {
  const { state, step, note, exitCode } = action;
  const label = m(ACTION_TONES[state].label);
  switch (state) {
    case "running":
      return step;
    case "succeeded":
      return note;
    case "warned":
      return note ?? label;
    case "failed":
      if (action.announcedEnd === "ok") return m(msg("Announced success, but the command failed"));
      return note ?? (exitCode ? m(msg`Failed, code ${{ code: exitCode }}`) : label);
    case "stopped":
      return step === null ? label : m(msg`Stopped at “${{ step }}”`);
    case "interrupted":
      return step === null ? label : m(msg`Tracking interrupted at “${{ step }}”`);
    case "unknown":
      return step === null ? label : m(msg`Outcome unknown after “${{ step }}”`);
    case "finished":
    case "relayed":
      return label;
  }
}

/** The host of a web address, and null for anything a link must not open. */
function siteOf(url: string | null) {
  const parsed = url === null ? null : URL.parse(url);
  return parsed?.protocol === "https:" || parsed?.protocol === "http:" ? parsed.host : null;
}

/** Follows the minute tick itself, so a quiet row alone re-renders on it. */
function LastNews({
  environmentId,
  updatedAt,
}: {
  readonly environmentId: EnvironmentId;
  readonly updatedAt: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const now = toServerClock(environmentId, Date.parse(`${useNowMinute()}:00.000Z`));
  const silentMs = now - Date.parse(updatedAt);
  if (silentMs <= SILENT_AFTER_MS) return null;
  const age = formatWorkingDurationLabel(silentMs, m);
  return <span className="block text-muted-foreground/60">{gt`Last news ${{ age }} ago`}</span>;
}

function ActionDetails({
  environmentId,
  threadId,
  action,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly action: ThreadAction;
}) {
  const target = { environmentId, input: { threadId, actionId: action.id } };
  const running = action.state === "running";
  const query = useEnvironmentQuery(
    running ? threadActionEnvironment.liveSteps(target) : threadActionEnvironment.steps(target),
  );
  // The last answer stays while the finished action is read once more.
  const [shown, setShown] = useState(query.data);
  if (query.data !== null && query.data !== shown) setShown(query.data);
  const steps = (query.data ?? shown)?.steps;
  const site = siteOf(action.url);
  return (
    <div className="ps-8 pe-2.5 pb-1.5">
      {steps !== undefined && steps.length > 0 ? (
        <ol className="flex flex-col">
          {steps.map((step, index) => {
            // A tool only names its next step, so how it ended belongs to the last one.
            const current = index === steps.length - 1 && !(running && step.endedAt !== null);
            return (
              <ActionStep
                key={`${step.startedAt}:${step.name}`}
                environmentId={environmentId}
                tone={current || action.state === "succeeded" ? action.state : "passed"}
                name={step.name}
                startedAt={step.startedAt}
                completedAt={step.endedAt ?? action.endedAt}
              />
            );
          })}
        </ol>
      ) : (
        <p className="py-0.5 text-muted-foreground/60">
          {query.error !== null ? (
            <T>The steps could not be read.</T>
          ) : steps === undefined ? (
            <T>Reading steps…</T>
          ) : (
            <T>No steps announced</T>
          )}
        </p>
      )}
      <div className="mt-0.5 flex flex-wrap items-center justify-between gap-x-2">
        {site === null ? null : (
          <a
            href={action.url!}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-w-0 items-center gap-1 py-0.5 text-muted-foreground hover:text-foreground [&>svg]:size-3 [&>svg]:shrink-0"
          >
            <span className="min-w-0 truncate">{site}</span>
            <ExternalLinkIcon aria-hidden />
          </a>
        )}
        <span className="py-0.5 text-muted-foreground/60">
          <T>Announced by the tool</T>
        </span>
      </div>
    </div>
  );
}

function ActionRowContent({
  environmentId,
  action,
  title,
  open,
}: {
  readonly environmentId: EnvironmentId;
  readonly action: ThreadAction;
  readonly title: string;
  readonly open: boolean;
}) {
  const m = useMessages();
  const { state, progress } = action;
  const running = state === "running";
  const detail = describeAction(action, m);
  const counter =
    progress === null || state === "succeeded" || state === "relayed"
      ? null
      : `${progress.done}/${progress.total}`;
  return (
    <>
      <ToneIcon tone={state} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-start gap-2">
          <span
            className={cn(
              "min-w-0 flex-1",
              open ? "wrap-anywhere" : "truncate",
              state === "relayed" ? "text-muted-foreground/60" : "text-foreground/90",
            )}
          >
            <span className="sr-only">{m(ACTION_TONES[state].label)}: </span>
            {title}
          </span>
          <ActionTime
            environmentId={environmentId}
            startedAt={action.startedAt}
            completedAt={action.endedAt}
            running={running}
          />
        </span>
        {detail === null && counter === null ? null : (
          <span className="flex min-w-0 items-start gap-2 text-muted-foreground">
            {detail === null ? null : (
              <span
                className={cn(
                  "min-w-0 flex-1",
                  open ? "wrap-anywhere" : "line-clamp-2",
                  state === "failed" && "text-destructive-foreground",
                  state === "warned" && "text-warning-foreground",
                  state === "relayed" && "text-muted-foreground/60",
                )}
              >
                {detail}
              </span>
            )}
            {counter === null ? null : (
              <span className="shrink-0 tabular-nums">
                {counter}
                {progress?.unit && (open || detail === null) ? ` ${progress.unit}` : null}
              </span>
            )}
          </span>
        )}
        {running && progress !== null ? (
          <span
            aria-hidden
            className="my-1 block h-0.75 overflow-hidden rounded-full bg-muted-foreground/20"
          >
            <span
              className="block h-full rounded-full bg-primary"
              style={{ width: `${Math.min(100, (progress.done / progress.total) * 100)}%` }}
            />
          </span>
        ) : null}
        {running && action.announced ? (
          <LastNews environmentId={environmentId} updatedAt={action.updatedAt} />
        ) : null}
      </span>
    </>
  );
}

// Each update of one action brings the whole list anew, so rows compare what they show.
export const ActionRow = memo(function ActionRow({
  environmentId,
  threadId,
  node: { action, children },
  openKey,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly node: ActionNode;
  readonly openKey: string | null;
}): ReactElement {
  const gt = useGT();
  const key = actionKey(action);
  const open = action.announced && openKey === key;
  const title =
    action.title ?? gt({ context: "a command an agent ran without naming it" })`Command`;
  const content = (
    <ActionRowContent environmentId={environmentId} action={action} title={title} open={open} />
  );
  return (
    <li>
      <div className="flex min-w-0 items-start hover:bg-black/[0.035] dark:hover:bg-white/[0.08]">
        {/* Only what a tool announced has steps or a link to open. */}
        <SharedTooltipTrigger
          label={title}
          side="left"
          render={
            action.announced ? (
              <button
                type="button"
                aria-expanded={open}
                className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 px-2.5 py-1 text-start"
                onClick={() => updateActionsView(threadId, { openKey: open ? null : key })}
              />
            ) : (
              <div className="flex min-w-0 flex-1 items-start gap-2 px-2.5 py-1" />
            )
          }
        >
          {content}
          {action.announced ? (
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "mt-0.5 size-3 shrink-0 text-muted-foreground transition-transform",
                open && "rotate-90",
              )}
            />
          ) : (
            <span aria-hidden className="size-3 shrink-0" />
          )}
        </SharedTooltipTrigger>
      </div>
      {open ? (
        <ActionDetails environmentId={environmentId} threadId={threadId} action={action} />
      ) : null}
      {children.length > 0 ? (
        <ul className="ms-4.25 border-s border-border/65">
          {children.map((child) => (
            <ActionRow
              key={child.action.id}
              environmentId={environmentId}
              threadId={threadId}
              node={child}
              openKey={openKey}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}, Equal.equals);
