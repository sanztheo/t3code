import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createThreadActionEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** The steps of an action still under way, reread while something shows them. */
    liveSteps: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:thread-actions:live-steps",
      tag: WS_METHODS.actionsSteps,
      staleTimeMs: 0,
      refreshIntervalMs: 10_000,
    }),
    steps: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:thread-actions:steps",
      tag: WS_METHODS.actionsSteps,
      staleTimeMs: 0,
    }),
  };
}
