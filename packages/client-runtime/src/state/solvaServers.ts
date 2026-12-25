import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

const MINUTE_MS = 60_000;

/** Every read reruns only while something shows it, and stays a few minutes for a quick return. */
export function createSolvaServersEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    report: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:solva-servers:report",
      tag: WS_METHODS.solvaServersRead,
      refreshIntervalMs: MINUTE_MS,
    }),
    detail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:solva-servers:detail",
      tag: WS_METHODS.solvaServersDetail,
      refreshIntervalMs: 5 * MINUTE_MS,
    }),
    costs: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:solva-servers:costs",
      tag: WS_METHODS.solvaServersCosts,
      staleTimeMs: 10 * MINUTE_MS,
    }),
    activity: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:solva-servers:activity",
      tag: WS_METHODS.solvaServersActivity,
      refreshIntervalMs: MINUTE_MS,
    }),
    refreshReport: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:solva-servers:refresh-report",
      tag: WS_METHODS.solvaServersRead,
    }),
    refreshCosts: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:solva-servers:refresh-costs",
      tag: WS_METHODS.solvaServersCosts,
    }),
    refreshActivity: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:solva-servers:refresh-activity",
      tag: WS_METHODS.solvaServersActivity,
    }),
  };
}
