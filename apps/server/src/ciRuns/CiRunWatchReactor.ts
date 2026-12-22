import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CiRunJob, CiRunKey, ThreadCiRun } from "@t3tools/contracts/ciRun";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { WorkflowRun } from "@t3tools/source-control-core/server/WorkflowRuns";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import {
  backgroundEnd,
  backgroundLaunch,
  ciRunIntents,
  printedRunIds,
  type CiRunIntent,
} from "./ciRunDetector.ts";
import {
  ciRunKeyOf,
  ciRunProgress,
  ciRunWake,
  endedCiRunOf,
  failedJobOf,
  sameCiRunRow,
  threadCiRunOf,
  type CiRunNews,
} from "./ciRuns.ts";
import * as CiRunSource from "./CiRunSource.ts";

export const POLL_INTERVAL = "12 seconds";
/** Reads in a row that no account may make before the watch ends. */
const UNREADABLE_LIMIT = 5;
/** When to look for the runs a push started; GitHub creates them within seconds, or never. */
const COMMIT_LOOKS_SECONDS = [4, 6, 10, 20, 30, 30];
const COMMIT_RUNS_MAX = 6;
/** GitHub's clock can run a little behind this one. */
const CLOCK_MARGIN_MS = 30_000;
const RERUN_LOOKS_SECONDS = [2, 5, 10, 15];
/** Between two reads of a background command's output, which start 3 seconds apart. */
const OUTPUT_LOOK_SECONDS_MAX = 15;
/** Reads before a task its provider never listed counts as ended. */
const UNLISTED_LOOKS = 3;
const OUTPUT_READ_MAX_BYTES = 256 * 1024;
/** Longer than a run's address, which two reads may cut in half. */
const OUTPUT_OVERLAP_CHARS = 300;
const REMEMBERED_MAX = 4_000;

const dropOldest = (entries: Map<string, unknown> | Set<string>) => {
  for (const key of entries.keys()) {
    if (entries.size <= REMEMBERED_MAX) return;
    entries.delete(key);
  }
};

type CommandExecution = Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>;

type GroupRead =
  | { readonly kind: "read"; readonly run: WorkflowRun; readonly failedJob: CiRunJob | undefined }
  | { readonly kind: "unreadable" }
  | { readonly kind: "skipped" };

/** Follows the CI runs a thread waits for and wakes it with their result, even after Stop. */
export class CiRunWatchReactor extends Context.Service<
  CiRunWatchReactor,
  { readonly start: () => Effect.Effect<void, never, Scope.Scope> }
>()("t3/ciRuns/CiRunWatchReactor") {}

