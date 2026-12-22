import {
  formatSolvaCount,
  formatSolvaMoney,
  type SolvaBalanceCard,
  solvaBalanceCards,
  type SolvaRunway,
  sumLastDays,
} from "@t3tools/client-runtime/solva-usage";
import type { SolvaUsageBalance, SolvaUsageProvider } from "@t3tools/contracts/solvaUsage";
import { formatDayShort, formatPercent } from "@t3tools/shared/usageFormat";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";

import { cn } from "~/lib/utils";

import {
  SolvaReadNote,
  SolvaUsageCard,
  SolvaUsageHeading,
  SolvaUsageUnread,
} from "./SolvaUsageCard";
import { SolvaUsageChart } from "./SolvaUsageChart";
import { solvaProviderAtZero, solvaProviderColor } from "./solvaUsageProviders";

const LEVEL_CLASSES = {
  low: { amount: "text-destructive-foreground", fill: "bg-destructive/42" },
  soon: { amount: "text-warning-foreground", fill: "bg-warning/36" },
  ok: { amount: undefined, fill: "bg-foreground/24" },
} as const;

const HATCHING =
  "repeating-linear-gradient(135deg, transparent 0 4px, color-mix(in srgb, var(--foreground) 7%, transparent) 4px 5px)";

export function SolvaUsageBalanceTab({
  providers,
  today,
  refreshed,
}: {
  readonly providers: readonly SolvaUsageProvider[];
  readonly today: string;
  /** The figures were just asked for again. */
  readonly refreshed: boolean;
}) {
  return (
    <div className="flex flex-col gap-3">
      <SolvaUsageHeading
        title={<T>First to run out comes first</T>}
        hint={<T>Bars show days left, full at 90 days</T>}
      />
      <div className="grid auto-rows-[minmax(13rem,auto)] grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] gap-3">
        {solvaBalanceCards(providers, today).map((card) => (
          <BalanceCard key={card.provider.id} card={card} today={today} refreshed={refreshed} />
        ))}
      </div>
    </div>
  );
}

function BalanceCard({
  card,
  today,
  refreshed,
}: {
  readonly card: SolvaBalanceCard;
  readonly today: string;
  readonly refreshed: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const { provider } = card;
  const atZero = solvaProviderAtZero(provider.id);
  const footer = atZero ? <p className="mt-auto border-t pt-2.5">{m(atZero)}</p> : null;
  const readNote = <SolvaReadNote provider={provider} today={today} refreshed={refreshed} />;

  if (card.kind === "unknown") {
    return (
      <SolvaUsageCard
        provider={provider}
        note={readNote}
        amount={gt`Unknown`}
        amountClassName="text-muted-foreground"
      >
        <SolvaUsageUnread>
          <T>Its balance cannot be read</T>
        </SolvaUsageUnread>
        {footer}
      </SolvaUsageCard>
    );
  }
  if (card.kind === "spend") {
    const { currency, daily } = card.cost;
    const lastWeek = formatSolvaMoney(sumLastDays(daily, 7), currency, locale);
    return (
      <SolvaUsageCard
        provider={provider}
        note={readNote}
        amount={formatSolvaMoney(sumLastDays(daily), currency, locale)}
        unit={gt`spent in 30 days`}
      >
        <SolvaUsageChart
          className="h-8"
          label={gt`Daily cost of ${{ provider: provider.name }}`}
          series={[{ id: provider.id, color: solvaProviderColor(provider.id), values: daily }]}
        />
        <p>{gt`${{ amount: lastWeek }} over the last 7 days`}</p>
        {footer}
      </SolvaUsageCard>
    );
  }
  const { balance, runway } = card;
  const usd = balance.unit === "usd";
  return (
    <SolvaUsageCard
      provider={provider}
      note={readNote}
      amount={
        usd
          ? formatSolvaMoney(balance.amount, "usd", locale)
          : formatSolvaCount(balance.amount, locale)
      }
      amountClassName={LEVEL_CLASSES[runway.level].amount}
      unit={usd ? gt`left` : balance.computed ? gt`credits, calculated` : gt`credits left`}
    >
      <RunwayBar runway={runway} />
      <RateLine balance={balance} />
      {footer}
    </SolvaUsageCard>
  );
}

function RunwayBar({ runway }: { readonly runway: SolvaRunway }) {
  const gt = useGT();
  const locale = useLocale();
  const { daysLeft, end } = runway;
  const label =
    daysLeft === null
      ? gt`No recent use`
      : daysLeft > 730
        ? gt`Over two years`
        : daysLeft > 365
          ? gt`Over a year`
          : gt`${plural(
              { count: daysLeft },
              {
                one: part`${{ count: daysLeft }} day left`,
                other: part`${{ count: daysLeft }} days left`,
              },
            )}`;
  const date =
    end === null
      ? null
      : daysLeft !== null && daysLeft > 365
        ? new Intl.DateTimeFormat(locale === "en" ? "en-US" : locale, {
            timeZone: "UTC",
            month: "short",
            year: "numeric",
          }).format(Date.parse(end.day))
        : formatDayShort(end.day, locale);
  return (
    <div className="relative h-8 shrink-0 overflow-hidden rounded-md bg-foreground/3 text-foreground">
      <div aria-hidden className="absolute inset-0" style={{ backgroundImage: HATCHING }} />
      <div
        aria-hidden
        className={cn("absolute inset-y-0 start-0 rounded-md", LEVEL_CLASSES[runway.level].fill)}
        style={{ width: `${runway.fill * 100}%` }}
      />
      <div className="relative flex h-full items-center justify-between gap-2 ps-2.5 pe-1.5 whitespace-nowrap">
        <span className="font-semibold">{label}</span>
        {date === null ? null : (
          <span className="rounded-sm bg-background/85 px-1.5 py-0.5 text-2xs">
            {end?.expires ? gt`Ends ${{ date }}` : date}
          </span>
        )}
      </div>
    </div>
  );
}

function RateLine({ balance }: { readonly balance: SolvaUsageBalance }) {
  const gt = useGT();
  const locale = useLocale();
  if (balance.unit === "credits") {
    const amount = formatSolvaCount(balance.perDay, locale);
    return (
      <p>
        {balance.computed
          ? gt`${{ amount }} credits a day at today’s price`
          : gt`${{ amount }} credits a day`}
      </p>
    );
  }
  const amount = formatSolvaMoney(balance.perDay, "usd", locale);
  return (
    <p>
      {balance.taxRate > 0
        ? gt`${{ amount }} a day, ${{ rate: formatPercent(balance.taxRate, 0, locale) }} tax included`
        : gt`${{ amount }} a day`}
    </p>
  );
}
