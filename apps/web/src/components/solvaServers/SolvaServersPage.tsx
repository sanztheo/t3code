import { type SolvaPurse, solvaServerRows } from "@t3tools/client-runtime/solva-servers";
import { solvaProviderRows } from "@t3tools/client-runtime/solva-usage";
import type {
  SolvaHost,
  SolvaHostReading,
  SolvaServerActivity,
  SolvaServerCosts,
  SolvaServerDetail as SolvaServerDetailData,
  SolvaServersReport,
} from "@t3tools/contracts/solvaServers";
import type { SolvaUsageReport } from "@t3tools/contracts/solvaUsage";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { type EnvironmentQueryView, useEnvironmentQuery } from "../../state/query";
import { solvaServersEnvironment } from "../../state/solvaServers";
import { solvaUsageEnvironment } from "../../state/solvaUsage";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { SolvaUsageFailure, SolvaUsageFailureText } from "../solvaUsage/SolvaUsageFailure";
import { Alert, AlertDescription } from "../ui/alert";
import { Button, InlineButton } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { RefreshIcon } from "../ui/refresh-icon";
import { ScrollArea } from "../ui/scroll-area";
import { Skeleton } from "../ui/skeleton";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { SolvaProviders } from "./SolvaProviders";
import { SolvaServerActivityView } from "./SolvaServerActivity";
import { SolvaServerCostsView } from "./SolvaServerCosts";
import { SolvaServerDatabases } from "./SolvaServerDatabases";
import { SolvaServerDetail } from "./SolvaServerDetail";
import { SolvaServerList } from "./SolvaServerList";
import { SOLVA_HOST, solvaReadAt, useSolvaFormat } from "./solvaServerParts";
import { type SolvaServersView, solvaServersSearch } from "./solvaServersSearch";
import { SOLVA_SERVERS_TITLE } from "./solvaServersTitle";

export interface SolvaRead<A> {
  /** What was last read, kept while it is read again and when that fails. */
  readonly data: A | null;
  readonly failed: boolean;
}

export interface SolvaServersReads {
  readonly report: SolvaRead<SolvaServersReport>;
  readonly detail: SolvaRead<SolvaServerDetailData>;
  readonly costs: SolvaRead<SolvaServerCosts>;
  readonly activity: SolvaRead<SolvaServerActivity>;
  readonly usage: {
    /** What was last read, kept as in `SolvaRead`. */
    readonly data: SolvaUsageReport | null;
    /** Why the last read failed; null when it did not. */
    readonly failure: unknown;
  };
}

const NO_LOCAL_SERVER = "no local server";

const showsProviderFigures = (view: SolvaServersView) =>
  view === "servers" || view === "providers" || view === "costs";

function useSolvaServersPlace() {
  const search = solvaServersSearch(useSearch({ strict: false }));
  return { view: search.view ?? ("servers" as const), serverId: search.server ?? null };
}

export function SolvaServersPage() {
  const environmentId = usePrimaryEnvironmentId();
  const { view, serverId } = useSolvaServersPlace();
  const showsCosts = view === "costs" && serverId === null;
  const showsActivity = view === "activity" || serverId !== null;
  // Also behind an open server: these figures are dropped once unread, and coming back would wait.
  const showsUsage = showsProviderFigures(view);
  const target = environmentId === null ? null : { environmentId, input: {} };
  const report = useEnvironmentQuery(
    target === null ? null : solvaServersEnvironment.report(target),
  );
  const detail = useEnvironmentQuery(
    environmentId === null || serverId === null
      ? null
      : solvaServersEnvironment.detail({ environmentId, input: { id: serverId } }),
  );
  const costs = useEnvironmentQuery(
    target === null || !showsCosts ? null : solvaServersEnvironment.costs(target),
  );
  const activity = useEnvironmentQuery(
    target === null || !showsActivity ? null : solvaServersEnvironment.activity(target),
  );
  const usage = useEnvironmentQuery(
    target === null || !showsUsage ? null : solvaUsageEnvironment.report(target),
  );
  const quietly = { reportFailure: false };
  const refreshReport = useAtomCommand(solvaServersEnvironment.refreshReport, quietly);
  const refreshCosts = useAtomCommand(solvaServersEnvironment.refreshCosts, quietly);
  const refreshActivity = useAtomCommand(solvaServersEnvironment.refreshActivity, quietly);
  const refreshUsage = useAtomCommand(solvaUsageEnvironment.refresh, quietly);
  const read = <A,>(query: EnvironmentQueryView<A>): SolvaRead<A> => ({
    data: query.data,
    failed: environmentId === null || query.error !== null,
  });
  return (
    <SolvaServersWindow
      reads={{
        report: read(report),
        detail: read(detail),
        costs: read(costs),
        activity: read(activity),
        usage: {
          data: usage.data,
          failure: environmentId === null ? NO_LOCAL_SERVER : (usage.failure ?? usage.error),
        },
      }}
      onRefresh={
        environmentId === null
          ? null
          : async () => {
              const fresh = { environmentId, input: { fresh: true } };
              await Promise.all([
                view === "providers" && serverId === null ? null : refreshReport(fresh),
                showsCosts ? refreshCosts(fresh) : null,
                showsActivity ? refreshActivity(fresh) : null,
                showsUsage ? refreshUsage(fresh) : null,
              ]);
              // The server now answers with these readings, and the views stay on the one source.
              for (const query of [report, detail, costs, activity, usage]) query.refresh();
            }
      }
    />
  );
}

