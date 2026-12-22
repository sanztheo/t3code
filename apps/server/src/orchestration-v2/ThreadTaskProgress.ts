import type { RunId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2ThreadTaskProgress,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

export const decodeTaskProgress = Schema.decodeEffect(
  Schema.fromJsonString(OrchestrationV2ThreadTaskProgress),
);

/**
 * Counts the steps of a thread's newest task list, over a thread row aliased `t`. The list is
 * chosen from the plan's columns, so a thread with many old lists parses only the one it shows.
 */
export const taskProgressSql = (sql: SqlClient.SqlClient) => sql`(
  SELECT CASE WHEN COUNT(*) > 0 THEN json_object(
    'completed', COUNT(*) FILTER (WHERE step.value ->> '$.status' = 'completed'),
    'running', COUNT(*) FILTER (WHERE step.value ->> '$.status' = 'running'),
    'total', COUNT(*)
  ) END
  FROM orchestration_v2_projection_plans AS list
  CROSS JOIN json_each(list.payload_json, '$.steps') AS step
  WHERE list.rowid = (
    SELECT candidate.rowid
    FROM orchestration_v2_projection_plans AS candidate
    LEFT JOIN orchestration_v2_projection_runs AS owner ON owner.run_id = candidate.run_id
    WHERE candidate.thread_id = t.thread_id
      AND candidate.kind = 'todo_list' AND candidate.status <> 'superseded'
    ORDER BY COALESCE(owner.ordinal, -1) DESC, candidate.rowid DESC
    LIMIT 1
  )
)`;

/** `taskProgressSql` over a loaded projection; both choose the list the web Tasks card shows. */
export function taskProgressOf(
  projection: Pick<OrchestrationV2ThreadProjection, "plans" | "runs">,
): OrchestrationV2ThreadTaskProgress | null {
  const ordinals = new Map<RunId | null, number>(
    projection.runs.map((run) => [run.id, run.ordinal]),
  );
  const list = projection.plans
    .filter((plan) => plan.kind === "todo_list")
    .filter((plan) => plan.status !== "superseded")
    .toSorted((left, right) => (ordinals.get(left.runId) ?? -1) - (ordinals.get(right.runId) ?? -1))
    .at(-1);
  if (list === undefined || list.steps.length === 0) return null;
  return {
    completed: list.steps.filter((step) => step.status === "completed").length,
    running: list.steps.filter((step) => step.status === "running").length,
    total: list.steps.length,
  };
}
