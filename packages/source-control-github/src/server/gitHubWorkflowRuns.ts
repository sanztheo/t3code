import * as NodeUtil from "node:util";

import type { CiJobStatus, CiRunConclusion, CiRunKey } from "@t3tools/contracts/ciRun";
import { normalizeHost } from "@t3tools/source-control-core/server/pullRequestUtils";
import {
  WorkflowRunError,
  type WorkflowRun,
  type WorkflowRunsApi,
} from "@t3tools/source-control-core/server/WorkflowRuns";
import * as Cache from "effect/Cache";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

const LOG_MAX_BYTES = 16 * 1024 * 1024;
const EXCERPT_LINES = 25;
const EXCERPT_CHARS = 2_000;

const NullableString = Schema.NullOr(Schema.String);

const RawRun = Schema.Struct({
  id: Schema.Int,
  name: Schema.optional(NullableString),
  path: Schema.optional(NullableString),
  status: NullableString,
  conclusion: NullableString,
  run_attempt: Schema.optional(Schema.Int),
  head_sha: Schema.String,
  created_at: Schema.String,
  run_started_at: Schema.optional(NullableString),
  updated_at: Schema.String,
});

const RawStep = Schema.Struct({
  number: Schema.Int,
  name: Schema.String,
  status: Schema.String,
  conclusion: NullableString,
  started_at: Schema.optional(NullableString),
  completed_at: Schema.optional(NullableString),
});

const decodeRun = Schema.decodeUnknownEffect(Schema.fromJsonString(RawRun));
const decodeRuns = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ workflow_runs: Schema.Array(RawRun) })),
);
const decodeJobs = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      jobs: Schema.Array(
        Schema.Struct({
          id: Schema.Int,
          name: Schema.String,
          status: Schema.String,
          conclusion: NullableString,
          started_at: Schema.optional(NullableString),
          completed_at: Schema.optional(NullableString),
          html_url: Schema.optional(NullableString),
          steps: Schema.optional(Schema.Array(RawStep)),
        }),
      ),
    }),
  ),
);
const decodeAnnotations = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({ annotation_level: NullableString, message: Schema.NullOr(Schema.String) }),
    ),
  ),
);

const statusOf = (status: string | null): CiJobStatus =>
  status === "completed" ? "completed" : status === "in_progress" ? "running" : "queued";

function conclusionOf(conclusion: string | null): CiRunConclusion | null {
  switch (conclusion) {
    case null:
      return null;
    case "success":
    case "neutral":
      return "success";
    case "skipped":
      return "skipped";
    case "cancelled":
    case "stale":
      return "cancelled";
    default:
      return "failed";
  }
}

const progressOf = (raw: {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly started_at?: string | null | undefined;
  readonly completed_at?: string | null | undefined;
}) => {
  const status = statusOf(raw.status);
  return {
    name: raw.name,
    status,
    conclusion: status === "completed" ? conclusionOf(raw.conclusion) : null,
    startedAt: raw.started_at ?? null,
    completedAt: status === "completed" ? (raw.completed_at ?? null) : null,
  };
};

function reasonFor(error: GitHubRequestPolicy.GitHubApiError): WorkflowRunError["reason"] {
  switch (error._tag) {
    case "GitHubCliMissingError":
    case "GitHubNotSignedInError":
    case "GitHubHostDisabledError":
    case "GitHubApiAuthenticationError":
    case "GitHubApiNotFoundError":
      return "unreadable";
    case "GitHubApiRateLimitError":
    case "SourceControlRateLimitPausedError":
      return "rate-limited";
    case "GitHubApiResponseError":
      return GitHubRequestPolicy.isForbiddenResponse(error) ? "unreadable" : "failed";
    default:
      return "failed";
  }
}

