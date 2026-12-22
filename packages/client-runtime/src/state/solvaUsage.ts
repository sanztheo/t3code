import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createSolvaUsageEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    report: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:solva-usage:report",
      tag: WS_METHODS.solvaUsageRead,
      staleTimeMs: 0,
      // Balances do not outlive the window that shows them.
      idleTtlMs: 0,
    }),
    refresh: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:solva-usage:refresh",
      tag: WS_METHODS.solvaUsageRead,
    }),
  };
}
