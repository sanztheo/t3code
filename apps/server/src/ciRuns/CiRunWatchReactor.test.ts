import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodePath from "@effect/platform-node/NodePath";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { CiRunJob } from "@t3tools/contracts/ciRun";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  type WorkflowRun,
  WorkflowRunError,
} from "@t3tools/source-control-core/server/WorkflowRuns";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as TestClock from "effect/testing/TestClock";

import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { threadCiRunOf } from "./ciRuns.ts";
import * as CiRunSource from "./CiRunSource.ts";
import * as CiRunWatchReactor from "./CiRunWatchReactor.ts";

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const driver = ProviderDriverKind.make("codex");
const adapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by CI run watch tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  ProviderReplayHarness.layerWithRegistry(
    { name: "ci-run-watch-reactor" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: { providerInstances: { [modelSelection.instanceId]: { driver, enabled: true } } },
    },
  ),
  ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
).pipe(Layer.provideMerge(Layer.merge(NodeCrypto.layer, NodePath.layer)));

const AT = "2026-12-01T10:00:00Z";
const failedJob = {
  id: 9,
  url: null,
  name: "unit",
  status: "completed",
  conclusion: "failed",
  startedAt: AT,
  completedAt: "2026-12-01T10:01:00Z",
  steps: [
    {
      number: 1,
      name: "Run tests",
      status: "completed",
      conclusion: "failed",
      startedAt: AT,
      completedAt: AT,
    },
  ],
} satisfies CiRunJob;

