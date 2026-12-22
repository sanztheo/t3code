import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createThreadDecisionsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    listQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:thread-decisions:list",
      tag: WS_METHODS.threadDecisionsList,
      idleTtlMs: 60_000,
    }),
  };
}
