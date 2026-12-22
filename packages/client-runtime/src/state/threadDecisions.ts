import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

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
