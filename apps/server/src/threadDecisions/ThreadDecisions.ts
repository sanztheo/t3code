import { OrchestrationV2TurnItemJson } from "@t3tools/contracts/orchestrationV2";
import { ProviderUserInputAnswers } from "@t3tools/contracts/providerPolicy";
import {
  type ThreadDecision,
  ThreadDecisionsError,
  type ThreadDecisions as ThreadDecisionsResult,
  type ThreadDecisionsInput,
} from "@t3tools/contracts/threadDecisions";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

/** Reads the questions a thread asked and what the user answered. */
export class ThreadDecisions extends Context.Service<
  ThreadDecisions,
  {
    readonly list: (
      input: ThreadDecisionsInput,
    ) => Effect.Effect<ThreadDecisionsResult, ThreadDecisionsError>;
  }
>()("t3/threadDecisions/ThreadDecisions") {}

const decodeItem = Schema.decodeUnknownEffect(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const decodeAnswers = Schema.decodeUnknownEffect(Schema.fromJsonString(ProviderUserInputAnswers));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const toDecision = Effect.fnUntraced(function* (row: {
    readonly payload_json: string;
    readonly closed_at: string;
    readonly answers_json: string | null;
  }) {
    const item = yield* decodeItem(row.payload_json);
    if (item.type !== "user_input_request") return [];
    // An answer the provider took itself is only on the request.
    const answers =
      item.questionAnswer === undefined && row.answers_json !== null
        ? yield* decodeAnswers(row.answers_json)
        : undefined;
    const answer =
      item.questionAnswer ??
      (answers === undefined
        ? undefined
        : { requestId: item.requestId, answers, attachmentsByQuestionId: {} });
    const decision: ThreadDecision = {
      itemId: item.id,
      closedAt: row.closed_at,
      questions: item.questions,
      ...(answer === undefined ? {} : { answer }),
    };
    return [decision];
  });

  const list = Effect.fn("ThreadDecisions.list")(
    function* (input: ThreadDecisionsInput) {
      // The index is named because the planner otherwise walks the whole thread by ordinal.
      const rows = yield* sql<{
        payload_json: string;
        closed_at: string;
        answers_json: string | null;
      }>`
        SELECT
          item.payload_json,
          COALESCE(request.resolved_at, item.updated_at) AS closed_at,
          CASE WHEN request.status = 'resolved'
            THEN json_extract(request.payload_json, '$.answers') END AS answers_json
        FROM orchestration_v2_projection_turn_items AS item
          INDEXED BY orchestration_v2_projection_turn_items_thread_type_idx
        LEFT JOIN orchestration_v2_projection_runtime_requests AS request
          ON request.runtime_request_id = json_extract(item.payload_json, '$.requestId')
        WHERE item.thread_id = ${input.threadId}
          AND item.type = 'user_input_request'
          AND COALESCE(request.status, item.status) NOT IN ('pending', 'running', 'waiting')
        ORDER BY item.ordinal DESC, item.turn_item_id DESC
        LIMIT ${input.limit + 1}
      `;
      const decisions = yield* Effect.forEach(rows.slice(0, input.limit), toDecision);
      return { decisions: decisions.flat(), hasMore: rows.length > input.limit };
    },
    (effect, input) =>
      effect.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => new ThreadDecisionsError({ threadId: input.threadId, cause })),
      ),
  );

  return ThreadDecisions.of({ list });
});

export const layer = Layer.effect(ThreadDecisions, make);
