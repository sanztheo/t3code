import {
  formatSolvaActivity,
  formatSolvaCount,
  type SolvaActivityCard,
  solvaActivityCards,
} from "@t3tools/client-runtime/solva-usage";
import type { SolvaUsageProvider } from "@t3tools/contracts/solvaUsage";
import { formatCount, formatDayShort } from "@t3tools/shared/usageFormat";
import { part, plural, T, useGT, useLocale } from "gt-react";
import { useState } from "react";

import {
  SolvaReadNote,
  SolvaUsageCard,
  SolvaUsageHeading,
  SolvaUsageUnread,
} from "./SolvaUsageCard";
import { SolvaChartDays, SolvaUsageChart } from "./SolvaUsageChart";
import { solvaProviderColor } from "./solvaUsageProviders";

export function SolvaUsageActivityTab({
  providers,
  days,
}: {
  readonly providers: readonly SolvaUsageProvider[];
  /** The days of the period. */
  readonly days: readonly string[];
}) {
  return (
    <div className="flex flex-1 flex-col gap-3">
      <SolvaUsageHeading
        title={<T>Usage by provider</T>}
        hint={<T>Each provider counts in its own unit</T>}
      />
      <div className="grid max-h-160 flex-1 auto-rows-[minmax(14rem,1fr)] grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] gap-3">
        {solvaActivityCards(providers, days.length).map((card) => (
          <ActivityCard key={card.provider.id} card={card} days={days} />
        ))}
      </div>
    </div>
  );
}

function ActivityCard({
  card,
  days,
}: {
  readonly card: SolvaActivityCard;
  readonly days: readonly string[];
}) {
  const gt = useGT();
  const locale = useLocale();
  const [hovered, setHovered] = useState<number | null>(null);
  const { provider } = card;
  const failedNote = provider.failed ? (
    <SolvaReadNote provider={provider} today={days.at(-1) ?? ""} refreshed={false} />
  ) : null;
  if (card.kind === "unknown") {
    return (
      <SolvaUsageCard
        provider={provider}
        note={failedNote}
        amount={gt`Unknown`}
        amountClassName="text-muted-foreground"
      >
        <SolvaUsageUnread>
          <T>Its usage cannot be read</T>
        </SolvaUsageUnread>
      </SolvaUsageCard>
    );
  }
  const format = (value: number) => formatSolvaActivity(value, card.unit, locale);
  const units = {
    tokens: gt`tokens`,
    hours: gt`of audio`,
    minutes: gt`of calls`,
    credits: gt`credits`,
  };
  const day = hovered === null ? undefined : days[hovered];
  return (
    <SolvaUsageCard
      provider={provider}
      note={
        hovered !== null && day !== undefined
          ? gt`${{ day: formatDayShort(day, locale) }}: ${{ amount: format(card.daily[hovered] ?? 0) }}`
          : (failedNote ?? gt`Peak ${{ amount: format(card.peak) }}`)
      }
      amount={format(card.total)}
      unit={units[card.unit]}
    >
      <div className="flex min-h-16 flex-1 flex-col gap-1">
        <SolvaUsageChart
          className="min-h-12 flex-1"
          label={gt`Daily usage of ${{ provider: provider.name }}`}
          series={[{ id: provider.id, color: solvaProviderColor(provider.id), values: card.daily }]}
          onHoverChange={setHovered}
        />
        <SolvaChartDays days={days} />
      </div>
      <ActivityDetail card={card} />
    </SolvaUsageCard>
  );
}

function ActivityDetail({
  card,
}: {
  readonly card: Extract<SolvaActivityCard, { kind: "activity" }>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { balance, id } = card.provider;
  if (card.events.length > 0) {
    const labels = card.events.map(({ unit, total }) => {
      const count = Math.round(total);
      const shown = formatCount(count, locale);
      if (unit === "requests") {
        return gt`${plural({ count }, { one: part`${{ shown }} request`, other: part`${{ shown }} requests` })}`;
      }
      if (unit === "calls") {
        return gt`${plural({ count }, { one: part`${{ shown }} call`, other: part`${{ shown }} calls` })}`;
      }
      return gt`${plural({ count }, { one: part`${{ shown }} SMS segment`, other: part`${{ shown }} SMS segments` })}`;
    });
    return <p>{labels.join(", ")}</p>;
  }
  if (balance !== null && balance.unit === card.unit) {
    return <p>{gt`Out of ${{ amount: formatSolvaCount(balance.amount, locale) }} left`}</p>;
  }
  // Solva pays Azure for these two only, and Azure does not count their requests.
  return id === "azure" ? (
    <p>
      <T>Test benches and assistant</T>
    </p>
  ) : null;
}
