import { expect, it } from "vite-plus/test";

import { splitQuestionAnswer } from "./questionAnswers.ts";

const question = {
  id: "0",
  options: [
    { label: "Confirm", description: "Ask for a yes" },
    { label: "Ask again", description: "Every time" },
  ],
};
const split = (value: unknown, multiSelect = false) => {
  const { chosen, wrote, answered } = splitQuestionAnswer(
    { ...question, multiSelect },
    value === undefined
      ? undefined
      : ({ answers: { "0": value }, attachmentsByQuestionId: {} } as unknown as Parameters<
          typeof splitQuestionAnswer
        >[1]),
  );
  return { chosen: chosen.map((option) => option.label), wrote, answered };
};

it.each([
  ["a picked option", "Confirm", false, { chosen: ["Confirm"], wrote: null, answered: true }],
  [
    "their own answer, even when it names an option",
    "Confirm, but never the date of birth.\n\nAsk again if two people share the number.",
    false,
    {
      chosen: [],
      wrote: "Confirm, but never the date of birth.\n\nAsk again if two people share the number.",
      answered: true,
    },
  ],
  [
    "options with a note",
    ["Confirm", "Ask again", "Only on weekdays"],
    true,
    { chosen: ["Confirm", "Ask again"], wrote: "Only on weekdays", answered: true },
  ],
  ["no answer", undefined, false, { chosen: [], wrote: null, answered: false }],
])("tells what the user picked from what they wrote: %s", (_name, value, multiSelect, expected) => {
  expect(split(value, multiSelect)).toEqual(expected);
});
