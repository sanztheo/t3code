import { elevenLabsIcon } from "@t3tools/client-runtime/provider-clients";
import type { SolvaUsageProvider } from "@t3tools/contracts/solvaUsage";
import { msg } from "gt-react";

import { ProviderPackageIcon } from "../chat/ProviderPackageIcon";
import { OpenAI } from "../Icons";

const KNOWN_PROVIDERS: Readonly<
  Record<string, { readonly color: string; readonly atZero: string }>
> = {
  twilio: { color: "#d28e05", atZero: msg("At zero, calls, SMS and WhatsApp stop") },
  suisse: { color: "#e76624", atZero: msg("At zero, Deepgram takes over") },
  elevenlabs: {
    color: "var(--contrast-foreground)",
    atZero: msg("At zero, the agent has no voice"),
  },
  soniox: { color: "#e24d8b", atZero: msg("At zero, the agent hears nothing") },
  azure: { color: "#338ced", atZero: msg("At zero, the card is charged") },
  deepgram: { color: "#9887ef", atZero: msg("At zero, Swiss German has no backup") },
  openai: { color: "#00a888", atZero: msg("At zero, voice, WhatsApp and summaries stop") },
};

export function solvaProviderColor(id: string): string {
  return KNOWN_PROVIDERS[id]?.color ?? "var(--contrast-muted-foreground)";
}

/** What stops when the provider runs out; null for one this version does not know. */
export function solvaProviderAtZero(id: string): string | null {
  return KNOWN_PROVIDERS[id]?.atZero ?? null;
}

export function SolvaProviderMark({ provider }: { readonly provider: SolvaUsageProvider }) {
  if (provider.id === "openai") return <OpenAI className="size-4 shrink-0" aria-hidden />;
  if (provider.id === "elevenlabs") {
    return <ProviderPackageIcon icon={elevenLabsIcon} className="size-4 shrink-0" aria-hidden />;
  }
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center rounded-sm bg-foreground/16 text-4xs font-semibold"
    >
      {provider.name.slice(0, 2)}
    </span>
  );
}

export function SolvaProviderDot({ id }: { readonly id: string }) {
  return (
    <span
      aria-hidden
      className="size-2 shrink-0 rounded-full"
      style={{ backgroundColor: solvaProviderColor(id) }}
    />
  );
}
