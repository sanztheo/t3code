import { createCiRunEnvironmentAtoms } from "@t3tools/client-runtime/state/ci-runs";

import { connectionAtomRuntime } from "../connection/runtime";

export const ciRunEnvironment = createCiRunEnvironmentAtoms(connectionAtomRuntime);
