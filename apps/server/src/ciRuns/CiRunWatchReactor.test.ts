import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { CiRunJob } from "@t3tools/contracts/ciRun";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  type WorkflowRun,
  WorkflowRunError,
} from "@t3tools/source-control-core/server/WorkflowRuns";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as TestClock from "effect/testing/TestClock";

import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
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
).pipe(Layer.provideMerge(Layer.mergeAll(NodeCrypto.layer, NodeFileSystem.layer, NodePath.layer)));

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
    forCommit: () => Effect.sync(() => [github.run]),
    failureLog: () => Effect.succeed("expected 1 to be 2"),
    repositoryAt: () => Effect.succeed(null),
    commitAt: () => Effect.succeed("abc"),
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
    // Events are not replayed: the reactor must be listening before the test commits one.
    Effect.andThen(TestClock.adjust("1 second")),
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
  const commit = Effect.fnUntraced(function* (
    name: string,
    event: (base: {
      readonly id: EventId;
      readonly occurredAt: DateTime.Utc;
    }) => OrchestrationV2DomainEvent,
  ) {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    yield* eventSink.commitCommand({
      commandId: CommandId.make(`${threadId}-${name}`),
      threadId,
      commandType: "provider-runtime.reconcile",
      acceptedAt: now,
      events: [event({ id: EventId.make(`${threadId}-${name}`), occurredAt: now })],
      effects: [],
    });
  });
  const itemId = TurnItemId.make(`${threadId}-command`);
  const command = (
    status: "running" | "completed" | "interrupted",
    input: string,
    output = "",
    { owner = threadId, id = itemId, event = status as string } = {},
  ) =>
    commit(`${id}-${event}`, (base) => ({
      ...base,
      type: "turn-item.updated",
      threadId: owner,
      payload: {
        id,
        threadId: owner,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status,
        title: null,
        startedAt: base.occurredAt,
        completedAt: status === "running" ? null : base.occurredAt,
        updatedAt: base.occurredAt,
        type: "command_execution",
        input,
        output,
      },
    }));
  /** The agent's turn, which the commands belong to. */
  const work = orchestrator
    .dispatch({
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
    })
    .pipe(
      Effect.andThen(orchestrator.getThreadProjection(threadId)),
      Effect.map(({ runs }) => runs[0]!),
    );
  const url = `https://github.com/acme/web/actions/runs/${runId}`;
  return {
    orchestrator,
    threadId,
    github,
    startReactor,
    row,
    wakes,
    pollUntil,
    watch,
    commit,
    itemId,
    command,
    work,
    url,
  };
});