const logFailure =
  (message: string, annotations: Record<string, unknown>) =>
  (cause: Cause.Cause<unknown>): Effect.Effect<void> =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logWarning(message, { ...annotations, cause });

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const source = yield* CiRunSource.CiRunSource;
  const random = yield* SecureRandom.SecureRandom;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const commandOutput = yield* CommandOutputHub.CommandOutputHub;

  /** Watched runs by thread, as its last event told. */
  const watched = new Map<ThreadId, ReadonlySet<string>>();
  /** Watches the user or the agent ended, which a later command on the same run does not restart. */
  const dismissed = new Set<string>();
  const unreadable = new Map<string, number>();
  /** The command in progress that returns a run's result to the agent, by thread and run id. */
  const waiting = new Map<string, { readonly itemId: string; background: boolean }>();
  /** When that command ended, by thread and run id. */
  const returned = new Map<string, number>();
  /** Background tasks by provider thread. A thread's shell hides them while its agent works. */
  const tasks = new Map<string, ReadonlySet<string>>();
  const poke = yield* Queue.sliding<void>(1);
  const additions = yield* FiberSet.make<void>();

  const inThread = (threadId: ThreadId, key: string | number) => `${threadId}\0${key}`;

  const readRun = Effect.fn("CiRunWatchReactor.readRun")(function* (
    key: CiRunKey,
    rows: ReadonlyArray<ThreadCiRun>,
  ) {
    const name = ciRunKeyOf(key);
    return yield* source.read(key).pipe(
      Effect.tap(() => Effect.sync(() => unreadable.delete(name))),
      Effect.flatMap((run) => {
        const mayFail =
          run.status === "running" || (run.status === "completed" && run.conclusion === "failed");
        const untold = rows.some(
          (row) => !row.quiet && (!row.failureTold || row.attempt !== run.attempt),
        );
        return (
          mayFail && untold
            ? source.jobs(key).pipe(
                Effect.map(failedJobOf),
                Effect.orElseSucceed(() => undefined),
              )
            : Effect.undefined
        ).pipe(Effect.map((failedJob): GroupRead => ({ kind: "read", run, failedJob })));
      }),
      Effect.catchTags({
        WorkflowRunError: (error) =>
          Effect.sync((): GroupRead => {
            if (error.reason !== "unreadable") return { kind: "skipped" };
            const failures = (unreadable.get(name) ?? 0) + 1;
            unreadable.set(name, failures);
            if (failures < UNREADABLE_LIMIT) return { kind: "skipped" };
            unreadable.delete(name);
            return { kind: "unreadable" };
          }),
      }),
    );
  });

  /** Whether a command or a pull request watch gives the agent this result. */
  const agentHears = (
    shell: OrchestrationV2ThreadShell,
    row: ThreadCiRun,
    run: WorkflowRun,
    readAt: number,
  ): "waits" | "told" | undefined => {
    const key = inThread(shell.id, row.runId);
    const wait = waiting.get(key);
    if (wait !== undefined && (wait.background || shell.activeRunId !== null)) return "waits";
    const returnedAt = returned.get(key);
    if (returnedAt !== undefined) {
      if (run.status === "completed" || returnedAt <= readAt) returned.delete(key);
      if (
        run.status === "completed" &&
        (run.completedAt === null || Date.parse(run.completedAt) <= returnedAt)
      ) {
        return "told";
      }
    }
    return shell.pullRequests?.some(
      (link) =>
        link.watch?.headSha === run.headSha &&
        `${link.host}/${link.repository}`.toLowerCase() ===
          `${row.host}/${row.repository}`.toLowerCase(),
    )
      ? "told"
      : undefined;
  };

  const syncThread = Effect.fn("CiRunWatchReactor.syncThread")(function* (
    shell: OrchestrationV2ThreadShell,
    reads: ReadonlyMap<string, GroupRead>,
    failureLog: (key: string, run: WorkflowRun, job: CiRunJob) => Effect.Effect<string | null>,
    readAt: number,
  ) {
    const rows = shell.ciRuns ?? [];
    const now = DateTime.formatIso(yield* DateTime.now);
    const changed: Array<ThreadCiRun> = [];
    const news: Array<CiRunNews> = [];
    for (const before of rows) {
      const key = ciRunKeyOf(before);
      const read = reads.get(key);
      if (!before.watching || read === undefined || read.kind === "skipped") continue;
      if (read.kind === "unreadable") {
        const after: ThreadCiRun = {
          ...before,
          status: "unreadable",
          conclusion: null,
          completedAt: now,
          watching: false,
        };
        changed.push(after);
        if (before.quiet) continue;
        const { host, repository, runId, name } = before;
        news.push({
          before,
          after,
          report: { host, repository, runId, name, conclusion: "unreadable" },
        });
        continue;
      }
      const { run, failedJob } = read;
      const { row: after, report } = ciRunProgress({
        row: before,
        run,
        failedJob,
        superseded: rows.some(
          (other) =>
            other.name === run.name &&
            other.repository === before.repository &&
            other.runId > before.runId,
        ),
        agent: agentHears(shell, before, run, readAt),
      });
      if (!sameCiRunRow(before, after)) changed.push(after);
      if (report === null) continue;
      const log =
        report.conclusion === "failed" && failedJob !== undefined
          ? yield* failureLog(key, run, failedJob)
          : null;
      news.push({ before, after, report: log === null ? report : { ...report, log } });
    }
    if (changed.length === 0) return;
    const [first, ...others] = news;
    yield* engine.dispatch({
      type: "thread.ci-runs.sync",
      commandId: CommandId.make(
        `server:ci-run-sync:${shell.id}:${yield* random.uuidV4().pipe(Effect.orDie)}`,
      ),
      threadId: shell.id,
      runs: changed,
      ...(first === undefined
        ? {}
        : {
            wake: {
              messageId: MessageId.make(
                `ci-run-watch:${yield* random.uuidV4().pipe(Effect.orDie)}`,
              ),
              ...ciRunWake([first, ...others]),
            },
          }),
    });
  });

  const pass = Effect.gen(function* () {
    if (watched.size === 0) return;
    const shells: Array<OrchestrationV2ThreadShell> = [];
    for (const threadId of watched.keys()) {
      const shell = yield* engine.getThreadShell(threadId);
      const active =
        shell !== null &&
        shell.deletedAt === null &&
        shell.archivedAt === null &&
        shell.ciRuns?.some((run) => run.watching);
      if (active) shells.push(shell);
      else watched.delete(threadId);
    }
    const groups = new Map<string, Array<ThreadCiRun>>();
    for (const row of shells.flatMap((shell) => shell.ciRuns ?? [])) {
      if (!row.watching) continue;
      const key = ciRunKeyOf(row);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const readAt = yield* Clock.currentTimeMillis;
    const reads = new Map(
      yield* Effect.forEach(
        groups,
        ([key, rows]) => readRun(rows[0]!, rows).pipe(Effect.map((read) => [key, read] as const)),
        { concurrency: 4 },
      ),
    );
    const logs = new Map<string, string | null>();
    const failureLog = Effect.fnUntraced(function* (key: string, run: WorkflowRun, job: CiRunJob) {
      const known = logs.get(key);
      if (known !== undefined) return known;
      const log = yield* source.failureLog({
        host: run.host,
        repository: run.repository,
        jobId: job.id,
      });
      logs.set(key, log);
      return log;
    });
    yield* Effect.forEach(
      shells,
      (shell) =>
        syncThread(shell, reads, failureLog, readAt).pipe(
          Effect.catchCause(logFailure("CI run sync failed", { threadId: shell.id })),
        ),
      { discard: true },
    );
  }).pipe(
    Effect.catchCause(logFailure("CI run poll failed", {})),
    Effect.withSpan("CiRunWatchReactor.poll"),
  );

  const watch = Effect.fn("CiRunWatchReactor.watch")(function* (
    threadId: ThreadId,
    itemId: string,
    run: ThreadCiRun,
    again: boolean,
  ) {
    const key = inThread(threadId, ciRunKeyOf(run));
    if (again) dismissed.delete(key);
    else if (dismissed.has(key)) return;
    yield* engine.dispatch({
      type: "thread.ci-runs.watch",
      // Stable per command, so a repeated event cannot restart a watch that ended.
      commandId: CommandId.make(`server:ci-run-watch:${key}:${itemId}:${run.attempt}`),
      threadId,
      runs: [run],
    });
  });

  const follow = Effect.fn("CiRunWatchReactor.follow")(function* (
    threadId: ThreadId,
    item: CommandExecution,
    intents: ReadonlyArray<CiRunIntent>,
  ) {
    const shell = yield* engine.getThreadShell(threadId);
    if (shell === null) return;
    // The conversation shows what its subagents run, and only they hear the result.
    const quiet = shell.lineage.relationshipToParent === "subagent";
    const listThreadId = quiet ? shell.lineage.rootThreadId : threadId;
    const list = (run: ThreadCiRun, again = false) =>
      watch(listThreadId, item.id, quiet ? { ...run, quiet } : run, again);
    const root =
      shell.worktreePath ??
      Option.getOrUndefined(yield* projects.get(shell.projectId))?.workspaceRoot;
    if (root === undefined) return;
    const addedAt = DateTime.formatIso(yield* DateTime.now);
    const startedMs = DateTime.toEpochMillis(item.startedAt ?? item.updatedAt);

    // GitHub gives the second a run was created in.
    const startedByCommand = (run: WorkflowRun) =>
      Date.parse(run.createdAt) >= Math.floor(startedMs / 1_000) * 1_000;

    const listed = (key: CiRunKey) =>
      Effect.map(engine.getThreadShell(listThreadId), (listing) =>
        listing?.ciRuns?.find((row) => ciRunKeyOf(row) === ciRunKeyOf(key)),
      );

    /** A run can end before T3 sees it; one from before the command is old news. */
    const listEnded = Effect.fnUntraced(function* (run: WorkflowRun) {
      if (!startedByCommand(run) || run.conclusion === "skipped") return;
      if ((yield* listed(run)) === undefined) yield* list(endedCiRunOf(run, addedAt));
    });

    const followRun = Effect.fn("CiRunWatchReactor.followRun")(function* (
      intent: Extract<CiRunIntent, { readonly kind: "run" | "rerun" }>,
    ) {
      const repository =
        intent.repository ?? (yield* source.repositoryAt(path.resolve(root, intent.cwd)));
      if (repository === null) return;
      const key = { ...repository, runId: intent.runId };
      const read = source.read(key).pipe(
        Effect.retry({
          while: (error) => error.reason !== "unreadable",
          schedule: Schedule.spaced("5 seconds"),
          times: 3,
        }),
      );
      if (intent.kind === "rerun") {
        for (const seconds of RERUN_LOOKS_SECONDS) {
          yield* Effect.sleep(`${seconds} seconds`);
          const run = yield* read;
          if (run.status === "completed") continue;
          return yield* list(threadCiRunOf(run, addedAt), true);
        }
        return;
      }
      yield* read.pipe(
        Effect.flatMap((run) =>
          run.status === "completed" ? listEnded(run) : list(threadCiRunOf(run, addedAt)),
        ),
        Effect.catchTags({
          WorkflowRunError: (error) =>
            // A checkout is only a guess at the repository, and a command that failed told the agent.
            error.reason !== "unreadable" ||
            intent.repository === null ||
            item.status === "failed" ||
            isOrchestrationV2WorkActive(item.status)
              ? Effect.void
              : list({
                  ...key,
                  name: `Run ${key.runId}`,
                  status: "unreadable",
                  conclusion: null,
                  attempt: 1,
                  startedAt: null,
                  completedAt: addedAt,
                  addedAt,
                  watching: false,
                }),
        }),
      );
    });

    const followPrinted = Effect.fn("CiRunWatchReactor.followPrinted")(function* (
      intent: Extract<CiRunIntent, { readonly kind: "printed" }>,
    ) {
      if (intent.repository === null) return;
      const key = { ...intent.repository, runId: intent.runId };
      // Reading about a subagent's run is not waiting for it.
      if ((yield* listed(key))?.watching) return;
      const run = yield* source.read(key).pipe(
        Effect.retry({
          while: (error) => error.reason !== "unreadable",
          schedule: Schedule.spaced("5 seconds"),
          times: 3,
        }),
        // Printed text can name any run, even one made up for a test.
        Effect.catchTags({ WorkflowRunError: () => Effect.succeed(null) }),
      );
      if (run === null) return;
      if (run.status === "completed") return yield* listEnded(run);
      const elsewhere = [...watched].some(
        ([id, keys]) => id !== listThreadId && keys.has(ciRunKeyOf(run)),
      );
      if (elsewhere || (intent.listed && !startedByCommand(run))) return;
      yield* list(threadCiRunOf(run, addedAt));
    });

    /** On a draft pull request GitHub skips every job, one after the other. */
    const onlySkips = (run: WorkflowRun) =>
      source.jobs(run).pipe(
        Effect.map((jobs) => jobs.length > 0 && jobs.every((job) => job.conclusion === "skipped")),
        Effect.orElseSucceed(() => false),
      );

    const followCommit = Effect.fn("CiRunWatchReactor.followCommit")(function* (
      intent: Extract<CiRunIntent, { readonly kind: "commit" }>,
    ) {
      const cwd = path.resolve(root, intent.cwd);
      const repository = intent.repository ?? (yield* source.repositoryAt(cwd));
      const headSha = yield* source.commitAt(cwd, intent.rev);
      if (repository === null || headSha === null) return;
      const found = new Set<number>();
      let last = false;
      for (const seconds of COMMIT_LOOKS_SECONDS) {
        yield* Effect.sleep(`${seconds} seconds`);
        const runs = yield* source.forCommit({ ...repository, headSha }).pipe(
          Effect.catchTags({
            WorkflowRunError: (error) => Effect.succeed(error.reason === "unreadable" ? null : []),
          }),
        );
        if (runs === null) return;
        let skipping = false;
        for (const run of runs) {
          if (
            found.has(run.runId) ||
            found.size >= COMMIT_RUNS_MAX ||
            Date.parse(run.createdAt) < startedMs - CLOCK_MARGIN_MS ||
            run.conclusion === "skipped"
          ) {
            continue;
          }
          if (yield* onlySkips(run)) {
            skipping ||= run.status !== "completed";
            continue;
          }
          found.add(run.runId);
          yield* list(threadCiRunOf(run, addedAt));
        }
        // One more look after the first find, since workflows start moments apart.
        if (last && !skipping) return;
        last = found.size > 0;
      }
    });

    yield* Effect.forEach(
      intents,
      (intent) =>
        (intent.kind === "commit"
          ? followCommit(intent)
          : intent.kind === "printed"
            ? followPrinted(intent)
            : followRun(intent)
        ).pipe(Effect.catchCause(logFailure("following a CI run failed", { threadId }))),
      { concurrency: 4, discard: true },
    );
  });

  const seen = new Map<string, "running" | "ended">();
  /** Whether the command started or ended since its last event. */
  const moved = (item: CommandExecution) => {
    const active = isOrchestrationV2WorkActive(item.status);
    const known = seen.get(item.id);
    if (known === "ended" || (active && known === "running") || item.input === "") return false;
    seen.set(item.id, active ? "running" : "ended");
    dropOldest(seen);
    return true;
  };

  const followInBackground = (
    threadId: ThreadId,
    item: CommandExecution,
    intents: ReadonlyArray<CiRunIntent>,
  ) =>
    follow(threadId, item, intents).pipe(
      Effect.catchCause(logFailure("following a command's CI runs failed", { threadId })),
      FiberSet.run(additions),
      Effect.asVoid,
    );

  const startWaits = (
    threadId: ThreadId,
    item: CommandExecution,
    intents: ReadonlyArray<CiRunIntent>,
    background: boolean,
  ) => {
    for (const intent of intents) {
      if (intent.kind !== "run" && (intent.kind !== "printed" || intent.listed)) continue;
      const key = inThread(threadId, intent.runId);
      // Another command may only read what the one that waits has printed.
      if (!waiting.has(key)) waiting.set(key, { itemId: item.id, background });
    }
    dropOldest(waiting);
  };

  /** The agent has what the command printed, unless `endedAt` is null: Stop interrupted it. */
  const endWaits = Effect.fnUntraced(function* (itemId: string, endedAt: number | null) {
    let ended = false;
    for (const [key, wait] of waiting) {
      if (wait.itemId !== itemId) continue;
      ended = true;
      waiting.delete(key);
      if (endedAt !== null) returned.set(key, endedAt);
    }
    dropOldest(returned);
    if (ended) yield* Queue.offer(poke, undefined);
  });

  const onCommand = Effect.fn("CiRunWatchReactor.onCommand")(function* (
    threadId: ThreadId,
    item: CommandExecution,
    background: boolean,
  ) {
    const ended = !background && !isOrchestrationV2WorkActive(item.status);
    const intents = ciRunIntents({
      input: item.input,
      output: item.output ?? "",
      ended,
      succeeded: item.status === "completed" && (item.exitCode ?? 0) === 0,
    });
    startWaits(
      threadId,
      item,
      ended ? intents.filter(({ kind }) => kind === "run") : intents,
      background,
    );
    if (background) {
      for (const wait of waiting.values()) if (wait.itemId === item.id) wait.background = true;
    }
    if (ended) {
      const heard = item.status === "completed" || item.status === "failed";
      yield* endWaits(item.id, heard ? yield* Clock.currentTimeMillis : null);
    }
    if (intents.length > 0) yield* followInBackground(threadId, item, intents);
  });

  /** Runs read from the output of a command that goes on, which may print them again and again. */
  const printed = new Set<string>();
  const onOutput = Effect.fnUntraced(function* (
    threadId: ThreadId,
    item: CommandExecution,
    output: string,
    background: boolean,
  ) {
    const fresh = new Set(printedRunIds(output).filter((id) => !printed.has(`${item.id}\0${id}`)));
    if (fresh.size === 0) return;
    for (const id of fresh) printed.add(`${item.id}\0${id}`);
    dropOldest(printed);
    const intents = ciRunIntents({
      input: item.input,
      output,
      ended: false,
      succeeded: false,
    }).filter((intent) => intent.kind === "printed" && fresh.has(intent.runId));
    if (intents.length === 0) return;
    // A command that goes on after it named a run waits for it, and ends with its result.
    if (background || seen.get(item.id) !== "ended") {
      startWaits(threadId, item, intents, background);
    }
    yield* followInBackground(threadId, item, intents);
  });

  const readOutput = Effect.fn("CiRunWatchReactor.readOutput")(function* (
    file: string,
    offset: number,
  ) {
    const info = yield* fileSystem.stat(file);
    const writtenAt = Option.getOrUndefined(info.mtime)?.getTime();
    const size = Number(info.size);
    if (size === offset) return { text: "", offset, writtenAt };
    const start = Math.max(size < offset ? 0 : offset, size - OUTPUT_READ_MAX_BYTES);
    const handle = yield* fileSystem.open(file, { flag: "r" });
    yield* handle.seek(BigInt(start), "start");
    const bytes = Option.getOrElse(yield* handle.readAlloc(size - start), () => new Uint8Array());
    // What was left out must not join the two parts into one number.
    const gap = start === offset ? "" : "\n";
    return {
      text: gap + new TextDecoder().decode(bytes),
      offset: start + bytes.byteLength,
      writtenAt,
    };
  }, Effect.scoped);

  /** Claude answers at once for a background command, so its runs are read from its output file. */
  const followOutputFile = Effect.fn("CiRunWatchReactor.followOutputFile")(
    function* (
      threadId: ThreadId,
      item: CommandExecution,
      launch: NonNullable<ReturnType<typeof backgroundLaunch>>,
    ) {
      let offset = 0;
      let kept = "";
      let listed = false;
      for (let look = 1; ; look++) {
        yield* Effect.sleep(`${Math.min(look + 2, OUTPUT_LOOK_SECONDS_MAX)} seconds`);
        const pending = [...tasks.values()].some((ids) => ids.has(launch.taskId));
        listed ||= pending;
        const read = yield* readOutput(launch.file, offset).pipe(
          Effect.orElseSucceed(() => ({ text: "", offset, writtenAt: undefined })),
        );
        const text = kept + read.text;
        offset = read.offset;
        kept = text.slice(-OUTPUT_OVERLAP_CHARS);
        const end = backgroundEnd(kept);
        // The provider can list a task that ended until the agent's turn does.
        if (end === null && (pending || (!listed && look < UNLISTED_LOOKS))) {
          if (read.text !== "") yield* onOutput(threadId, item, text, true);
          continue;
        }
        yield* onOutput(threadId, item, `${text}\n`, true);
        yield* endWaits(
          item.id,
          end?.killed ? null : (read.writtenAt ?? (yield* Clock.currentTimeMillis)),
        );
        const whole = yield* readOutput(launch.file, 0).pipe(
          Effect.orElseSucceed(() => ({ text: "" })),
        );
        const started = ciRunIntents({
          input: item.input,
          output: whole.text,
          ended: true,
          succeeded: end?.succeeded === true,
        }).filter(({ kind }) => kind !== "printed");
        if (started.length > 0) yield* followInBackground(threadId, item, started);
        return;
      }
    },
    (effect, _threadId, item) => Effect.ensuring(effect, endWaits(item.id, null)),
  );

  const onRuns = (threadId: ThreadId, runs: ReadonlyArray<ThreadCiRun>, live: boolean) =>
    Effect.suspend(() => {
      const before = watched.get(threadId) ?? new Set<string>();
      const present = new Set(runs.map(ciRunKeyOf));
      const after = new Set(runs.filter((run) => run.watching).map(ciRunKeyOf));
      if (live) {
        for (const key of before) if (!present.has(key)) dismissed.add(inThread(threadId, key));
        dropOldest(dismissed);
      }
      if (after.size === 0) watched.delete(threadId);
      else watched.set(threadId, after);
      return after.difference(before).size > 0 ? Queue.offer(poke, undefined) : Effect.void;
    });

  const start: CiRunWatchReactor["Service"]["start"] = Effect.fn("CiRunWatchReactor.start")(
    function* () {
      yield* forkParked(
        Stream.runForEach(engine.streamReactorEvents("withTurnItems"), (event) => {
          switch (event.type) {
            case "turn-item.updated": {
              const item = event.payload;
              if (item.type !== "command_execution") return Effect.void;
              if (!moved(item)) {
                // Providers without live output update the row while the command runs.
                return isOrchestrationV2WorkActive(item.status) && item.input !== ""
                  ? onOutput(event.threadId, item, item.output ?? "", false)
                  : Effect.void;
              }
              const launch = item.status === "completed" ? backgroundLaunch(item.output) : null;
              return onCommand(event.threadId, item, launch !== null).pipe(
                Effect.andThen(
                  launch === null
                    ? Effect.void
                    : followOutputFile(event.threadId, item, launch).pipe(
                        Effect.catchCause(
                          logFailure("reading a background command's output failed", {
                            threadId: event.threadId,
                          }),
                        ),
                        FiberSet.run(additions),
                      ),
                ),
              );
            }
            case "provider-thread.updated": {
              const { id, pendingBackgroundTasks = [] } = event.payload;
              if (pendingBackgroundTasks.length === 0) tasks.delete(id);
              else tasks.set(id, new Set(pendingBackgroundTasks.map(({ taskId }) => taskId)));
              return Effect.void;
            }
            case "thread.issue-synced":
              return onRuns(event.threadId, event.payload.ciRuns ?? [], true);
            default:
              return Effect.void;
          }
        }).pipe(
          Effect.provideService(VcsProcess.Background, true),
          Effect.catchCause(logFailure("CI run event stream failed", {})),
        ),
      );
      yield* forkParked(
        Stream.runForEach(commandOutput.ciRunOutput, ({ threadId, itemId, chunk }) => {
          const known = printedRunIds(chunk).every((id) => printed.has(`${itemId}\0${id}`));
          if (known) return Effect.void;
          return projections.getTurnItem({ threadId, itemId }).pipe(
            Effect.flatMap((item) =>
              item?.type === "command_execution"
                ? onOutput(threadId, item, chunk, false)
                : Effect.void,
            ),
            Effect.catchCause(logFailure("reading a command's CI runs failed", { threadId })),
          );
        }).pipe(Effect.provideService(VcsProcess.Background, true)),
      );
      yield* forkParked(
        Effect.gen(function* () {
          for (const threadId of yield* projections.getThreadIdsWatchingCiRuns) {
            const shell = yield* engine.getThreadShell(threadId);
            yield* onRuns(threadId, shell?.ciRuns ?? [], false);
          }
        }).pipe(
          Effect.catchCause(logFailure("reading watched CI runs failed", {})),
          Effect.andThen(
            Effect.suspend(() =>
              watched.size === 0
                ? Queue.take(poke)
                : Queue.take(poke).pipe(Effect.timeoutOption(POLL_INTERVAL)),
            ).pipe(Effect.andThen(pass), Effect.forever),
          ),
        ),
      );
    },
  );

  return CiRunWatchReactor.of({ start });
});

export const layer = Layer.effect(CiRunWatchReactor, make);
