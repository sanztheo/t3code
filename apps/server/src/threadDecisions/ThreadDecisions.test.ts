import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import * as ThreadDecisions from "./ThreadDecisions.ts";

const database = NodeSqliteClient.layer({ filename: ":memory:" });
const layer = it.layer(Layer.merge(database, ThreadDecisions.layer.pipe(Layer.provide(database))));

const threadId = ThreadId.make("thread");
const at = "2026-12-01T10:00:00.000Z";

const insertQuestion = (input: {
  readonly id: string;
  readonly ordinal: number;
  readonly thread?: string;
  readonly itemAnswer?: string;
  readonly request: { readonly status: string; readonly answer?: string };
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const thread = input.thread ?? threadId;
    const requestId = `request-${input.id}`;
    const itemStatus = input.request.status === "pending" ? "waiting" : "completed";
    const payload = {
      id: input.id,
      threadId: thread,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: input.ordinal,
      status: itemStatus,
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      type: "user_input_request",
      requestId,
      questions: [{ id: "0", header: input.id, question: "Which one?", options: [] }],
      ...(input.itemAnswer === undefined
        ? {}
        : {
            questionAnswer: {
              requestId,
              answers: { "0": input.itemAnswer },
              attachmentsByQuestionId: {},
            },
          }),
    };
    const request =
      input.request.answer === undefined ? {} : { answers: { "0": input.request.answer } };
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
      VALUES (${input.id}, ${thread}, ${input.ordinal}, 'user_input_request', ${itemStatus}, ${at},
        ${JSON.stringify(payload)})
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runtime_requests
        (runtime_request_id, thread_id, node_id, kind, status, created_at, resolved_at, payload_json)
      VALUES (${requestId}, ${thread}, 'node', 'user_input', ${input.request.status}, ${at}, ${at},
        ${JSON.stringify(request)})
    `;
  });

layer("ThreadDecisions", (it) => {
  it.effect("lists a thread's closed questions newest first, with the answer each one got", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      yield* insertQuestion({
        id: "oldest",
        ordinal: 1,
        itemAnswer: "Mine",
        request: { status: "resolved" },
      });
      yield* insertQuestion({
        id: "provider-answered",
        ordinal: 2,
        request: { status: "resolved", answer: "Theirs" },
      });
      yield* insertQuestion({ id: "expired", ordinal: 3, request: { status: "expired" } });
      yield* insertQuestion({ id: "waiting", ordinal: 4, request: { status: "pending" } });
      yield* insertQuestion({
        id: "elsewhere",
        ordinal: 5,
        thread: "other",
        itemAnswer: "Other",
        request: { status: "resolved" },
      });

      const decisions = yield* ThreadDecisions.ThreadDecisions;
      const list = (limit: number) =>
        Effect.map(decisions.list({ threadId, limit, revision: "" }), (result) => ({
          hasMore: result.hasMore,
          answers: result.decisions.map(({ itemId, answer }) => [itemId, answer?.answers["0"]]),
        }));

      assert.deepEqual(yield* list(10), {
        hasMore: false,
        answers: [
          ["expired", undefined],
          ["provider-answered", "Theirs"],
          ["oldest", "Mine"],
        ],
      });
      assert.deepEqual(yield* list(1), { hasMore: true, answers: [["expired", undefined]] });
    }),
  );
});
