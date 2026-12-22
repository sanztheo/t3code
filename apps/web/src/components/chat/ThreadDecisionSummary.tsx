import type { ThreadDecision } from "@t3tools/contracts/threadDecisions";
import { splitQuestionAnswer } from "@t3tools/shared/questionAnswers";
import { T } from "gt-react";
import { CheckIcon, CircleSlashIcon, PencilIcon } from "lucide-react";

import { textDirection } from "~/textDirection";
import { RelativeTime } from "../RelativeTime";

/** One row per question: a request can ask several at once. */
export function threadDecisionRows(decisions: ReadonlyArray<ThreadDecision>) {
  return decisions.flatMap((decision) =>
    decision.questions.map((question) => ({
      key: `${decision.itemId}:${question.id}`,
      closedAt: decision.closedAt,
      question,
      ...splitQuestionAnswer(question, decision.answer),
    })),
  );
}
export type ThreadDecisionRow = ReturnType<typeof threadDecisionRows>[number];

/** The question's topic over the answer it got, on one line each. */
export function ThreadDecisionSummary({ row }: { readonly row: ThreadDecisionRow }) {
  const answer =
    row.wrote ??
    [...row.chosen.map((option) => option.label), ...row.attachments.map(({ name }) => name)].join(
      ", ",
    );
  return (
    <span className="flex min-w-0 flex-1 items-start gap-2.5 text-left">
      <span aria-hidden className="flex h-4.5 shrink-0 items-center [&>svg]:size-4">
        {row.answered ? (
          <CheckIcon className="text-success" />
        ) : (
          <CircleSlashIcon className="text-muted-foreground/60" />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate" dir={textDirection(row.question.header)}>
            {row.question.header}
          </span>
          <span className="shrink-0 text-2xs font-normal text-muted-foreground">
            <RelativeTime timestamp={row.closedAt} />
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1 text-xs font-normal text-muted-foreground">
          {row.wrote !== null ? <PencilIcon aria-hidden className="size-3 shrink-0" /> : null}
          <span className="min-w-0 truncate" dir={textDirection(answer)}>
            {answer ? (
              answer
            ) : row.noneSelected ? (
              <T context="answer to a multiple choice question">None selected</T>
            ) : (
              <T context="a question the user left without an answer">Not answered</T>
            )}
          </span>
        </span>
      </span>
    </span>
  );
}