it.layer(layerTest)("CiRunWatchReactor", (it) => {
  it.effect("follows a run its thread's command waits for, and tells its failure after Stop", () =>
    Effect.gen(function* () {
      const kit = yield* setup("stop", 501);
      const { orchestrator, threadId, github } = kit;
      const waits = "gh run watch 501 -R acme/web --exit-status";
      yield* kit.startReactor;
      const work = yield* kit.work;
      yield* kit.command("running", waits);
      yield* kit.pollUntil(kit.row, (row) => row?.watching === true);

      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make(`${threadId}-stop`),
        threadId,
        runId: work.id,
      });
      yield* kit.command("interrupted", waits);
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
      yield* kit.work;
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

  it.effect.each([
    { name: "shows the run a command waits for, and leaves the result to it", live: true },
    { name: "does so for a provider that only updates the command's row", live: false },
  ])("$name", ({ live }) =>
    Effect.gen(function* () {
      const kit = yield* setup(live ? "live" : "row", 504);
      const { threadId, github, itemId } = kit;
      const hub = yield* CommandOutputHub.CommandOutputHub;
      yield* kit.startReactor;
      yield* kit.work;
      yield* kit.command("running", "./ship.sh");
      const output = `CI: ${kit.url}\n`;
      yield* live
        ? hub.append({ threadId, itemId, chunk: output })
        : kit.command("running", "./ship.sh", output, { event: "progress" });
      yield* kit.pollUntil(kit.row, (row) => row?.watching === true);

      github.run = {
        ...github.run,
        status: "completed",
        conclusion: "success",
        completedAt: "1970-01-01T00:00:00Z",
      };
      yield* kit.pollUntil(kit.row, (row) => row?.conclusion === "success");
      yield* kit.command("completed", "./ship.sh", `${output}green\n`);
      yield* kit.pollUntil(kit.row, (row) => row?.watching === false);
      assert.deepEqual(yield* kit.wakes, []);
    }),
  );

  it.effect.each([
    { name: "leaves a run to the background command that waits for it", waits: true },
    { name: "tells a run that outlives the background command", waits: false },
  ])("$name", ({ waits }) =>
    Effect.gen(function* () {
      const kit = yield* setup(waits ? "background" : "outlived", 505);
      const { threadId, github } = kit;
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped();
      yield* fileSystem.makeDirectory(`${folder}/tasks`);
      const file = `${folder}/tasks/b1.output`;
      yield* kit.startReactor;
      yield* kit.work;
      yield* kit.commit("roster", (base) => ({
        ...base,
        type: "provider-thread.updated",
        threadId,
        payload: {
          id: ProviderThreadId.make(`${threadId}-provider`),
          driver,
          providerInstanceId: modelSelection.instanceId,
          providerSessionId: null,
          appThreadId: threadId,
          ownerNodeId: null,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "active",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          pendingBackgroundTasks: [{ taskId: "b1", kind: "command" }],
          createdAt: base.occurredAt,
          updatedAt: base.occurredAt,
        },
      }));
      yield* kit.command(
        "completed",
        "./ship.sh",
        `building\nCommand running in background with ID: b1. Output is being written to: ${file}. You will be notified when it completes.`,
      );
      yield* TestClock.adjust("1 minute");
      yield* fileSystem.writeFileString(file, `CI: ${kit.url}\n`);
      yield* kit.pollUntil(kit.row, (row) => row?.watching === true);
      // The agent looks at the output in the meantime.
      yield* kit.command("completed", `sleep 9; cat ${file}`, `CI: ${kit.url}\n`, {
        id: TurnItemId.make(`${threadId}-look`),
      });

      const ended = `CI: ${kit.url}\n\n[exited with code 0]\n`;
      if (!waits) {
        yield* fileSystem.writeFileString(file, ended);
        yield* TestClock.adjust("1 minute");
      }
      github.run = {
        ...github.run,
        status: "completed",
        conclusion: "success",
        completedAt: waits ? AT : "2100-01-01T00:00:00Z",
      };
      yield* kit.pollUntil(kit.row, (row) => row?.conclusion === "success");
      if (waits) {
        yield* TestClock.adjust("1 minute");
        assert.isTrue((yield* kit.row)?.watching);
        yield* fileSystem.writeFileString(file, ended);
      }
      yield* kit.pollUntil(kit.row, (row) => row?.watching === false);
      assert.deepEqual(
        (yield* kit.wakes).map(({ summary }) => summary),
        waits ? [] : ["Tests succeeded"],
      );
    }),
  );

  it.effect("shows a push's run once one of its jobs is not skipped", () =>
    Effect.gen(function* () {
      const kit = yield* setup("push", 508);
      const { github } = kit;
      github.jobs = [{ ...failedJob, conclusion: "skipped" }];
      yield* kit.startReactor;
      yield* kit.command(
        "completed",
        "git push origin feature",
        "To github.com:acme/web.git\n   1111111..2222222  feature -> feature\n",
      );
      yield* TestClock.adjust("20 seconds");
      assert.isUndefined(yield* kit.row);
      github.jobs = [...github.jobs, { ...failedJob, status: "running", conclusion: null }];
      yield* kit.pollUntil(kit.row, (row) => row?.watching === true);
    }),
  );

  it.effect("shows a subagent's run in the conversation without waking its agent", () =>
    Effect.gen(function* () {
      const kit = yield* setup("root", 506);
      const { orchestrator, threadId, github } = kit;
      const child = ThreadId.make("ci-root-child");
      const root = (yield* orchestrator.getThreadProjection(threadId)).thread;
      yield* kit.commit("child", (base) => ({
        ...base,
        type: "thread.created",
        threadId: child,
        payload: {
          ...root,
          id: child,
          lineage: {
            rootThreadId: threadId,
            parentThreadId: threadId,
            relationshipToParent: "subagent",
          },
        },
      }));
      yield* kit.startReactor;
      yield* kit.command("completed", "./ship.sh", `CI: ${kit.url}\n`, { owner: child });
      yield* kit.pollUntil(kit.row, (row) => row?.watching === true);
      github.jobs = [failedJob];
      github.run = { ...github.run, status: "completed", conclusion: "failed", completedAt: AT };
      yield* kit.pollUntil(kit.row, (row) => row?.watching === false);
      assert.deepEqual(yield* kit.wakes, []);
      assert.isUndefined((yield* orchestrator.getThreadShell(child))?.ciRuns);
    }),
  );

  it.effect("leaves an older run to the conversation that already shows it", () =>
    Effect.gen(function* () {
      const owner = yield* setup("owner", 507);
      const reader = yield* setup("reader", 507);
      const old = "1969-12-31T23:00:00Z";
      for (const { github } of [owner, reader]) github.run = { ...github.run, createdAt: old };
      yield* reader.startReactor;
      yield* reader.command("completed", "gh run list -R acme/web", owner.url);
      yield* TestClock.adjust("1 minute");
      assert.isUndefined(yield* reader.row);

      yield* owner.watch;
      yield* TestClock.adjust("1 minute");
      const notes = yield* setup("notes", 507);
      yield* notes.command("completed", "tail ship.log", owner.url);
      yield* TestClock.adjust("1 minute");
      assert.isUndefined(yield* notes.row);
      yield* owner.orchestrator.dispatch({
        type: "thread.ci-run.unwatch",
        commandId: CommandId.make("ci-owner-unwatch"),
        threadId: owner.threadId,
        host: "github.com",
        repository: "acme/web",
        runId: 507,
      });
      const later = yield* setup("later", 507);
      yield* later.command("completed", "tail ship.log", owner.url);
      yield* later.pollUntil(later.row, (row) => row?.watching === true);
    }),
  );
});
