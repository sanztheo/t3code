import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { ModelCapabilities, ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import {
  formatComposerContextReference,
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { createModelSelection } from "@t3tools/shared/model";

import { isReasoningSelect, serviceTierSpeed } from "./modelTraits.ts";

/** Sent as an unknown context kind, which every client and server already carries. */
export const EXPLAIN_QUESTION_CONTEXT_KIND = "question";

export type ExplainedQuestion = Pick<
  OrchestrationV2UserInputQuestion,
  "id" | "header" | "question" | "options" | "multiSelect"
>;

const EXPLAIN_INSTRUCTIONS = [
  "The user has to answer the question in this record in another conversation and wants to understand it first. Explain it to them.",
  "Write in the language of the question, headings included. Be short and use plain words: no jargon, no table, no preamble, no restating of the question.",
  'Reply with exactly these parts, in this order: 1. a "### Concrete example" heading ("### Exemple concret" in French) followed by one short, concrete story, with names and numbers taken from this work, that shows the problem and what each choice would change for the user; 2. a "### My opinion" heading ("### Mon avis" in French) followed by two or three sentences that take a side and say why; 3. the answer to send.',
  "For the answer to send: when one option says it all, name that option in bold and nothing more. When a condition or a nuance matters, write the exact message to paste instead, in the user's voice, as a Markdown blockquote.",
  "Read the code or the documents first when the answer depends on how things work today, and say what you could not check.",
  "Only explain. Do not answer the pending question yourself, do not call a tool that asks the user something, do not edit files, and do not continue the work of the parent conversation.",
  "The user may then ask for details, disagree, or dictate a rule of their own. Stay as short, and when they settle on something, rewrite it as a message to paste, in a blockquote.",
].join("\n");

const QUESTION_MAX_CHARS = 20_000;
const DESCRIPTION_MAX_CHARS = 2_000;
const PREVIEW_MAX_CHARS = 4_000;
/** Context payloads are capped at 64,000 characters once encoded. */
const PAYLOAD_MAX_CHARS = 60_000;

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

function questionPayload(
  input: {
    readonly question: ExplainedQuestion;
    readonly index: number;
    readonly total: number;
  },
  detail: "full" | "without-previews" | "labels",
) {
  const { question } = input;
  return {
    instructions: EXPLAIN_INSTRUCTIONS,
    question: {
      ...(input.total > 1 ? { position: `${input.index + 1} of ${input.total}` } : {}),
      header: cut(question.header, DESCRIPTION_MAX_CHARS),
      text: cut(question.question, QUESTION_MAX_CHARS),
      severalOptionsCanBePicked: question.multiSelect === true,
      options: question.options.map((option, index) => ({
        number: index + 1,
        label: cut(option.label, DESCRIPTION_MAX_CHARS),
        ...(detail !== "labels" && option.description !== option.label
          ? { description: cut(option.description, DESCRIPTION_MAX_CHARS) }
          : {}),
        ...(detail === "full" && option.preview
          ? { preview: cut(option.preview, PREVIEW_MAX_CHARS) }
          : {}),
      })),
    },
  };
}

/** The message that asks a side chat about a question; the question itself travels as context. */
export function buildExplainQuestionMessage(input: {
  readonly requestId: string;
  readonly question: ExplainedQuestion;
  readonly index: number;
  readonly total: number;
  /** Visible copy, resolved by the client. */
  readonly text: string;
  readonly optionsLabel: string | null;
}): { readonly text: string; readonly context: OrchestrationMessageContext } {
  const kind = EXPLAIN_QUESTION_CONTEXT_KIND;
  const contextId = toKindScopedComposerContextId(kind, `${input.requestId}_${input.question.id}`);
  const label = sanitizeComposerContextLabel(
    [input.question.header, input.optionsLabel].filter(Boolean).join(" · "),
    kind,
  );
  const payload =
    (["full", "without-previews"] as const)
      .map((detail) => questionPayload(input, detail))
      .find((candidate) => JSON.stringify(candidate).length <= PAYLOAD_MAX_CHARS) ??
    questionPayload(input, "labels");
  return {
    text: `${input.text}\n${formatComposerContextReference({ kind, contextId, label })}`,
    context: { version: 1, records: [{ version: 1, kind, contextId, label, payload }] },
  };
}

/** The same model, at medium effort where it has one, without a paid speed tier. */
export function explainModelSelection(
  selection: ModelSelection,
  capabilities: ModelCapabilities | null | undefined,
): ModelSelection {
  const changes = (capabilities?.optionDescriptors ?? []).flatMap(
    (descriptor): ProviderOptionSelection[] => {
      if (descriptor.type === "boolean") {
        return descriptor.id === "fastMode" || descriptor.id === "ultracode"
          ? [{ id: descriptor.id, value: false }]
          : [];
      }
      if (descriptor.id === "serviceTier") {
        const normal =
          descriptor.options.find((option) => option.id === "default") ??
          descriptor.options.find((option) => serviceTierSpeed(option) === null);
        return normal ? [{ id: descriptor.id, value: normal.id }] : [];
      }
      return isReasoningSelect(descriptor) &&
        descriptor.options.some((option) => option.id === "medium")
        ? [{ id: descriptor.id, value: "medium" }]
        : [];
    },
  );
  const changed = new Set(changes.map((option) => option.id));
  return createModelSelection(selection.instanceId, selection.model, [
    ...(selection.options ?? []).filter((option) => !changed.has(option.id)),
    ...changes,
  ]);
}
