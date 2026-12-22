import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CiRunJob, ThreadCiRun } from "@t3tools/contracts/ciRun";
import { secondTick, toServerClock } from "@t3tools/client-runtime/clock";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  CircleSlashIcon,
  CircleXIcon,
  ExternalLinkIcon,
} from "lucide-react";
import { T, msg, useGT, useMessages, type Msg } from "gt-react";
import { useState, useSyncExternalStore } from "react";
import { create } from "zustand";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { visibleClock } from "~/lib/visibleClock";
import { ciRunEnvironment } from "~/state/ciRuns";
import { useQuietThreadShellSelector } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

type CiTone = "running" | "queued" | "success" | "failed" | "neutral";
const TONE_LABEL = {
  running: msg("Running"),
  queued: msg({ context: "CI run or job that has not started" })`Queued`,
  success: msg({ context: "CI run or job state" })`Succeeded`,
  failed: msg({ context: "CI run or job state" })`Failed`,
  neutral: msg({ context: "CI run or job that was cancelled or skipped" })`Not finished`,
} satisfies Record<CiTone, string | Msg>;
const TONE_ICON = {
  running: <CircleDotIcon className="text-primary" />,
  queued: <CircleIcon className="text-muted-foreground/40" />,
  success: <CircleCheckIcon className="text-success" />,
  failed: <CircleXIcon className="text-destructive" />,
  neutral: <CircleSlashIcon className="text-muted-foreground/60" />,
} satisfies Record<CiTone, React.ReactNode>;
const BAR_ORDER = ["success", "failed", "neutral", "running", "queued"] as const;
const BAR_CLASS = {
  running: "bg-primary",
  queued: "bg-muted-foreground/35",
  success: "bg-success",
  failed: "bg-destructive",
  neutral: "bg-muted-foreground/60",
} satisfies Record<CiTone, string>;

const toneOf = ({
  status,
  conclusion,
}: {
  readonly status: ThreadCiRun["status"];
  readonly conclusion: ThreadCiRun["conclusion"];
}): CiTone =>
  status === "running" || status === "queued"
    ? status
    : conclusion === "success" || conclusion === "failed"
      ? conclusion
      : "neutral";

// A job already failed for good, whatever the others still do.
const runTone = (run: ThreadCiRun): CiTone => (run.failureTold ? "failed" : toneOf(run));
const isUnderWay = (run: ThreadCiRun) => run.status === "running" || run.status === "queued";
const runKey = (run: ThreadCiRun) => `${run.host}/${run.repository}#${run.runId}`;

interface CiRunsView {
  readonly collapsed: boolean;
  readonly openRun: string | null;
}
const DEFAULT_VIEW: CiRunsView = { collapsed: false, openRun: null };

// Outlives the section, which unmounts when the card switches between inline and popover.
const useCiRunsViewStore = create<{ readonly byThread: Readonly<Record<string, CiRunsView>> }>()(
  () => ({ byThread: {} }),
);

function updateCiRunsView(threadId: string, change: Partial<CiRunsView>) {
  useCiRunsViewStore.setState(({ byThread }) => ({
    byThread: { ...byThread, [threadId]: { ...(byThread[threadId] ?? DEFAULT_VIEW), ...change } },
  }));
}

