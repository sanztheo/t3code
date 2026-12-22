import type { CiRunReport } from "@t3tools/contracts/ciRun";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { CircleCheckIcon, CircleSlashIcon, CircleXIcon, CornerDownLeftIcon } from "lucide-react";
import { T, Var, useMessages } from "gt-react";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TimelineRowTimestamp } from "./TimelineRowParts";
import { WorkLogRow } from "./WorkLog";

function Outcome({ report }: { readonly report: CiRunReport }) {
  const name = (
    <SharedTooltipTrigger
      label={report.repository}
      render={
        <a
          href={`https://${report.host}/${report.repository}/actions/runs/${report.runId}`}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium hover:underline"
        />
      }
    >
      {report.name}
    </SharedTooltipTrigger>
  );
  const place = report.step ?? report.job;
  switch (report.conclusion) {
    case "failed":
      return place === undefined ? (
        <T>
          <Var>{name}</Var> failed
        </T>
      ) : (
        <T>
          <Var>{name}</Var> failed at <Var>{<code className="text-xs">{place}</code>}</Var>
        </T>
      );
    case "success":
      return (
        <T>
          <Var>{name}</Var> succeeded
        </T>
      );
    case "cancelled":
      return (
        <T>
          <Var>{name}</Var> was cancelled
        </T>
      );
    case "skipped":
      return (
        <T>
          <Var>{name}</Var> was skipped
        </T>
      );
    case "unreadable":
      return (
        <T>
          <Var>{name}</Var> can no longer be read
        </T>
      );
  }
}

/** The CI results T3 sent to the agent on its own, one row per run. */
export function CiRunNotificationRow({
  reports,
  createdAt,
  timestampFormat,
}: {
  readonly reports: ReadonlyArray<CiRunReport>;
  readonly createdAt: string;
  readonly timestampFormat: TimestampFormat;
}) {
  const m = useMessages();
  return (
    <div data-ci-run-notification>
      {reports.map((report) => {
        const failed = report.conclusion === "failed";
        const Icon = failed
          ? CircleXIcon
          : report.conclusion === "success"
            ? CircleCheckIcon
            : CircleSlashIcon;
        return (
          <WorkLogRow
            key={report.runId}
            wrapLabel
            icon={
              <Icon
                aria-hidden
                className={cn(
                  "size-4",
                  failed
                    ? "text-destructive"
                    : report.conclusion === "success"
                      ? "text-success"
                      : "text-icon-muted",
                )}
              />
            }
            label={
              <span
                className={cn(
                  "text-sm wrap-anywhere",
                  failed ? "text-destructive-foreground" : "text-foreground/80",
                )}
              >
                <Outcome report={report} />
                {report.durationMs === undefined ? null : (
                  <span className="ms-2 text-xs text-muted-foreground tabular-nums">
                    {formatDuration(report.durationMs, m)}
                  </span>
                )}
              </span>
            }
            trailing={
              <TimelineRowTimestamp createdAt={createdAt} timestampFormat={timestampFormat} />
            }
          >
            <div className="ms-7.5 flex flex-col gap-1 pb-1">
              {report.log === undefined ? null : (
                <pre className="max-h-40 cursor-text overflow-auto rounded-md border border-destructive/20 bg-destructive/4 px-2.5 py-1.5 font-mono text-2xs leading-relaxed whitespace-pre-wrap text-secondary-label select-text">
                  {report.log}
                </pre>
              )}
              <span className="flex items-center gap-1 text-2xs text-muted-foreground">
                <CornerDownLeftIcon aria-hidden className="size-3" />
                <T>Sent to the agent</T>
              </span>
            </div>
          </WorkLogRow>
        );
      })}
    </div>
  );
}
