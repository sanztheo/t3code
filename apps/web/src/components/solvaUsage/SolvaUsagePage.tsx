import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  SolvaUsageError,
  type SolvaUsageProvider,
  type SolvaUsageReport,
} from "@t3tools/contracts/solvaUsage";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { usePrimaryEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { solvaUsageEnvironment } from "../../state/solvaUsage";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { Alert, AlertDescription } from "../ui/alert";
import { Button, InlineButton } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Menu, MenuCheckboxItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { RefreshIcon } from "../ui/refresh-icon";
import { ScrollArea } from "../ui/scroll-area";
import { Skeleton } from "../ui/skeleton";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { SolvaUsageActivityTab } from "./SolvaUsageActivity";
import { SolvaUsageBalanceTab } from "./SolvaUsageBalance";
import { SolvaUsageCostTab } from "./SolvaUsageCost";
import { SolvaProviderMark } from "./solvaUsageProviders";
import { SOLVA_USAGE_TITLE } from "./solvaUsageTitle";

type Tab = "balance" | "cost" | "usage";

const isSolvaUsageError = Schema.is(SolvaUsageError);

export function SolvaUsagePage() {
  const environmentId = usePrimaryEnvironment()?.environmentId ?? null;
  const query = useEnvironmentQuery(
    environmentId === null ? null : solvaUsageEnvironment.report({ environmentId, input: {} }),
  );
  const readFresh = useAtomCommand(solvaUsageEnvironment.refresh, { reportFailure: false });
  return (
    <SolvaUsageWindow
      read={{ report: query.data, failure: query.failure ?? query.error }}
      onRefresh={
        environmentId === null
          ? null
          : async () => {
              const result = await readFresh({ environmentId, input: { fresh: true } });
              return result._tag === "Success"
                ? { report: result.value, failure: null }
                : { report: null, failure: squashAtomCommandFailure(result) };
            }
      }
    />
  );
}

interface SolvaUsageRead {
  readonly report: SolvaUsageReport | null;
  readonly failure: unknown;
}

export function SolvaUsageWindow({
  read,
  onRefresh,
}: {
  readonly read: SolvaUsageRead;
  /** Null while no local server is connected. */
  readonly onRefresh: (() => Promise<SolvaUsageRead>) | null;
}) {
  const gt = useGT();
  const [refreshed, setRefreshed] = useState<SolvaUsageRead | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [tab, setTab] = useState<Tab>("balance");
  const [period, setPeriod] = useState<7 | 30>(30);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());

  const report = refreshed?.report ?? read.report;
  const { failure } = refreshed ?? read;
  const loading = report === null && (isRefreshing || (failure === null && onRefresh !== null));

  const refresh = async () => {
    if (onRefresh === null) return;
    setIsRefreshing(true);
    const next = await onRefresh();
    setIsRefreshing(false);
    // A failed refresh keeps the figures already shown.
    setRefreshed({ report: next.report ?? report, failure: next.failure });
  };

  return (
    <AppRouteModal label={SOLVA_USAGE_TITLE}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b py-1.5 ps-5 pe-2">
          <WorkspaceBreadcrumb ariaLabel={gt`Solva usage breadcrumb`}>
            <WorkspaceBreadcrumbItem>
              <h1>{SOLVA_USAGE_TITLE}</h1>
            </WorkspaceBreadcrumbItem>
            {report === null ? null : (
              <>
                <WorkspaceBreadcrumbSeparator />
                <WorkspaceBreadcrumbItem current>
                  <ProviderFilter
                    providers={report.providers}
                    hidden={hidden}
                    onChange={setHidden}
                  />
                </WorkspaceBreadcrumbItem>
              </>
            )}
          </WorkspaceBreadcrumb>
          <div className="ms-auto flex flex-wrap items-center gap-2">
            {tab === "balance" ? null : (
              <ToggleGroup
                aria-label={gt`Usage period`}
                variant="segmented"
                value={[String(period)]}
                onValueChange={(next) => {
                  if (next[0]) setPeriod(next[0] === "7" ? 7 : 30);
                }}
              >
                <Toggle value="7">
                  <T>7 days</T>
                </Toggle>
                <Toggle value="30">
                  <T>30 days</T>
                </Toggle>
              </ToggleGroup>
            )}
            <ToggleGroup
              aria-label={gt`View`}
              variant="segmented"
              value={[tab]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "balance" || value === "cost" || value === "usage") setTab(value);
              }}
            >
              <Toggle value="balance">
                <T>Balance</T>
              </Toggle>
              <Toggle value="cost">
                <T>Cost</T>
              </Toggle>
              <Toggle value="usage">
                <T>Usage</T>
              </Toggle>
            </ToggleGroup>
            <div className="flex items-center gap-1">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Refresh usage`}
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
        <ScrollArea className="min-h-0 flex-1">
          <main className="flex min-h-full flex-col gap-3 px-6 py-3.5">
            {loading ? (
              <LoadingCards />
            ) : report === null ? (
              <ReadFailure failure={failure} onRetry={() => void refresh()} />
            ) : (
              <>
                {failure === null ? null : <RefreshFailure failure={failure} />}
                <Report
                  report={report}
                  hidden={hidden}
                  tab={tab}
                  period={period}
                  refreshed={refreshed !== null && failure === null}
                />
              </>
            )}
          </main>
        </ScrollArea>
      </div>
    </AppRouteModal>
  );
}

function Report({
  report,
  hidden,
  tab,
  period,
  refreshed,
}: {
  readonly report: SolvaUsageReport;
  readonly hidden: ReadonlySet<string>;
  readonly tab: Tab;
  readonly period: 7 | 30;
  readonly refreshed: boolean;
}) {
  const providers = report.providers.filter((provider) => !hidden.has(provider.id));
  if (providers.length === 0) {
    return (
      <p className="py-12 text-center text-sm text-muted-foreground">
        <T>No provider to show.</T>
      </p>
    );
  }
  if (tab === "balance") {
    return (
      <SolvaUsageBalanceTab
        providers={providers}
        today={report.days.at(-1) ?? ""}
        refreshed={refreshed}
      />
    );
  }
  if (tab === "cost") {
    return <SolvaUsageCostTab providers={providers} days={report.days} period={period} />;
  }
  return <SolvaUsageActivityTab providers={providers} days={report.days.slice(-period)} />;
}

function ProviderFilter({
  providers,
  hidden,
  onChange,
}: {
  readonly providers: readonly SolvaUsageProvider[];
  readonly hidden: ReadonlySet<string>;
  readonly onChange: (hidden: ReadonlySet<string>) => void;
}) {
  const gt = useGT();
  const shown = providers.filter((provider) => !hidden.has(provider.id));
  const label =
    shown.length === providers.length
      ? gt`All providers`
      : shown.length === 0
        ? gt`No providers`
        : shown.length === 1
          ? shown[0]!.name
          : gt`${plural(
              { count: shown.length },
              {
                one: part`${{ count: shown.length }} providers`,
                other: part`${{ count: shown.length }} providers`,
              },
            )}`;
  return (
    <Menu>
      <MenuTrigger render={<InlineButton />} className="min-w-0 max-w-full">
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuCheckboxItem
          checked={shown.length === providers.length}
          closeOnClick={false}
          onCheckedChange={(checked) =>
            onChange(new Set(checked ? [] : providers.map((provider) => provider.id)))
          }
        >
          <T>All providers</T>
        </MenuCheckboxItem>
        <MenuSeparator />
        {providers.map((provider) => (
          <MenuCheckboxItem
            key={provider.id}
            checked={!hidden.has(provider.id)}
            closeOnClick={false}
            onCheckedChange={(checked) => {
              const next = new Set(hidden);
              if (checked) next.delete(provider.id);
              else next.add(provider.id);
              onChange(next);
            }}
          >
            <span className="flex min-w-0 items-center gap-2">
              <SolvaProviderMark provider={provider} />
              <span className="truncate">{provider.name}</span>
            </span>
          </MenuCheckboxItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function useFailureCopy(failure: unknown) {
  const gt = useGT();
  if (!isSolvaUsageError(failure)) {
    return {
      title: gt`Solva usage could not be loaded`,
      description: gt`The local T3 Code server did not answer.`,
      fix: "retry" as const,
    };
  }
  switch (failure.reason) {
    case "linkMissing":
      return {
        title: gt`No Solva link is saved`,
        description: gt`Paste the link in Settings to see what is left with each provider.`,
        fix: "settings" as const,
      };
    case "linkInvalid":
      return {
        title: gt`The saved link is not valid`,
        description: gt`It must start with https:// and end with # and its token. Paste it again in Settings.`,
        fix: "settings" as const,
      };
    case "tokenRefused":
      return {
        title: gt`Solva refused the link`,
        description: gt`Its token was removed or replaced. Paste a new link in Settings.`,
        fix: "settings" as const,
      };
    case "unreachable":
      return {
        title: gt`Solva could not be reached`,
        description:
          failure.status === undefined
            ? gt`Check the connection, then try again.`
            : gt`It answered with HTTP ${{ status: failure.status }}. Try again in a moment.`,
        fix: "retry" as const,
      };
    case "unreadable":
      return {
        title: gt`Solva’s answer could not be read`,
        description: gt`Solva and this version of T3 Code may not match.`,
        fix: "retry" as const,
      };
  }
}

function ReadFailure({
  failure,
  onRetry,
}: {
  readonly failure: unknown;
  readonly onRetry: () => void;
}) {
  const { title, description, fix } = useFailureCopy(failure);
  const navigate = useNavigate();
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {fix === "settings" ? (
          <Button
            size="sm"
            onClick={() => void navigate({ to: "/settings/providers", hash: "solva-usage" })}
          >
            <T>Open Settings</T>
          </Button>
        ) : (
          <Button size="sm" onClick={onRetry}>
            <T>Try again</T>
          </Button>
        )}
      </EmptyContent>
    </Empty>
  );
}

function RefreshFailure({ failure }: { readonly failure: unknown }) {
  const { title, description } = useFailureCopy(failure);
  return (
    <Alert variant="warning" size="compact" role="status">
      <AlertDescription>{`${title}. ${description}`}</AlertDescription>
    </Alert>
  );
}

function LoadingCards() {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={gt`Loading usage`}
      className="grid auto-rows-[13rem] grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] gap-3 pt-8"
    >
      {["a", "b", "c", "d", "e", "f", "g"].map((key) => (
        <Skeleton key={key} shape="card" />
      ))}
    </div>
  );
}
