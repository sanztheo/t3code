import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ThreadDecision } from "@t3tools/contracts/threadDecisions";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { threadDecisionRows } from "./ThreadDecisionSummary";
import { ThreadDecisionsDialog } from "./ThreadDecisionsDialog";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const written = `Confirm the first name.\n\n${"Never read the date of birth. ".repeat(20)}End.`;
const decision = (id: string, header: string, answer?: string): ThreadDecision => ({
  itemId: TurnItemId.make(id),
  closedAt: "2026-12-01T10:00:00.000Z",
  questions: [
    {
      id: "0",
      header,
      question: `11% of numbers are shared.\n\n**${header}?**`,
      options: [
        { label: "Confirm", description: "Ask for a yes" },
        { label: "Ask again", description: "Every time" },
      ],
    },
  ],
  ...(answer === undefined
    ? {}
    : { answer: { answers: { "0": answer }, attachmentsByQuestionId: {} } as never }),
});
const rows = threadDecisionRows([
  decision("written", "Known caller", written),
  decision("picked", "Shared number", "Ask again"),
  decision("cancelled", "Opening hours"),
]);

function Decisions() {
  const [selected, setSelected] = useState<string | null>(rows[0]!.key);
  return (
    <ThreadDecisionsDialog
      rows={rows}
      selectedKey={selected}
      onSelect={setSelected}
      threadRef={threadRef}
      cwd={undefined}
    />
  );
}

it("shows what the user wrote in full above the options, and marks a picked one", async () => {
  await using _screen = await render(<Decisions />);
  const detail = page.getByRole("article");
  await expect.element(detail.getByRole("heading", { name: "You wrote" })).toBeVisible();
  const text = detail.element().textContent ?? "";
  expect(text).toContain(written);
  expect(text.indexOf(written)).toBeLessThan(text.indexOf("Ask for a yes"));
  expect(detail.element().querySelector("[data-chosen]")).toBeNull();

  await page.getByRole("button", { name: /Shared number/ }).click();
  await expect.element(detail.getByRole("heading", { name: "Shared number" })).toBeVisible();
  expect(detail.element().querySelector("[data-chosen]")?.textContent).toContain("Ask again");
  await expect.element(detail.getByRole("heading", { name: "You wrote" })).not.toBeInTheDocument();

  await page.getByRole("button", { name: /Opening hours/ }).click();
  await expect.element(detail.getByText("Not answered")).toBeVisible();
});
