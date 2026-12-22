import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CiRunJob, ThreadCiRun } from "@t3tools/contracts/ciRun";
import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { ciRunEnvironment } from "~/state/ciRuns";
import { useEnvironmentQuery } from "~/state/query";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  ACTION_TONES,
  ActionStep,
  ActionTime,
  type ActionTone,
  ToneIcon,
  updateActionsView,
} from "./ThreadDetailsActionParts";

const CONCLUSION_TONE = {
  success: "succeeded",
  failed: "failed",
  cancelled: "skipped",
  skipped: "skipped",
} satisfies Record<NonNullable<ThreadCiRun["conclusion"]>, ActionTone>;

const toneOf = ({
  status,
  conclusion,
}: {
  readonly status: ThreadCiRun["status"];
  readonly conclusion: ThreadCiRun["conclusion"];
}): ActionTone =>
  status === "running" || status === "queued"
    ? status
    : conclusion === null
      ? "skipped"
      : CONCLUSION_TONE[conclusion];

// A job already failed for good, whatever the others still do.
export const runTone = (run: ThreadCiRun): ActionTone => (run.failureTold ? "failed" : toneOf(run));
export const isUnderWay = (run: ThreadCiRun) => run.status === "running" || run.status === "queued";
export const runKey = (run: ThreadCiRun) => `${run.host}/${run.repository}#${run.runId}`;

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
          <span className="sr-only">{m(ACTION_TONES[tone].label)}: </span>
          {job.name}
        </span>
        <ActionTime
          environmentId={environmentId}
          startedAt={job.startedAt}
          completedAt={job.completedAt}
          running={job.status === "running"}
        />
      </button>
      {open && job.steps.length > 0 ? (
        <ol className="ms-1.75 border-s border-border/65 ps-3.5">
          {job.steps.map((step) => (
            <ActionStep
              key={step.number}
              environmentId={environmentId}
              tone={toneOf(step)}
              name={step.name}
              startedAt={step.startedAt}
              completedAt={step.completedAt}
            />
          ))}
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

export function CiRunRow({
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
              onClick={() => updateActionsView(threadId, { openKey: open ? null : runKey(run) })}
            />
          }
        >
          <ToneIcon tone={tone} />
          <span className="min-w-0 flex-1 truncate text-foreground/90">
            <span className="sr-only">{m(ACTION_TONES[tone].label)}: </span>
            {run.name}
            <span className="text-muted-foreground/60"> · {run.repository.split("/").at(-1)}</span>
          </span>
          {run.status === "unreadable" ? (
            <span className="shrink-0 text-3xs/4 text-muted-foreground/60">{gt`No access`}</span>
          ) : (
            <ActionTime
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
