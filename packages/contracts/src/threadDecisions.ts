import * as Schema from "effect/Schema";

import { PositiveInt, ThreadId, TurnItemId } from "./baseSchemas.ts";
import { OrchestrationV2UserInputQuestion } from "./orchestrationV2.ts";
import { UserInputAttachmentAnswerPayload } from "./providerPolicy.ts";

export const THREAD_DECISIONS_MAX = 200;

/** One closed request, which can hold several questions; `answer` is absent when it got none. */
export const ThreadDecision = Schema.Struct({
  itemId: TurnItemId,
  closedAt: Schema.String,
  questions: Schema.Array(OrchestrationV2UserInputQuestion),
  answer: Schema.optional(UserInputAttachmentAnswerPayload),
});
export type ThreadDecision = typeof ThreadDecision.Type;

/** `revision` only keys the client cache: a newly closed question asks again. */
export const ThreadDecisionsInput = Schema.Struct({
  threadId: ThreadId,
  limit: PositiveInt.check(Schema.isLessThanOrEqualTo(THREAD_DECISIONS_MAX)),
  revision: Schema.String,
});
export type ThreadDecisionsInput = typeof ThreadDecisionsInput.Type;

/** Newest first. */
export const ThreadDecisions = Schema.Struct({
  decisions: Schema.Array(ThreadDecision),
  hasMore: Schema.Boolean,
});
export type ThreadDecisions = typeof ThreadDecisions.Type;

export class ThreadDecisionsError extends Schema.TaggedError<ThreadDecisionsError>()(
  "ThreadDecisionsError",
  { threadId: ThreadId, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return "Could not read this thread's decisions.";
  }
}
