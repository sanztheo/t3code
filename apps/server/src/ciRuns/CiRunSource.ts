import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import {
  WorkflowRunError,
  type WorkflowRunsApi,
} from "@t3tools/source-control-core/server/WorkflowRuns";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type { CiRepository } from "./ciRunDetector.ts";

const GITHUB = SourceControlProviderKind.make("github");

/** GitHub Actions, and what a checkout says about its GitHub repository. */
export class CiRunSource extends Context.Service<
  CiRunSource,
  WorkflowRunsApi & {
    /** Null unless the checkout at `cwd` belongs to a GitHub repository. */
    readonly repositoryAt: (cwd: string) => Effect.Effect<CiRepository | null>;
    readonly commitAt: (cwd: string, rev: string) => Effect.Effect<string | null>;
  }
>()("t3/ciRuns/CiRunSource") {}

const make = Effect.gen(function* () {
  const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const git = yield* GitVcsDriver.GitVcsDriver;

  const runs = drivers.get(GITHUB).pipe(Effect.map((driver) => driver?.workflowRuns));
  const withRuns = <A>(
    operation: string,
    use: (api: WorkflowRunsApi) => Effect.Effect<A, WorkflowRunError>,
  ) =>
    runs.pipe(
      Effect.flatMap((api) =>
        api === undefined
          ? Effect.fail(new WorkflowRunError({ operation, reason: "unreadable" }))
          : use(api),
      ),
    );

  return CiRunSource.of({
    read: Effect.fn("CiRunSource.read")((key) => withRuns("read", (api) => api.read(key))),
    jobs: Effect.fn("CiRunSource.jobs")((key) => withRuns("jobs", (api) => api.jobs(key))),
    forCommit: Effect.fn("CiRunSource.forCommit")((input) =>
      withRuns("forCommit", (api) => api.forCommit(input)),
    ),
    failureLog: Effect.fn("CiRunSource.failureLog")((input) =>
      runs.pipe(Effect.flatMap((api) => api?.failureLog(input) ?? Effect.succeed(null))),
    ),
    repositoryAt: Effect.fn("CiRunSource.repositoryAt")(function* (cwd) {
      const identity = yield* identities.resolve(cwd).pipe(Effect.orElseSucceed(() => null));
      if (identity?.provider !== GITHUB) return null;
      const [host = "", ...path] = identity.canonicalKey.split("/");
      return path.length === 2 ? { host, repository: path.join("/") } : null;
    }),
    commitAt: Effect.fn("CiRunSource.commitAt")(function* (cwd, rev) {
      if (!/^[\w@][\w./@~^{}-]*$/u.test(rev)) return null;
      return yield* git.resolveCommit({ cwd, revision: rev }).pipe(
        Effect.map(({ commitSha }) => commitSha),
        Effect.orElseSucceed(() => null),
      );
    }),
  });
});

export const layer = Layer.effect(CiRunSource, make);
