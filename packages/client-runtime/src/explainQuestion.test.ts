import type { ModelCapabilities } from "@t3tools/contracts/model";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import { createModelSelection } from "@t3tools/shared/model";
import { expect, it } from "vite-plus/test";

import { buildExplainQuestionMessage, explainModelSelection } from "./explainQuestion.ts";

const build = (preview: string) =>
  buildExplainQuestionMessage({
    requestId: "request",
    question: {
      id: "0",
      header: "Known caller",
      question: "11% of numbers are shared.\n\n**What should the agent do?**",
      options: [
        { label: "Confirm", description: "Ask for a yes", preview },
        { label: "Ask again", description: "Every time" },
      ],
      multiSelect: true,
    },
    index: 1,
    total: 3,
    text: "Explain this question",
    optionsLabel: "2 options",
  });

it("keeps the visible message short and gives the model the whole question", () => {
  const message = build("Is this Marie?");
  expect(message.text).toMatch(/^Explain this question\n\[Known caller · 2 options\]\(\S+\)$/);

  const sent = projectComposerContextForProvider({
    text: message.text,
    records: message.context.records,
  });
  for (const part of [
    "11% of numbers are shared.",
    "**What should the agent do?**",
    "Ask for a yes",
    "Is this Marie?",
    "Every time",
    '"position":"2 of 3"',
    '"severalOptionsCanBePicked":true',
    "Do not answer the pending question yourself",
  ]) {
    expect(sent).toContain(part);
  }
});

it("asks the same model at medium effort without fast mode", () => {
  const instanceId = ProviderInstanceId.make("claude");
  const capabilities: ModelCapabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Effort",
        type: "select",
        options: ["medium", "max"].map((id) => ({ id, label: id })),
      },
      { id: "fastMode", label: "Fast mode", type: "boolean" },
      { id: "thinking", label: "Thinking", type: "boolean" },
    ],
  };
  const options = (effort: string, fastMode: boolean) => [
    { id: "effort", value: effort },
    { id: "fastMode", value: fastMode },
    { id: "thinking", value: true },
  ];
  const explained = explainModelSelection(
    createModelSelection(instanceId, "opus", options("max", true)),
    capabilities,
  );
  expect({ ...explained, options: undefined }).toEqual({
    ...createModelSelection(instanceId, "opus"),
    options: undefined,
  });
  expect(new Map(explained.options?.map(({ id, value }) => [id, value]))).toEqual(
    new Map(options("medium", false).map(({ id, value }) => [id, value])),
  );
});
