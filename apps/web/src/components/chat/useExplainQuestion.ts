import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import {
  buildExplainQuestionMessage,
  explainModelSelection,
} from "@t3tools/client-runtime/explain-question";
import { part, plural, useGT } from "gt-react";

import { useStableCallback } from "../../hooks/useStableCallback";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { getProviderModelCapabilities } from "../../providerModels";
import type { ExplainQuestionRequest } from "./ComposerPendingUserInputPanel";
import type { useSideChat } from "./useSideChat";

/** Asks the thread's side chat about a pending question; undefined where it cannot be asked. */
export function useExplainQuestion(input: {
  readonly sideChat: Pick<ReturnType<typeof useSideChat>, "available" | "ask">;
  readonly sideChatDisabledReason: string | null;
  readonly settings: Pick<
    UnifiedSettings,
    "questionExplainEnabled" | "questionExplainModelSelection"
  >;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly readModelSelection: () => ModelSelection | undefined;
}) {
  const gt = useGT();
  const explain = useStableCallback((request: ExplainQuestionRequest) => {
    const { question } = request;
    const count = question.options.length;
    const current = input.readModelSelection();
    const entry = input.entries.find((candidate) => candidate.instanceId === current?.instanceId);
    const modelSelection =
      input.settings.questionExplainModelSelection ??
      (current &&
        explainModelSelection(
          current,
          entry && getProviderModelCapabilities(entry.models, current.model, entry.driverKind),
        ));
    void input.sideChat.ask(
      {
        ...buildExplainQuestionMessage({
          ...request,
          text: gt`Explain this question`,
          optionsLabel:
            count === 0
              ? null
              : gt`${plural(
                  { count },
                  { one: part`${{ count }} option`, other: part`${{ count }} options` },
                )}`,
        }),
        attachments: [],
        draftAttachments: [],
        titleSeed: question.header,
      },
      modelSelection,
    );
  });
  return input.sideChat.available &&
    input.sideChatDisabledReason === null &&
    input.settings.questionExplainEnabled
    ? explain
    : undefined;
}