export function SolvaServersWindow({
  reads,
  onRefresh,
}: {
  readonly reads: SolvaServersReads;
  /** Null while no local server is connected. */
  readonly onRefresh: (() => Promise<void>) | null;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { view, serverId } = useSolvaServersPlace();
  const [host, setHost] = useState<SolvaHost | null>(null);
  const [toggled, setToggled] = useState<ReadonlyMap<string | null, boolean>>(new Map());
  // Undefined until one is opened or closed by hand: the first in the list starts open.
  const [openProvider, setOpenProvider] = useState<string | null>();
  const [purse, setPurse] = useState<SolvaPurse>("paid");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const scrollTops = useRef(new Map<string, number>());

  const report = reads.report.data;
  const rows = report === null ? [] : solvaServerRows(report);
  const open = rows.find((row) => row.server.id === serverId) ?? null;
  const showsProviders = serverId === null && view === "providers";
  const shown =
    serverId === null && (view === "costs" || view === "activity") ? reads[view] : reads.report;
  const hosts = showsProviders ? [] : (shown.data?.hosts ?? []);
  const { usage } = reads;
  const place = `${view} ${serverId ?? ""}`;

  const show = (next: SolvaServersView, server?: string) =>
    void navigate({
      to: "/solva-server",
      search: solvaServersSearch({ view: next, server }),
    });
  const openServer = (id: string) => show(view, id);
  const showProvider = (id: string) => {
    setOpenProvider(id);
    show("providers");
  };
  const refresh = async () => {
    if (onRefresh === null) return;
    setIsRefreshing(true);
    await onRefresh();
    setIsRefreshing(false);
  };

  const content = (): ReactNode => {
    if (showsProviders) {
      if (usage.data === null) {
        return usage.failure === null ? (
          <Loading />
        ) : (
          <SolvaUsageFailure failure={usage.failure} onRetry={() => void refresh()} />
        );
      }
      const openId =
        openProvider === undefined
          ? (solvaProviderRows(usage.data.providers, usage.data.days.at(-1) ?? "")[0]?.provider
              .id ?? null)
          : openProvider;
      return (
        <SolvaProviders
          report={usage.data}
          openId={openId}
          onToggle={(id) => setOpenProvider(id === openId ? null : id)}
        />
      );
    }
    if (shown.data === null) {
      return shown.failed ? <ReadFailure onRetry={() => void refresh()} /> : <Loading />;
    }
    if (hosts.every(({ readAt }) => readAt === null)) return <NeverRead hosts={hosts} />;
    if (serverId !== null) {
      return open === null ? (
        <ServerGone onBack={() => show(view)} />
      ) : (
        <SolvaServerDetail
          key={serverId}
          row={open}
          readAt={solvaReadAt(hosts)}
          detail={reads.detail}
          activity={reads.activity}
        />
      );
    }
    const known = new Set(rows.map((row) => row.server.id));
    if (view === "costs" && reads.costs.data !== null) {
      // A total without the providers would jump once they arrive.
      if (usage.data === null && usage.failure === null) return <Loading />;
      return (
        <SolvaServerCostsView
          costs={reads.costs.data}
          usage={usage.data}
          purse={purse}
          onPurseChange={setPurse}
          spending={report?.spending ?? null}
          known={known}
          onOpenServer={openServer}
          onOpenProvider={showProvider}
        />
      );
    }
    if (view === "activity" && reads.activity.data !== null) {
      return (
        <SolvaServerActivityView
          activity={reads.activity.data}
          host={host}
          known={known}
          onOpen={openServer}
        />
      );
    }
    if (report === null) return null;
    return view === "databases" ? (
      <SolvaServerDatabases
        rows={rows}
        host={host}
        readAt={solvaReadAt(hosts)}
        onOpen={openServer}
      />
    ) : (
      <SolvaServerList
        report={report}
        usage={usage.data}
        rows={rows}
        host={host}
        toggled={toggled}
        onToggle={(name, isOpen) => setToggled(new Map(toggled).set(name, isOpen))}
        onOpen={openServer}
        onOpenProvider={showProvider}
      />
    );
  };

  return (
    <AppRouteModal label={SOLVA_SERVERS_TITLE}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b py-1.5 ps-5 pe-2">
          <WorkspaceBreadcrumb ariaLabel={gt`Solva Server breadcrumb`}>
            {serverId === null ? (
              <WorkspaceBreadcrumbItem current>
                <h1>{SOLVA_SERVERS_TITLE}</h1>
              </WorkspaceBreadcrumbItem>
            ) : (
              <>
                <WorkspaceBreadcrumbItem>
                  <InlineButton tone="muted" onClick={() => show(view)}>
                    {SOLVA_SERVERS_TITLE}
                  </InlineButton>
                </WorkspaceBreadcrumbItem>
                <WorkspaceBreadcrumbSeparator>
                  <ChevronRightIcon className="size-3.5" />
                </WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbItem current>
                  <h1 dir="auto" className="truncate">
                    {open?.server.name ?? gt`Server`}
                  </h1>
                </WorkspaceBreadcrumbItem>
              </>
            )}
          </WorkspaceBreadcrumb>
          {serverId === null && view !== "providers" && view !== "costs" ? (
            <HostFilter host={host} onChange={setHost} />
          ) : null}
          <div className="ms-auto flex items-center gap-2 max-sm:contents">
            <div className="flex flex-wrap items-center gap-2 max-sm:order-1">
              <ReadAt at={showsProviders ? (usage.data?.readAt ?? null) : solvaReadAt(hosts)} />
              <ToggleGroup
                aria-label={gt`View`}
                variant="segmented"
                value={serverId === null ? [view] : []}
                onValueChange={(next) => {
                  const value = next[0];
                  if (
                    value === "servers" ||
                    value === "databases" ||
                    value === "providers" ||
                    value === "costs" ||
                    value === "activity"
                  ) {
                    show(value);
                  }
                }}
              >
                <Toggle value="servers">
                  <T>Servers</T>
                </Toggle>
                <Toggle value="databases">
                  <T>Databases</T>
                </Toggle>
                <Toggle value="providers">
                  <T>Providers</T>
                </Toggle>
                <Toggle value="costs">
                  <T>Costs</T>
                </Toggle>
                <Toggle value="activity">
                  <T>Activity</T>
                </Toggle>
              </ToggleGroup>
            </div>
            <div className="flex items-center gap-1 max-sm:ms-auto">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Refresh servers`}
                aria-busy={isRefreshing}
                disabled={isRefreshing || onRefresh === null}
                onClick={() => void refresh()}
              >
                <RefreshIcon size="sm" refreshing={isRefreshing} />
              </Button>
              <AppRouteModalClose />
            </div>
          </div>
        </header>
        <ScrollArea
          key={place}
          className="min-h-0 flex-1"
          onScrollCapture={(event) => {
            if (event.target instanceof HTMLElement) {
              scrollTops.current.set(place, event.target.scrollTop);
            }
          }}
        >
          <main
            // Coming back from a server returns to its row.
            ref={(node) => {
              const viewport = node?.closest("[data-slot=scroll-area-viewport]");
              if (viewport) viewport.scrollTop = scrollTops.current.get(place) ?? 0;
            }}
            className="@container flex min-h-full flex-col gap-3.5 px-6 pt-3.5 pb-5 tabular-nums"
          >
            {serverId === null &&
            showsProviderFigures(view) &&
            usage.failure !== null &&
            (showsProviders ? usage : shown).data !== null ? (
              <Notice>
                <SolvaUsageFailureText failure={usage.failure} />
              </Notice>
            ) : null}
            {!showsProviders && shown.data !== null && shown.failed ? (
              <Notice>
                <T>The local T3 Code server did not answer. These are the last figures it gave.</T>
              </Notice>
            ) : null}
            {hosts.some(({ readAt }) => readAt !== null)
              ? hosts.map((reading) =>
                  reading.failure === null ? null : (
                    <Notice key={reading.host}>
                      <HostFailure reading={reading} />
                    </Notice>
                  ),
                )
              : null}
            {content()}
          </main>
        </ScrollArea>
      </div>
    </AppRouteModal>
  );
}

function HostFilter({
  host,
  onChange,
}: {
  readonly host: SolvaHost | null;
  readonly onChange: (host: SolvaHost | null) => void;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      aria-label={gt`Host`}
      variant="segmented"
      value={[host ?? "all"]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "azure" || value === "railway") onChange(value);
        else if (value === "all") onChange(null);
      }}
    >
      <Toggle value="all">
        <T context="every host">All</T>
      </Toggle>
      <Toggle value="azure">{SOLVA_HOST.azure.name}</Toggle>
      <Toggle value="railway">{SOLVA_HOST.railway.name}</Toggle>
    </ToggleGroup>
  );
}

function ReadAt({ at }: { readonly at: string | null }) {
  const gt = useGT();
  const format = useSolvaFormat();
  return at === null ? null : (
    <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
      {gt`Read at ${{ time: format.time(at) }}`}
    </span>
  );
}

function Notice({ children }: { readonly children: ReactNode }) {
  return (
    <Alert variant="warning" size="compact" role="status">
      <AlertDescription>
        <p>{children}</p>
      </AlertDescription>
    </Alert>
  );
}

const HOST_TOOLS = {
  azure: { command: "az", signIn: "az login" },
  railway: { command: "railway", signIn: "railway login" },
} as const;

/** Why a host was not read, what to do about it, and what its rows are worth. */
function HostFailure({ reading }: { readonly reading: SolvaHostReading }) {
  const gt = useGT();
  const format = useSolvaFormat();
  const { failure, readAt } = reading;
  const host = SOLVA_HOST[reading.host].name;
  const { command, signIn } = HOST_TOOLS[reading.host];
  const time = readAt === null ? null : format.time(readAt);
  const reason = () => {
    switch (failure) {
      case null:
        return null;
      case "cliMissing":
        return gt`The ${{ command }} command is not installed on the computer that runs T3 Code. Install it, then run ${{ signIn }}.`;
      case "signedOut":
        return gt`${{ host }} refused the reading. Run ${{ signIn }} on the computer that runs T3 Code.`;
      case "limited":
        return gt`${{ host }} accepts no more readings for now.`;
      case "unreadable":
        return gt`The answer of ${{ host }} could not be understood.`;
      case "unreachable":
        return time === null
          ? gt`${{ host }} does not answer.`
          : gt`${{ host }} has not answered since ${{ time }}.`;
    }
  };
  return (
    <>
      {reason()}
      {time === null
        ? null
        : failure === "unreachable"
          ? ` ${gt`Its rows keep the last figures read.`}`
          : ` ${gt`Its rows keep the figures read at ${{ time }}.`}`}
    </>
  );
}

function NeverRead({ hosts }: { readonly hosts: readonly SolvaHostReading[] }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <T>No server could be read</T>
        </EmptyTitle>
        <EmptyDescription>
          {hosts.map((reading) => (
            <p key={reading.host} className="mt-2">
              <HostFailure reading={reading} />
            </p>
          ))}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function ReadFailure({ onRetry }: { readonly onRetry: () => void }) {
  const gt = useGT();
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{gt`${{ page: SOLVA_SERVERS_TITLE }} could not be loaded`}</EmptyTitle>
        <EmptyDescription>
          <T>The local T3 Code server did not answer.</T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button size="sm" onClick={onRetry}>
          <T>Try again</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function ServerGone({ onBack }: { readonly onBack: () => void }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <T>This server is gone</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>Its host no longer lists it.</T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button size="sm" onClick={onBack}>
          <T>See the others</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function Loading() {
  const gt = useGT();
  return (
    <div role="status" aria-label={gt`Loading servers`} className="flex flex-col gap-5">
      <div className="grid auto-rows-[8.75rem] grid-cols-[repeat(auto-fit,minmax(min(15rem,100%),1fr))] gap-3">
        {["a", "b", "c", "d"].map((key) => (
          <Skeleton key={key} shape="card" />
        ))}
      </div>
      <div className="h-80">
        <Skeleton shape="card" />
      </div>
    </div>
  );
}
