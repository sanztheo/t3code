import { createSolvaUsageEnvironmentAtoms } from "@t3tools/client-runtime/state/solva-usage";

import { connectionAtomRuntime } from "../connection/runtime";

export const solvaUsageEnvironment = createSolvaUsageEnvironmentAtoms(connectionAtomRuntime);
