import { createThreadDecisionsEnvironmentAtoms } from "@t3tools/client-runtime/state/thread-decisions";

import { connectionAtomRuntime } from "../connection/runtime";

export const threadDecisionsEnvironment =
  createThreadDecisionsEnvironmentAtoms(connectionAtomRuntime);