/** The lines that end at the job's failure, without timestamps, colours and group markers. */
export function failureExcerpt(log: string): string | null {
  const lines = NodeUtil.stripVTControlCharacters(log)
    .split(/\r?\n/u)
    .map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/u, "").trimEnd())
    .filter((line) => line !== "" && !/^##\[(?:group|endgroup|debug|command)\]/u.test(line));
  const exit = lines.findLastIndex((line) => /^##\[error\]Process completed with/u.test(line));
  const end = exit >= 0 ? exit : lines.findLastIndex((line) => line.startsWith("##[error]"));
  if (end < 0) return null;
  const excerpt = lines
    .slice(Math.max(0, end - EXCERPT_LINES + 1), end + 1)
    .map((line) => line.replace(/^##\[(\w+)\]/u, "$1: "))
    .join("\n");
  return excerpt.length <= EXCERPT_CHARS
    ? excerpt
    : excerpt.slice(-EXCERPT_CHARS).replace(/^[^\n]*\n/u, "");
}

export const make = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const validators = yield* Cache.make({
    capacity: 256,
    timeToLive: "1 hour",
    lookup: (_key: string) =>
      Effect.succeed(Option.none<{ readonly etag: string; readonly body: string }>()),
  });

  const fail = (operation: string) => (cause: unknown) =>
    new WorkflowRunError({
      operation,
      reason:
        typeof cause === "object" && cause !== null && "_tag" in cause
          ? reasonFor(cause as GitHubRequestPolicy.GitHubApiError)
          : "failed",
      cause,
    });

  // Leaves the credential to the request, which falls back from the app to the user's own login.
  const get = Effect.fn("GitHubWorkflowRuns.get")(function* (
    input: { readonly host: string; readonly repository: string },
    operation: string,
    resource: string,
    revalidate = true,
  ) {
    const segments = input.repository.split("/");
    if (segments.length !== 2 || segments.some((segment) => ["", ".", ".."].includes(segment))) {
      return yield* new WorkflowRunError({ operation, reason: "unreadable" });
    }
    const host = normalizeHost(input.host);
    const path = `repos/${segments.map(encodeURIComponent).join("/")}/${resource}`;
    const key = `${host}\0${path}`;
    const previous = revalidate ? yield* Cache.get(validators, key) : Option.none();
    const response = yield* api
      .withRepositoryAccount(
        { host, repository: input.repository },
        api.rest({
          host,
          operation,
          path,
          ...(Option.isSome(previous) ? { ifNoneMatch: previous.value.etag } : {}),
          ...(revalidate ? {} : { maxResponseBytes: LOG_MAX_BYTES, timeout: "60 seconds" }),
        }),
      )
      .pipe(Effect.mapError(fail(operation)));
    if (response.status === 304 && Option.isSome(previous)) {
      yield* Cache.set(validators, key, previous);
      return previous.value.body;
    }
    const etag = response.headers["etag"]?.trim();
    if (revalidate && etag) {
      yield* Cache.set(validators, key, Option.some({ etag, body: response.body }));
    }
    return response.body;
  });

  const runOf = (
    input: { readonly host: string; readonly repository: string },
    raw: typeof RawRun.Type,
  ): WorkflowRun => {
    const status = statusOf(raw.status);
    return {
      host: normalizeHost(input.host),
      repository: input.repository,
      runId: raw.id,
      name: raw.name?.trim() || raw.path?.split("/").at(-1) || `Run ${raw.id}`,
      status,
      conclusion: status === "completed" ? conclusionOf(raw.conclusion) : null,
      attempt: raw.run_attempt ?? 1,
      headSha: raw.head_sha,
      createdAt: raw.created_at,
      startedAt: raw.run_started_at ?? null,
      completedAt: status === "completed" ? raw.updated_at : null,
    };
  };

  return {
    read: Effect.fn("GitHubWorkflowRuns.read")(function* (key: CiRunKey) {
      const body = yield* get(key, "readWorkflowRun", `actions/runs/${key.runId}`);
      return runOf(key, yield* decodeRun(body).pipe(Effect.mapError(fail("readWorkflowRun"))));
    }),
    jobs: Effect.fn("GitHubWorkflowRuns.jobs")(function* (key: CiRunKey) {
      const body = yield* get(
        key,
        "readWorkflowJobs",
        `actions/runs/${key.runId}/jobs?filter=latest&per_page=100`,
      );
      const { jobs } = yield* decodeJobs(body).pipe(Effect.mapError(fail("readWorkflowJobs")));
      return jobs.map((job) => ({
        ...progressOf(job),
        id: job.id,
        url: job.html_url ?? null,
        steps: (job.steps ?? []).map((step) => ({ ...progressOf(step), number: step.number })),
      }));
    }),
    forCommit: Effect.fn("GitHubWorkflowRuns.forCommit")(function* (input) {
      const body = yield* get(
        input,
        "listCommitRuns",
        `actions/runs?head_sha=${encodeURIComponent(input.headSha)}&per_page=20`,
      );
      const { workflow_runs } = yield* decodeRuns(body).pipe(
        Effect.mapError(fail("listCommitRuns")),
      );
      return workflow_runs.map((run) => runOf(input, run));
    }),
    failureLog: Effect.fn("GitHubWorkflowRuns.failureLog")(function* (input) {
      const log = yield* get(input, "readJobLog", `actions/jobs/${input.jobId}/logs`, false).pipe(
        Effect.map(failureExcerpt),
        Effect.orElseSucceed(() => null),
      );
      if (log !== null) return log;
      // A job that never started has no log; its check run, which shares its id, says why.
      return yield* get(
        input,
        "readJobAnnotations",
        `check-runs/${input.jobId}/annotations?per_page=20`,
        false,
      ).pipe(
        Effect.flatMap(decodeAnnotations),
        Effect.map(
          (annotations) =>
            annotations
              .flatMap(({ annotation_level: level, message }) =>
                level === "failure" && message ? [message] : [],
              )
              .join("\n")
              .slice(0, EXCERPT_CHARS) || null,
        ),
        Effect.orElseSucceed(() => null),
      );
    }),
  } satisfies WorkflowRunsApi;
});
