import {
  solvaActivityDays,
  type SolvaActivityLine,
  solvaActivityLines,
  type SolvaEventType,
} from "@t3tools/client-runtime/solva-servers";
import type {
  SolvaHost,
  SolvaServerActivity,
  SolvaServerEvent,
} from "@t3tools/contracts/solvaServers";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { InlineButton } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SolvaDot, useSolvaFormat } from "./solvaServerParts";

const EVENT_DOTS: Readonly<Record<SolvaServerEvent["kind"], string>> = {
  delivering: "bg-info",
  delivered: "bg-success",
  deliveryFailed: "bg-warning",
  crashed: "bg-destructive",
  alert: "bg-warning",
  created: "bg-muted-foreground",
  deleted: "bg-muted-foreground",
  started: "bg-muted-foreground",
  stopped: "bg-muted-foreground",
  restarted: "bg-muted-foreground",
};

export function SolvaEventDot({ event }: { readonly event: SolvaServerEvent }) {
  return <SolvaDot className={EVENT_DOTS[event.kind]} />;
}

export function SolvaEventText({ event }: { readonly event: SolvaServerEvent }) {
  const gt = useGT();
  const format = useSolvaFormat();
  const version = event.commit?.slice(0, 7);
  switch (event.kind) {
    case "delivering":
      return version === undefined
        ? gt`A new version is on its way`
        : gt`Version ${{ version }} is on its way`;
    case "delivered":
      return version === undefined
        ? gt`New version in service`
        : gt`Version ${{ version }} in service`;
    case "deliveryFailed":
      return version === undefined
        ? gt`The delivery failed`
        : gt`The delivery of ${{ version }} failed`;
    case "crashed":
      return event.detail ?? gt`Stopped by an error`;
    case "alert": {
      const text = event.detail?.replace(/\.$/, "") ?? gt`Alert`;
      return event.endedAt === null
        ? gt`${{ alert: text }} (still under way)`
        : gt`${{ alert: text }} (over at ${{ time: format.time(event.endedAt) }})`;
    }
    case "created":
      return gt({ context: "what happened to a server" })`Created`;
    case "deleted":
      return gt({ context: "what happened to a server" })`Deleted`;
    case "started":
      return gt({ context: "what happened to a server" })`Turned on`;
    case "stopped":
      return gt({ context: "what happened to a server" })`Turned off`;
    case "restarted":
      return gt({ context: "what happened to a server" })`Restarted`;
  }
}

export function SolvaServerActivityView({
  activity,
  host,
  known,
  onOpen,
}: {
  readonly activity: SolvaServerActivity;
  readonly host: SolvaHost | null;
  /** Servers that have a detail to open. */
  readonly known: ReadonlySet<string>;
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  const { locale } = useSolvaFormat();
  const [type, setType] = useState<SolvaEventType | "all">("all");
  const lines = solvaActivityLines(
    activity.events.filter((event) => host === null || event.host === host),
  ).filter((line) => type === "all" || line.type === type);
  const dayName = new Intl.DateTimeFormat(locale === "en" ? "en-US" : locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  const days = solvaActivityDays(lines);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="text-sm font-medium">
          <T>Last 24 hours</T>
        </h2>
        <ToggleGroup
          aria-label={gt`Kind of event`}
          variant="segmented"
          value={[type]}
          onValueChange={(next) => {
            const value = next[0];
            if (
              value === "all" ||
              value === "delivery" ||
              value === "alert" ||
              value === "machine"
            ) {
              setType(value);
            }
          }}
        >
          <Toggle value="all">
            <T context="every kind of event">All</T>
          </Toggle>
          <Toggle value="delivery">
            <T context="kind of event">Deliveries</T>
          </Toggle>
          <Toggle value="alert">
            <T>Alerts</T>
          </Toggle>
          <Toggle value="machine">
            <T context="kind of event">Machines</T>
          </Toggle>
        </ToggleGroup>
      </div>
      {days.length === 0 ? (
        <p className="py-12 text-center text-sm text-muted-foreground">
          <T>Nothing in the last 24 hours.</T>
        </p>
      ) : (
        days.map(({ day, lines: dayLines }) => (
          <section key={day} className="flex flex-col gap-1">
            <h3 className="text-sm font-medium first-letter:uppercase">
              {dayName.format(Date.parse(`${day}T00:00:00Z`))}
            </h3>
            <DayTable
              label={dayName.format(Date.parse(`${day}T00:00:00Z`))}
              lines={dayLines}
              known={known}
              onOpen={onOpen}
            />
          </section>
        ))
      )}
    </>
  );
}

function DayTable({
  label,
  lines,
  known,
  onOpen,
}: {
  readonly label: string;
  readonly lines: readonly SolvaActivityLine[];
  readonly known: ReadonlySet<string>;
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const types = {
    delivery: gt({ context: "kind of event" })`Delivery`,
    alert: gt({ context: "kind of event" })`Alert`,
    machine: gt({ context: "kind of event" })`Machine`,
  };
  const heading = "border-b pe-4 pb-1 text-start text-xs font-normal text-muted-foreground";
  const cell = "border-b py-1.5 pe-4 text-start align-top";
  return (
    <table
      aria-label={label}
      className="w-full table-fixed border-separate border-spacing-0 text-sm"
    >
      <thead>
        <tr>
          <th scope="col" className={`${heading} w-[9%] @max-2xl:w-[17%]`}>
            <T>Time</T>
          </th>
          <th scope="col" className={`${heading} w-[13%] @max-2xl:w-6`}>
            <span className="@max-2xl:sr-only">
              <T context="column: kind of event">Kind</T>
            </span>
          </th>
          <th scope="col" className={`${heading} w-[28%] @max-2xl:w-[38%]`}>
            <T>Server</T>
          </th>
          <th scope="col" className={heading}>
            <T>What happened</T>
          </th>
        </tr>
      </thead>
      <tbody className="[&>tr:last-child>*]:border-b-0">
        {lines.map((line) => (
          <tr
            key={`${line.event.at} ${line.event.kind} ${line.servers[0]?.id ?? line.event.server}`}
          >
            <td className={`${cell} text-muted-foreground`}>{format.time(line.event.at)}</td>
            <td className={cell}>
              <span className="flex min-h-5 items-center gap-2">
                <SolvaEventDot event={line.event} />
                <span className="truncate @max-2xl:sr-only">{types[line.type]}</span>
              </span>
            </td>
            <th
              scope="row"
              className={`${cell} font-normal wrap-anywhere [--inline-button-text-align:start] [--inline-button-white-space:normal]`}
            >
              <span className="flex flex-wrap gap-x-1 @max-2xl:flex-col">
                {line.servers.map(({ id, name }, index) => (
                  <span key={id ?? name} className="min-w-0">
                    {id !== null && known.has(id) ? (
                      <InlineButton className="inline" onClick={() => onOpen(id)}>
                        {name}
                      </InlineButton>
                    ) : (
                      <bdi>{name}</bdi>
                    )}
                    {index === line.servers.length - 1 ? null : (
                      <span className="@max-2xl:hidden">,</span>
                    )}
                  </span>
                ))}
              </span>
            </th>
            <td dir="auto" className={`${cell} wrap-anywhere`}>
              <SolvaEventText event={line.event} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
