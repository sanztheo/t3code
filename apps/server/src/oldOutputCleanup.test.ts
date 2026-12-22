import { assert, it } from "@effect/vitest";
import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { REMOVED_OUTPUT_NOTE } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  makeDynamicToolItem,
  makeThread,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../testkit/PersistenceLayers.ts";
import { makeOldOutputCleanup } from "./oldOutputCleanup.ts";
import * as EventSink from "./orchestration-v2/EventSink.ts";
import * as ProjectionMaintenance from "./orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "./serverSettings.ts";

const NOW = DateTime.makeUnsafe("2026-12-21T12:00:00.000Z");
const threadId = ThreadId.make("thread:old-output");
const LONG = "raw output line\n".repeat(200);
const IMAGE = { type: "image", data: "aGVsbG8=", mimeType: "image/png" };

type CommandItem = Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>;

const daysAgo = (days: number) => DateTime.subtract(NOW, { days });

function command(id: string, days: number, overrides: Partial<CommandItem> = {}): CommandItem {
  const at = daysAgo(days);
  return {
    id: TurnItemId.make(id),
    type: "command_execution",
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    input: `run ${id}`,
    output: LONG,
    exitCode: 0,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
    ...overrides,
  };
}

const tool = (
  id: string,
  days: number,
  overrides: NonNullable<Parameters<typeof makeDynamicToolItem>[3]>,
) => makeDynamicToolItem(threadId, TurnItemId.make(id), daysAgo(days), overrides);

const setup = Effect.fnUntraced(function* (items: ReadonlyArray<OrchestrationV2TurnItem>) {
  yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
  const sink = yield* EventSink.EventSinkV2;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  yield* sink.write({
    events: [
      threadCreatedEvent("event:thread", makeThread(threadId, daysAgo(60))),
      ...items.map((item, index) =>
        turnItemUpdatedEvent(`event:${item.id}`, { ...item, ordinal: index + 1 }),
      ),
    ],
  });
  const cleanup = yield* makeOldOutputCleanup;
  return {
    pass: cleanup.run(Effect.void),
    takeTally: cleanup.takeTally,
    read: (id: string) => store.getTurnItem({ threadId, itemId: TurnItemId.make(id) }),
  };
});

const layerWith = (commandOutputAfterDays?: number | null) =>
  Layer.mergeAll(
    makePersistenceLayers().layerAll,
    ServerSettings.layerTest(
      commandOutputAfterDays === undefined ? {} : { storageCleanup: { commandOutputAfterDays } },
    ),
  );

const outputOf = (item: OrchestrationV2TurnItem | null) =>
  item?.type === "command_execution" || item?.type === "dynamic_tool" ? item.output : undefined;

it.effect("empties old command output by default and keeps the command and how it ended", () =>
  Effect.gen(function* () {
    const { exitCode: _, ...withoutExitCode } = command("no-exit-code", 20);
    const { pass, read, takeTally } = yield* setup([
      command("failed", 20, { status: "failed", exitCode: 2 }),
      { ...withoutExitCode, output: `${LONG}Exit code: 1` },
      // Still running after weeks, which must not hold back the rows behind it.
      command("running", 20, { status: "running", completedAt: null }),
      command("finished-late", 20, { completedAt: daysAgo(1) }),
      command("old", 15),
      command("recent", 13),
    ]);
    yield* pass;

    const failed = yield* read("failed");
    assert.deepInclude(failed, {
      input: "run failed",
      status: "failed",
      exitCode: 2,
      output: `${REMOVED_OUTPUT_NOTE}: the command finished more than 14 days ago.`,
    });
    assert.equal(
      failed?.completedAt && DateTime.formatIso(failed.completedAt),
      DateTime.formatIso(daysAgo(20)),
    );
    assert.include(String(outputOf(yield* read("old"))), REMOVED_OUTPUT_NOTE);
    assert.deepInclude(yield* read("no-exit-code"), { outputIndicatesFailure: true });
    for (const id of ["running", "finished-late", "recent"]) {
      assert.equal(outputOf(yield* read(id)), LONG, id);
    }
    const tally = takeTally();
    assert.equal(tally.count, 3);
    assert.isAbove(tally.bytes, 2 * LONG.length);

    yield* pass;
    assert.equal(takeTally().count, 0);
    // The row the first pass stopped at is picked up once it is old enough itself.
    yield* TestClock.adjust("2 days");
    yield* pass;
    assert.include(String(outputOf(yield* read("recent"))), REMOVED_OUTPUT_NOTE);
  }).pipe(Effect.provide(layerWith())),
);

it.effect("keeps the user's answers, images, and what the chat itself shows", () =>
  Effect.gen(function* () {
    const answers = { questions: [LONG], answers: { [LONG]: "Yes" } };
    const sent = { sentMessage: LONG };
    const { pass, read } = yield* setup([
      tool("question", 20, { toolName: "AskUserQuestion", output: answers }),
      tool("sent", 20, { toolName: "mcp__t3-code__send_to_user", output: sent }),
      tool("screenshot", 20, {
        toolName: "Read",
        input: { file_path: "/repo/a.png" },
        output: { content: [{ type: "text", text: LONG }, IMAGE], isError: true },
      }),
    ]);
    yield* pass;

    assert.deepEqual(outputOf(yield* read("question")), answers);
    assert.deepEqual(outputOf(yield* read("sent")), sent);
    const screenshot = yield* read("screenshot");
    assert.deepInclude(screenshot, { toolName: "Read", input: { file_path: "/repo/a.png" } });
    assert.deepEqual(outputOf(screenshot), {
      content: [
        {
          type: "text",
          text: `${REMOVED_OUTPUT_NOTE}: the call finished more than 14 days ago.`,
        },
        IMAGE,
      ],
      isError: true,
    });
  }).pipe(Effect.provide(layerWith())),
);

it.effect("does nothing when set to never", () =>
  Effect.gen(function* () {
    const { pass, read } = yield* setup([command("old", 400)]);
    yield* pass;
    assert.equal(outputOf(yield* read("old")), LONG);
  }).pipe(Effect.provide(layerWith(null))),
);

it.effect("event log pruning drops the last other copy and does not bring the output back", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const { pass, read } = yield* setup([command("old", 20), command("newer", 1)]);
    yield* pass;
    yield* maintenance.pruneEventStore();
    yield* TestClock.adjust("1 day");
    yield* maintenance.pruneEventStore();

    const copies = yield* sql`
      SELECT event_id FROM orchestration_events
      WHERE event_id = 'event:old' AND payload_json LIKE '%raw output line%'
    `;
    assert.lengthOf(copies, 0);
    assert.include(String(outputOf(yield* read("old"))), REMOVED_OUTPUT_NOTE);
  }).pipe(Effect.provide(layerWith())),
);
