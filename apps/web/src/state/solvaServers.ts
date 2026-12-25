import { createSolvaServersEnvironmentAtoms } from "@t3tools/client-runtime/state/solva-servers";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { primaryServerConfigAtom } from "./server";

export const solvaServersEnvironment = createSolvaServersEnvironmentAtoms(connectionAtomRuntime);

/** The page is for computers set up for Solva. A boolean, so its readers sleep through config pushes. */
export const solvaServersAvailableAtom = Atom.make((get) =>
  Boolean(get(primaryServerConfigAtom)?.settings.solvaUsageLink),
).pipe(Atom.withLabel("web-solva-servers-available"));
