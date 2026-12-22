import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createCiRunEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** The jobs and steps of a run still under way, reread while something shows them. */
    liveJobs: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:ci-runs:live-jobs",
      tag: WS_METHODS.ciRunsJobs,
      staleTimeMs: 0,
      refreshIntervalMs: 10_000,
    }),
    jobs: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:ci-runs:jobs",
      tag: WS_METHODS.ciRunsJobs,
      staleTimeMs: 0,
    }),
  };
}