function ToneIcon({ tone }: { readonly tone: CiTone }) {
  return (
    <span aria-hidden className="flex h-4 shrink-0 items-center [&>svg]:size-3.5">
      {TONE_ICON[tone]}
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

function CiTime({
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

function CiJob({
  environmentId,
  job,
  only,
}: {
  readonly environmentId: EnvironmentId;
  readonly job: CiRunJob;
  readonly only: boolean;
}) {
  const m = useMessages();
  const tone = toneOf(job);
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? (only || tone === "running" || tone === "failed");
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full min-w-0 cursor-pointer items-start gap-2 py-0.5 text-start text-foreground/80"
        onClick={() => setChoice(!open)}
      >
        <ToneIcon tone={tone} />
        <span className="min-w-0 flex-1 wrap-anywhere">
          <span className="sr-only">{m(TONE_LABEL[tone])}: </span>
          {job.name}
        </span>
        <CiTime
          environmentId={environmentId}
          startedAt={job.startedAt}
          completedAt={job.completedAt}
          running={job.status === "running"}
        />
      </button>
      {open && job.steps.length > 0 ? (
        <ol className="ms-1.75 border-s border-border/65 ps-3.5">
          {job.steps.map((step) => {
            const stepTone = toneOf(step);
            return (
              <li key={step.number} className="flex min-w-0 items-start gap-2 py-0.5">
                <ToneIcon tone={stepTone} />
                <span
                  className={cn(
                    "min-w-0 flex-1 wrap-anywhere",
                    stepTone === "failed" || stepTone === "running"
                      ? "text-foreground/90"
                      : stepTone === "success"
                        ? "text-muted-foreground"
                        : "text-muted-foreground/60",
                  )}
                >
                  <span className="sr-only">{m(TONE_LABEL[stepTone])}: </span>
                  {step.name}
                </span>
                <CiTime
                  environmentId={environmentId}
                  startedAt={step.startedAt}
                  completedAt={step.completedAt}
                  running={step.status === "running"}
                />
              </li>
            );
          })}
        </ol>
      ) : null}
    </li>
  );
}

export function CiRunJobs({
  environmentId,
  jobs,
}: {
  readonly environmentId: EnvironmentId;
  readonly jobs: ReadonlyArray<CiRunJob>;
}) {
  return (
    <ul className="flex flex-col">
      {jobs.map((job) => (
        <CiJob key={job.id} environmentId={environmentId} job={job} only={jobs.length === 1} />
      ))}
    </ul>
  );
}

function CiRunDetails({
  environmentId,
  threadId,
  run,
  onStopWatching,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly run: ThreadCiRun;
  readonly onStopWatching: ((run: ThreadCiRun) => void) | null;
}) {
  const target = {
    environmentId,
    input: { threadId, host: run.host, repository: run.repository, runId: run.runId },
  };
  const query = useEnvironmentQuery(
    isUnderWay(run) ? ciRunEnvironment.liveJobs(target) : ciRunEnvironment.jobs(target),
  );
  // The last answer stays while the finished run is read once more.
  const [shown, setShown] = useState(query.data);
  if (query.data !== null && query.data !== shown) setShown(query.data);
  const jobs = (query.data ?? shown)?.jobs;
  return (
    <div className="ps-8 pe-2.5 pb-1.5">
      {jobs !== undefined && jobs.length > 0 ? (
        <CiRunJobs environmentId={environmentId} jobs={jobs} />
      ) : (
        <p className="py-0.5 text-muted-foreground/60">
          {query.error !== null ? (
            <T>The jobs could not be read.</T>
          ) : jobs === undefined ? (
            <T>Reading jobs…</T>
          ) : (
            <T>No jobs yet</T>
          )}
        </p>
      )}
      <div className="mt-0.5 flex items-center justify-between gap-2">
        <a
          href={`https://${run.host}/${run.repository}/actions/runs/${run.runId}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 py-0.5 text-muted-foreground hover:text-foreground [&>svg]:size-3"
        >
          <T>Open on GitHub</T>
          <ExternalLinkIcon aria-hidden />
        </a>
        {run.watching && onStopWatching !== null ? (
          <Button variant="ghost-muted" size="micro" onClick={() => onStopWatching(run)}>
            <T>Stop watching</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function CiRunRow({
  environmentId,
  threadId,
  run,
  open,
  onStopWatching,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly run: ThreadCiRun;
  readonly open: boolean;
  readonly onStopWatching: ((run: ThreadCiRun) => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const tone = runTone(run);
  return (
    <li>
      <div className="flex min-w-0 items-start hover:bg-black/[0.035] dark:hover:bg-white/[0.08]">
        <SharedTooltipTrigger
          label={`${run.name} · ${run.repository}`}
          side="left"
          render={
            <button
              type="button"
              aria-expanded={open}
              className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 px-2.5 py-1 text-start"
              onClick={() => updateCiRunsView(threadId, { openRun: open ? null : runKey(run) })}
            />
          }
        >
          <ToneIcon tone={tone} />
          <span className="min-w-0 flex-1 truncate text-foreground/90">
            <span className="sr-only">{m(TONE_LABEL[tone])}: </span>
            {run.name}
            <span className="text-muted-foreground/60"> · {run.repository.split("/").at(-1)}</span>
          </span>
          {run.status === "unreadable" ? (
            <span className="shrink-0 text-3xs/4 text-muted-foreground/60">{gt`No access`}</span>
          ) : (
            <CiTime
              environmentId={environmentId}
              startedAt={run.startedAt}
              completedAt={run.completedAt}
              running={isUnderWay(run)}
            />
          )}
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "mt-0.5 size-3 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-90",
            )}
          />
        </SharedTooltipTrigger>
      </div>
      {open ? (
        <CiRunDetails
          environmentId={environmentId}
          threadId={threadId}
          run={run}
          onStopWatching={onStopWatching}
        />
      ) : null}
    </li>
  );
}

export function CiRunsSection({
  environmentId,
  threadId,
  runs,
  compact,
  onStopWatching,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly runs: ReadonlyArray<ThreadCiRun>;
  readonly compact: boolean;
  readonly onStopWatching: ((run: ThreadCiRun) => void) | null;
}) {
  const gt = useGT();
  const { collapsed, openRun } = useCiRunsViewStore(
    (state) => state.byThread[threadId] ?? DEFAULT_VIEW,
  );
  const title = gt({ context: "thread details item: GitHub runs, commands and tools" })`Actions`;
  const running = runs.filter(isUnderWay).length;
  const failed = runs.filter((run) => runTone(run) === "failed").length;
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
          : gt`${{ count: runs.length }} finished`}
    </span>
  );
  // Newest first: the run just started is the one being waited for.
  const ordered = runs.toReversed();

  if (compact) {
    return (
      <ThreadDetailsSection
        headingId="thread-details-ci-runs-heading"
        title={title}
        showHeading={false}
        data-thread-details-compact-rows
      >
        <div className="flex h-6 min-w-0 items-center gap-2 px-2.5 text-xs">
          <span className="shrink-0 text-muted-foreground">{title}</span>
          <span className="min-w-0 flex-1 truncate text-left text-foreground/80">
            {ordered[0]?.name}
          </span>
          {summary}
        </div>
      </ThreadDetailsSection>
    );
  }

  return (
    <ThreadDetailsSection
      headingId="thread-details-ci-runs-heading"
      title={title}
      actions={
        <Button
          variant="ghost-muted"
          size="micro"
          aria-expanded={!collapsed}
          aria-label={collapsed ? gt`Show CI runs` : gt`Hide CI runs`}
          onClick={() => updateCiRunsView(threadId, { collapsed: !collapsed })}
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
        {BAR_ORDER.map((tone) => {
          const count = runs.filter((run) => runTone(run) === tone).length;
          return count > 0 ? (
            <div key={tone} className={cn("h-full", BAR_CLASS[tone])} style={{ flexGrow: count }} />
          ) : null;
        })}
      </div>
      {collapsed ? null : (
        // Five rows, and the edge of a sixth to say it scrolls. An open run needs more room.
        // Relative, or the absolute sr-only labels escape the list and stretch the card's scroll.
        <ul
          data-thread-details-ci-runs
          className={cn(
            "relative flex flex-col overflow-y-auto text-xs",
            runs.some((run) => runKey(run) === openRun) ? "max-h-72" : "max-h-33",
          )}
        >
          {ordered.map((run) => (
            <CiRunRow
              key={runKey(run)}
              environmentId={environmentId}
              threadId={threadId}
              run={run}
              open={openRun === runKey(run)}
              onStopWatching={onStopWatching}
            />
          ))}
        </ul>
      )}
    </ThreadDetailsSection>
  );
}

/** The GitHub Actions runs T3 follows for the thread. Nothing while it follows none. */
export function ThreadDetailsCiRuns({
  environmentId,
  threadId,
  compact,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly compact: boolean;
}) {
  const runs = useQuietThreadShellSelector({ environmentId, threadId }, (shell) => shell?.ciRuns);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const unwatch = useAtomCommand(threadEnvironment.unwatchCiRun, { label: "CI run unwatch" });
  if (runs === undefined || runs.length === 0) return null;
  return (
    <CiRunsSection
      environmentId={environmentId}
      threadId={threadId}
      runs={runs}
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
