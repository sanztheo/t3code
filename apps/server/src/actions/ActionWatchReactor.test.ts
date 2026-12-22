// oxlint-disable effecttsgo/node-builtin-import -- the tools under test are real processes that print to a file descriptor.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ThreadAction } from "@t3tools/contracts/threadAction";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ActionProcesses from "./ActionProcesses.ts";
import { actionPaths } from "./actionProgram.ts";
import * as ActionWatchReactor from "./ActionWatchReactor.ts";
import * as ThreadActionService from "./ThreadActionService.ts";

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
  openSession: () => Effect.die("sessions are not used by action watch tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const layerPlatform = Layer.mergeAll(NodeCrypto.layer, NodeServices.layer);
/** The system answers in real time, which the test's clock outruns. */
const layerProcesses = Layer.effect(
  ActionProcesses.ActionProcesses,
  Effect.map(ActionProcesses.ActionProcesses, ({ table, tasks }) => ({
    table: TestClock.withLive(table),
    tasks: (pids?: ReadonlyArray<number>) => TestClock.withLive(tasks(pids)),
  })),
).pipe(Layer.provide(ActionProcesses.layer), Layer.provide(ProcessRunner.layer));
const layerTest = Layer.mergeAll(
  ProviderReplayHarness.layerWithRegistry(
    { name: "action-watch-reactor" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: { providerInstances: { [modelSelection.instanceId]: { driver, enabled: true } } },
    },
  ),
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-actions-" }),
  layerProcesses,
).pipe(Layer.provideMerge(layerPlatform));

/** What a tool puts in its script. `wait` holds it until the test goes on. */
const TOOL = `
action() { [ -z "\${T3CODE_ACTION:-}" ] || "$T3CODE_ACTION" "$@" 2>/dev/null || :; }
wait_for_test() { read -r _ || :; }
`;

/** A thread, a folder for its tools, and the reactor that follows them. */
const setup = Effect.fn("setup")(function* (name: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hub = yield* CommandOutputHub.CommandOutputHub;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const paths = actionPaths(stateDir, path);
  const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-actions-tools-" });
  yield* fileSystem.makeDirectory(path.join(folder, "tasks"));
  // The tools read the real clock.
  yield* TestClock.setTime(yield* TestClock.withLive(Clock.currentTimeMillis));

  const createThread = (threadId: ThreadId) =>
    orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`${threadId}-create`),
      threadId,
      projectId: ProjectId.make(`${threadId}-project`),
      title: "Actions",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: folder,
    });
  const threadId = ThreadId.make(`actions-${name}`);
  yield* createThread(threadId);

  const startReactor = Layer.build(ActionWatchReactor.layer.pipe(Layer.fresh)).pipe(
    Effect.flatMap((context) =>
      ActionWatchReactor.ActionWatchReactor.pipe(
        Effect.flatMap((reactor) => reactor.start()),
        Effect.provideContext(context),
      ),
    ),
    // Events are not replayed: the reactor must be listening before the test commits one.
    Effect.andThen(TestClock.adjust("1 second")),
  );
  const rows = Effect.map(
    orchestrator.getThreadShell(threadId),
    (shell): ReadonlyArray<ThreadAction> => shell?.actions ?? [],
  );
  /** Lets looks pass until `ready`; the test times out if it never is. */
  const pollUntil = (ready: (found: ReadonlyArray<ThreadAction>) => boolean) =>
    Effect.gen(function* () {
      for (;;) {
        const found = yield* rows;
        if (ready(found)) return found;
        yield* TestClock.adjust("1 second");
      }
    });

  let events = 0;
  const commit = Effect.fnUntraced(function* (
    event: (base: {
      readonly id: EventId;
      readonly occurredAt: DateTime.Utc;
    }) => OrchestrationV2DomainEvent,
  ) {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const id = `${threadId}-event-${++events}`;
    yield* eventSink.commitCommand({
      commandId: CommandId.make(id),
      threadId,
      commandType: "provider-runtime.reconcile",
      acceptedAt: now,
      events: [event({ id: EventId.make(id), occurredAt: now })],
      effects: [],
    });
  });

  const itemIdOf = (command: string) => TurnItemId.make(`${threadId}-${command}`);
  const command = (
    label: string,
    status: "running" | "completed" | "failed" | "interrupted" | "cancelled",
    fields: {
      readonly input?: string;
      readonly description?: string;
      readonly output?: string;
      readonly exitCode?: number;
      readonly nativeId?: string;
    } = {},
  ) =>
    commit((base) => ({
      ...base,
      type: "turn-item.updated",
      threadId,
      payload: {
        id: itemIdOf(label),
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef:
          fields.nativeId === undefined
            ? null
            : { driver, nativeId: fields.nativeId, strength: "strong" },
        parentItemId: null,
        ordinal: 1,
        status,
        title: null,
        startedAt: base.occurredAt,
        completedAt: status === "running" ? null : base.occurredAt,
        updatedAt: base.occurredAt,
        type: "command_execution",
        input: fields.input ?? "./tool.sh",
        output: fields.output ?? "",
        ...(fields.description === undefined ? {} : { description: fields.description }),
        ...(fields.exitCode === undefined ? {} : { exitCode: fields.exitCode }),
      },
    }));

  const outputFile = (taskId: string) => path.join(folder, "tasks", `${taskId}.output`);
  /** What Claude answers for a command it runs in the background. */
  const launched = (taskId: string) =>
    `Command running in background with ID: ${taskId}. Output is being written to: ${outputFile(taskId)}. You will be notified when it completes.`;
  /** The background tasks the provider lists. */
  const listed = (...taskIds: ReadonlyArray<string>) =>
    commit((base) => ({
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
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: taskIds.map((taskId) => ({ taskId, kind: "command" as const })),
        createdAt: base.occurredAt,
        updatedAt: base.occurredAt,
      },
    }));

  const script = (file: string, body: string) =>
    fileSystem.writeFileString(path.join(folder, file), `#!/bin/sh\n${TOOL}${body}`, {
      mode: 0o700,
    });

  /** Runs a command as Claude does: its shell prints to the file of its task. */
  const run = (taskId: string, line: string, environment: Readonly<Record<string, string>> = {}) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const output = NodeFS.openSync(outputFile(taskId), "a");
        // Claude runs bash or zsh. Another shell may redirect itself before it starts the tool.
        const child = NodeChildProcess.spawn("/bin/bash", ["-c", line], {
          cwd: folder,
          stdio: ["pipe", output, "ignore"],
          env: {
            PATH: "/usr/bin:/bin",
            T3CODE_ACTION: paths.program,
            T3CODE_THREAD_ID: threadId,
            ...environment,
          },
        });
        NodeFS.closeSync(output);
        const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
        return {
          goOn: Effect.sync(() => child.stdin?.write("\n")),
          kill: Effect.sync(() => child.kill("SIGKILL")).pipe(
            Effect.andThen(Effect.promise(() => exited)),
          ),
          ended: Effect.promise(() => exited),
        };
      }),
      ({ kill }) => kill,
    );

  return {
    orchestrator,
    hub,
    fileSystem,
    paths,
    threadId,
    startReactor,
    rows,
    pollUntil,
    itemIdOf,
    command,
    outputFile,
    launched,
    listed,
    script,
    run,
  };
});

