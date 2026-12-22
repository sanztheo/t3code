import { createThreadActionEnvironmentAtoms } from "@t3tools/client-runtime/state/thread-actions";

import { connectionAtomRuntime } from "../connection/runtime";

export const threadActionEnvironment = createThreadActionEnvironmentAtoms(connectionAtomRuntime);