/** One run on a fake GitHub, and a thread to follow it. */
const setup = Effect.fn("setup")(function* (name: string, runId: number) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make(`ci-${name}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make(`${threadId}-create`),
    threadId,
    projectId: ProjectId.make(`${threadId}-project`),
    title: "CI",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: process.cwd(),
  });
  const github: { run: WorkflowRun; jobs: ReadonlyArray<CiRunJob> } = {
    run: {
      host: "github.com",
      repository: "acme/web",
      runId,
      name: "Tests",
      status: "running",
      conclusion: null,
      attempt: 1,
      headSha: "abc",
      createdAt: AT,
      startedAt: AT,
      completedAt: null,
    },
    jobs: [],
  };
  const layerSource = Layer.succeed(CiRunSource.CiRunSource, {
    read: (key) =>
      key.runId === runId
        ? Effect.sync(() => github.run)
        : Effect.fail(new WorkflowRunError({ operation: "read", reason: "failed" })),
    jobs: () => Effect.sync(() => github.jobs),
    forCommit: () => Effect.succeed([]),
    failureLog: () => Effect.succeed("expected 1 to be 2"),
    repositoryAt: () => Effect.succeed(null),
    commitAt: () => Effect.succeed(null),
  });
  const startReactor = Layer.build(
    CiRunWatchReactor.layer.pipe(Layer.provide(layerSource), Layer.fresh),
  ).pipe(
    Effect.flatMap((context) =>
      CiRunWatchReactor.CiRunWatchReactor.pipe(
        Effect.flatMap((reactor) => reactor.start()),
        Effect.provideContext(context),
      ),
    ),
  );
  const row = Effect.map(orchestrator.getThreadShell(threadId), (shell) => shell?.ciRuns?.[0]);
  const wakes = Effect.map(orchestrator.getThreadProjection(threadId), ({ messages, runs }) =>
    messages.flatMap((message) =>
      message.notification === undefined
        ? []
        : [
            {
              summary: message.notification.summary,
              text: message.text,
              run: runs.find((candidate) => candidate.userMessageId === message.id)?.status,
            },
          ],
    ),
  );
  /** Lets polls pass until `ready`; the test times out if it never is. */
  const pollUntil = <A, E, R>(read: Effect.Effect<A, E, R>, ready: (value: A) => boolean) =>
    Effect.gen(function* () {
      for (;;) {
        const value = yield* read;
        if (ready(value)) return value;
        yield* TestClock.adjust(CiRunWatchReactor.POLL_INTERVAL);
      }
    });
  const watch = orchestrator.dispatch({
    type: "thread.ci-runs.watch",
    commandId: CommandId.make(`${threadId}-watch`),
    threadId,
    runs: [threadCiRunOf(github.run, AT)],
  });
  return { orchestrator, threadId, github, startReactor, row, wakes, pollUntil, watch };
});

it.layer(layerTest)("CiRunWatchReactor", (it) => {
  it.effect("follows a run its thread's command waits for, and tells its failure after Stop", () =>
    Effect.gen(function* () {
      const kit = yield* setup("stop", 501);
      const { orchestrator, threadId, github } = kit;
      const eventSink = yield* EventSink.EventSinkV2;
      yield* kit.startReactor;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}-work`),
        threadId,
        messageId: MessageId.make(`${threadId}-work`),
        text: "Ship it",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "defer_start" },
      });
      const work = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      const now = yield* DateTime.now;
      const command = (status: "running" | "interrupted") =>
        eventSink.commitCommand({
          commandId: CommandId.make(`${threadId}-command-${status}`),
          threadId,
          commandType: "provider-runtime.reconcile",
          acceptedAt: now,
          events: [
            {
              type: "turn-item.updated",
              id: EventId.make(`${threadId}-command-${status}`),
              threadId,
              runId: work.id,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(`${threadId}-command`),
                threadId,
                runId: work.id,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status,
                title: null,
                startedAt: now,
                completedAt: status === "running" ? null : now,
                updatedAt: now,
                type: "command_execution",
                input: "gh run watch 501 -R acme/web --exit-status",
              },
            },
          ],
          effects: [],
        });
      yield* command("running");
      yield* kit.pollUntil(kit.row, (row) => row?.watching === true);

      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make(`${threadId}-stop`),
        threadId,
        runId: work.id,
      });
      yield* command("interrupted");
      assert.isTrue((yield* kit.row)?.watching);

      github.jobs = [failedJob];
      const wakes = yield* kit.pollUntil(kit.wakes, (found) => found.length > 0);
      assert.equal(wakes[0]?.summary, "Tests failed at Run tests");
      assert.include(wakes[0]?.text, "expected 1 to be 2");
      assert.include(wakes[0]?.text, "https://github.com/acme/web/actions/runs/501");
      // It starts a turn of its own instead of waiting behind the stopped one.
      assert.equal(wakes[0]?.run, "starting");
    }),
  );

  it.effect("keeps a result that was queued when the user stopped the turn", () =>
    Effect.gen(function* () {
      const kit = yield* setup("queued", 502);
      const { orchestrator, threadId, github } = kit;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}-work`),
        threadId,
        messageId: MessageId.make(`${threadId}-work`),
        text: "Ship it",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      yield* kit.startReactor;
      yield* kit.watch;
      github.run = {
        ...github.run,
        status: "completed",
        conclusion: "success",
        completedAt: "2026-12-01T10:05:00Z",
      };
      const queued = yield* kit.pollUntil(kit.wakes, (found) => found.length > 0);
      assert.deepEqual(
        queued.map(({ summary, run }) => ({ summary, run })),
        [{ summary: "Tests succeeded", run: "queued" }],
      );
      const { runs } = yield* orchestrator.getThreadProjection(threadId);
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make(`${threadId}-stop`),
        threadId,
        runId: runs[0]!.id,
      });
      yield* kit.pollUntil(kit.wakes, (found) => found[0]?.run === "starting");
    }),
  );

  it.effect("tells each attempt once, resumes after a restart, and stops on request", () =>
    Effect.gen(function* () {
      const kit = yield* setup("restart", 503);
      const { orchestrator, threadId, github } = kit;
      const summaries = Effect.map(kit.wakes, (wakes) => wakes.map(({ summary }) => summary));

      const first = yield* Scope.make();
      yield* kit.startReactor.pipe(Scope.provide(first));
      yield* kit.watch;
      github.jobs = [failedJob];
      yield* kit.pollUntil(summaries, (found) => found.length === 1);
      yield* TestClock.adjust("2 minutes");
      assert.deepEqual(yield* summaries, ["Tests failed at Run tests"]);
      assert.isTrue((yield* kit.row)?.watching);
      yield* Scope.close(first, Exit.void);

      // The run was started again and ended while T3 Code was closed.
      github.jobs = [];
      github.run = {
        ...github.run,
        attempt: 2,
        status: "completed",
        conclusion: "success",
        completedAt: "2026-12-01T10:05:00Z",
      };
      yield* kit.startReactor;
      yield* kit.pollUntil(summaries, (found) => found.length === 2);
      assert.deepEqual(yield* summaries, ["Tests failed at Run tests", "Tests succeeded"]);
      const ended = yield* kit.row;
      assert.deepEqual(
        { watching: ended?.watching, conclusion: ended?.conclusion },
        { watching: false, conclusion: "success" },
      );

      github.run = { ...github.run, attempt: 3, status: "running", conclusion: null };
      yield* orchestrator.dispatch({
        type: "thread.ci-runs.watch",
        commandId: CommandId.make(`${threadId}-watch-again`),
        threadId,
        runs: [threadCiRunOf(github.run, "2026-12-01T10:06:00Z")],
      });
      yield* orchestrator.dispatch({
        type: "thread.ci-run.unwatch",
        commandId: CommandId.make(`${threadId}-unwatch`),
        threadId,
        host: "github.com",
        repository: "acme/web",
        runId: 503,
      });
      github.jobs = [failedJob];
      yield* TestClock.adjust("2 minutes");
      assert.lengthOf(yield* summaries, 2);
      assert.isUndefined(yield* kit.row);
    }),
  );
});