const only = (found: ReadonlyArray<ThreadAction>) => {
  assert.lengthOf(found, 1);
  return found[0]!;
};

it.layer(layerTest)("ActionWatchReactor", (it) => {
  it.effect("shows one row for a tool and its command, though the tool prints elsewhere", () =>
    Effect.gen(function* () {
      const kit = yield* setup("linked");
      yield* kit.startReactor;
      yield* kit.script(
        "tool.sh",
        `A=$(action start "Ship · web #12")
         action step "$A" "Checks"; wait_for_test
         action step "$A" "Merge"; wait_for_test
         action end "$A" ok "Live"; exit 0`,
      );
      yield* kit.command("ship", "running");
      yield* kit.hub.append({
        threadId: kit.threadId,
        itemId: kit.itemIdOf("ship"),
        chunk: "",
        taskId: "task1",
      });
      const tool = yield* kit.run("task1", "./tool.sh > elsewhere.log 2>&1; true");
      // The command may get its own row first, which the tool's then replaces.
      const first = only(yield* kit.pollUntil((found) => found.some((row) => row.announced)));
      assert.include(first, { title: "Ship · web #12", announced: true, state: "running" });

      // Past the age at which a command gets a row of its own.
      yield* TestClock.adjust("2 minutes");
      yield* tool.goOn;
      const second = only(yield* kit.pollUntil(([row]) => row?.step === "Merge"));
      assert.equal(second.id, first.id);

      yield* tool.goOn;
      yield* tool.ended;
      const ended = only(yield* kit.pollUntil(([row]) => row?.state !== "running"));
      assert.include(ended, { state: "succeeded", announcedEnd: "ok", note: "Live" });
      // Success is only what the tool says until its command confirms it.
      yield* kit.command("ship", "failed", { exitCode: 1 });
      const refuted = only(yield* kit.pollUntil(([row]) => row?.state === "failed"));
      assert.include(refuted, { announcedEnd: "ok", exitCode: 1 });

      const steps = yield* ThreadActionService.ThreadActionService.pipe(
        Effect.flatMap((service) =>
          service.steps({ threadId: kit.threadId, actionId: refuted.id }),
        ),
        Effect.provide(ThreadActionService.layer),
      );
      assert.deepEqual(
        steps.steps.map(({ name, endedAt }) => [name, endedAt !== null]),
        [
          ["Checks", true],
          ["Merge", true],
        ],
      );
    }),
  );

  it.effect("tells how a tool that died stopped, or what it said to show then", () =>
    Effect.gen(function* () {
      const kit = yield* setup("killed");
      yield* kit.startReactor;
      yield* kit.script(
        "tool.sh",
        `A=$(action start "$1" --pid $$)
         action step "$A" "Merge"; [ -z "\${2:-}" ] || action on-stop "$A" "$2"; wait_for_test`,
      );
      const plain = yield* kit.run("task2", "exec ./tool.sh Plain");
      const merged = yield* kit.run("task3", "exec ./tool.sh Merged 'Merged, not confirmed'");
      yield* kit.pollUntil((found) => found.filter((row) => row.step === "Merge").length === 2);
      yield* plain.kill;
      yield* merged.kill;
      const rows = yield* kit.pollUntil(
        (found) => found.length === 2 && found.every((row) => row.state !== "running"),
      );
      const [died, warned] = ["Plain", "Merged"].map((title) =>
        rows.find((row) => row.title === title),
      );
      assert.include(died, { state: "interrupted", step: "Merge", announcedEnd: null });
      assert.include(warned, { state: "warned", note: "Merged, not confirmed" });
    }),
  );

  it.effect("closes the row of a script that hands its process to the next one", () =>
    Effect.gen(function* () {
      const kit = yield* setup("exec");
      yield* kit.startReactor;
      yield* kit.script(
        "first.sh",
        `action start First --pid $$ >/dev/null; wait_for_test; exec ./second.sh`,
      );
      yield* kit.script(
        "second.sh",
        `A=$(action start Second --pid $$); wait_for_test; action end "$A" ok`,
      );
      yield* kit.command("exec", "running", { nativeId: "call-1" });
      const tool = yield* kit.run("task4", "./first.sh", { CODEX_TOOL_CALL_ID: "call-1" });
      yield* kit.pollUntil((found) => found.length === 1);
      yield* tool.goOn;
      const both = yield* kit.pollUntil((found) => found.some((row) => row.state === "relayed"));
      assert.deepEqual(
        both.map(({ title, state }) => [title, state]),
        [
          ["First", "relayed"],
          ["Second", "running"],
        ],
      );
      yield* tool.goOn;
      yield* tool.ended;
      yield* kit.command("exec", "completed", { exitCode: 0 });
      const done = yield* kit.pollUntil((found) => found[1]?.state === "succeeded");
      assert.equal(done[0]?.state, "relayed");
    }),
  );

  it.effect(
    "does not blame a tool for the next one, nor for being stopped while it cleans up",
    () =>
      Effect.gen(function* () {
        const kit = yield* setup("blame");
        yield* kit.startReactor;
        /** By name: a command may get its own row before the tool below it starts. */
        const pollTool = (title: string, ready: (row: ThreadAction) => boolean) =>
          kit
            .pollUntil((found) => found.some((row) => row.title === title && ready(row)))
            .pipe(Effect.map((found) => found.find((row) => row.title === title)));
        yield* kit.script("one.sh", `A=$(action start One); wait_for_test; action end "$A" ok`);
        yield* kit.script(
          "two.sh",
          `A=$(action start Two); wait_for_test; action end "$A" fail; exit 1`,
        );
        yield* kit.command("both", "running", { nativeId: "call-2" });
        const both = yield* kit.run("task6", "./one.sh && ./two.sh", {
          CODEX_TOOL_CALL_ID: "call-2",
        });
        yield* pollTool("One", () => true);
        yield* both.goOn;
        yield* pollTool("Two", () => true);
        yield* both.goOn;
        yield* both.ended;
        yield* kit.command("both", "failed", { nativeId: "call-2", exitCode: 1 });
        yield* pollTool("Two", (row) => row.exitCode === 1);
        const told = yield* kit.rows;
        assert.deepEqual(
          told.map(({ title, state }) => [title, state]),
          [
            ["One", "succeeded"],
            ["Two", "failed"],
          ],
        );

        yield* kit.script(
          "bench.sh",
          `A=$(action start Bench); wait_for_test; action step "$A" Cleanup; wait_for_test; exit 143`,
        );
        yield* kit.command("bench", "running", { nativeId: "call-3" });
        const bench = yield* kit.run("task7", "./bench.sh", { CODEX_TOOL_CALL_ID: "call-3" });
        yield* pollTool("Bench", () => true);
        yield* kit.command("bench", "interrupted", { nativeId: "call-3" });
        yield* bench.goOn;
        yield* pollTool("Bench", (row) => row.step === "Cleanup");
        yield* bench.goOn;
        yield* bench.ended;
        const stopped = yield* pollTool("Bench", (row) => row.state !== "running");
        assert.equal(stopped?.state, "stopped");
      }),
  );

  it.effect("takes up after a restart what tools said meanwhile, and what commands wrote", () =>
    Effect.gen(function* () {
      const kit = yield* setup("restart");
      const first = yield* Scope.make();
      yield* kit.startReactor.pipe(Scope.provide(first));
      yield* kit.script(
        "tool.sh",
        `A=$(action start Bench); action step "$A" Start; wait_for_test
         action step "$A" Conversations; wait_for_test; action end "$A" ok`,
      );
      const tool = yield* kit.run("task5", "./tool.sh; true");
      for (const task of ["ended", "gone"]) {
        yield* kit.fileSystem.writeFileString(kit.outputFile(task), "");
        yield* kit.command(task, "running", { input: `./${task}.sh` });
        yield* kit.command(task, "completed", {
          input: `./${task}.sh`,
          output: kit.launched(task),
        });
      }
      yield* kit.listed("ended", "gone");
      yield* kit.pollUntil(
        (found) => found.length === 3 && found.some((row) => row.step === "Start"),
      );
      yield* Scope.close(first, Exit.void);

      yield* tool.goOn;
      yield* kit.fileSystem.writeFileString(
        kit.outputFile("ended"),
        "done\n\n[exited with code 0]\n",
      );
      yield* kit.startReactor;
      const states = (found: ReadonlyArray<ThreadAction>) =>
        Object.fromEntries(found.map((row) => [row.title, row.state]));
      const after = yield* kit.pollUntil(
        (found) =>
          found.some((row) => row.step === "Conversations") &&
          found.filter((row) => row.state === "running").length === 1,
      );
      assert.deepEqual(states(after), {
        Bench: "running",
        "ended.sh": "finished",
        "gone.sh": "unknown",
      });
      yield* tool.goOn;
      yield* tool.ended;
      const done = yield* kit.pollUntil((found) => found.every((row) => row.state !== "running"));
      assert.equal(states(done).Bench, "succeeded");
    }),
  );

  it.effect("shows a command after a minute, unless the thread shows the GitHub run it names", () =>
    Effect.gen(function* () {
      const kit = yield* setup("commands");
      yield* kit.startReactor;
      const runId = 7_700_001;
      yield* kit.orchestrator.dispatch({
        type: "thread.ci-runs.watch",
        commandId: CommandId.make(`${kit.threadId}-watch`),
        threadId: kit.threadId,
        runs: [
          {
            host: "github.com",
            repository: "acme/web",
            runId,
            name: "Tests",
            status: "running",
            conclusion: null,
            attempt: 1,
            startedAt: null,
            completedAt: null,
            addedAt: DateTime.formatIso(yield* DateTime.now),
            watching: true,
          },
        ],
      });
      const ends = {
        green: "[exited with code 0]",
        red: "[exited with code 3]",
        killed: "[killed]",
        run: "[exited with code 0]",
      };
      for (const task of Object.keys(ends)) {
        yield* kit.fileSystem.writeFileString(
          kit.outputFile(task),
          task === "run" ? `https://github.com/acme/web/actions/runs/${runId}\n` : "",
        );
        yield* kit.command(task, "running", { description: task });
        yield* kit.command(task, "completed", { description: task, output: kit.launched(task) });
      }
      yield* kit.command("short", "running", { description: "short" });
      yield* kit.listed(...Object.keys(ends));
      yield* TestClock.adjust("40 seconds");
      assert.isEmpty(yield* kit.rows);
      yield* kit.command("short", "completed", { description: "short" });
      const running = yield* kit.pollUntil((found) => found.length === 3);
      assert.isTrue(running.every((row) => row.state === "running" && !row.announced));

      for (const [task, end] of Object.entries(ends)) {
        yield* kit.fileSystem.writeFileString(kit.outputFile(task), `\n${end}\n`, { flag: "a" });
      }
      const ended = yield* kit.pollUntil((found) => found.every((row) => row.state !== "running"));
      assert.deepEqual(
        ended.map(({ title, state, exitCode }) => [title, state, exitCode]),
        [
          ["green", "finished", 0],
          ["red", "failed", 3],
          ["killed", "stopped", null],
        ],
      );
    }),
  );

  it.effect("tells how a command ended after its run, its task or its process seemed over", () =>
    Effect.gen(function* () {
      const kit = yield* setup("late");
      yield* kit.startReactor;
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* kit.orchestrator.dispatch({
        type: "thread.ci-runs.watch",
        commandId: CommandId.make(`${kit.threadId}-watch`),
        threadId: kit.threadId,
        runs: [
          {
            host: "github.com",
            repository: "acme/web",
            runId: 7_700_002,
            name: "Tests",
            status: "completed",
            conclusion: "success",
            attempt: 1,
            startedAt: now,
            completedAt: now,
            addedAt: now,
            watching: false,
          },
        ],
      });
      const deploy = {
        description: "deploy",
        input: "gh run watch 7700002 --exit-status && ./deploy.sh",
      };
      const codex = { description: "codex", nativeId: "call-4" };
      const server = { description: "server", output: kit.launched("server") };
      yield* kit.command("deploy", "running", deploy);
      yield* kit.command("codex", "running", codex);
      yield* kit.command("server", "running", server);
      // It stands for a process the command left behind, which still prints to the same file.
      yield* kit.run("server", "read -r _");
      yield* kit.command("server", "completed", server);
      yield* kit.listed("server");
      yield* kit.pollUntil((found) => found.length === 3);

      yield* kit.command("deploy", "failed", { ...deploy, exitCode: 1 });
      yield* kit.command("codex", "cancelled", codex);
      yield* kit.fileSystem.writeFileString(kit.outputFile("server"), "\n[exited with code 1]\n", {
        flag: "a",
      });
      yield* kit.listed();
      const ended = yield* kit.pollUntil((found) => found.every((row) => row.state !== "running"));
      const states = (found: ReadonlyArray<ThreadAction>) =>
        Object.fromEntries(found.map((row) => [row.title, row.state]));
      assert.deepEqual(states(ended), { deploy: "failed", codex: "unknown", server: "failed" });
      yield* kit.command("codex", "failed", { ...codex, exitCode: 1 });
      yield* kit.pollUntil((found) => states(found).codex === "failed");
    }),
  );

  it.effect("saves the counter of a 40-conversation bench at most 4 times a minute", () =>
    Effect.gen(function* () {
      const kit = yield* setup("bench");
      yield* kit.startReactor;
      yield* kit.script(
        "bench.sh",
        `A=$(action start Bench); action step "$A" Conversations
         i=0; while [ $i -lt 40 ]; do wait_for_test; i=$((i+1)); action progress "$A" $i/40 conversations; done
         wait_for_test; action end "$A" ok`,
      );
      let saves = 0;
      yield* kit.orchestrator.streamReactorEvents("lifecycle").pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (event.type === "thread.issue-synced" && event.threadId === kit.threadId) saves++;
          }),
        ),
        Effect.forkScoped,
      );
      const bench = yield* kit.run("bench", "./bench.sh");
      yield* kit.pollUntil(([row]) => row?.step === "Conversations");
      const startedAt = yield* Clock.currentTimeMillis;
      const before = saves;
      for (let done = 1; done <= 40; done++) {
        yield* bench.goOn;
        yield* TestClock.adjust("5 seconds");
      }
      yield* kit.pollUntil(([row]) => row?.progress?.done === 40);
      const minutes = ((yield* Clock.currentTimeMillis) - startedAt) / 60_000;
      assert.isAtMost((saves - before) / minutes, 4);
      yield* bench.goOn;
      yield* kit.pollUntil(([row]) => row?.state === "succeeded");
    }),
  );
});
