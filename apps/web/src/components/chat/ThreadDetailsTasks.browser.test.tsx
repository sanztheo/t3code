import { NodeId, PlanId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import type { TaskListPlan } from "../../session-logic";
import { ThreadDetailsTasks } from "./ThreadDetailsTasks";

const plan: TaskListPlan = {
  id: PlanId.make("plan"),
  threadId: ThreadId.make("thread"),
  runId: RunId.make("run"),
  nodeId: NodeId.make("node"),
  kind: "todo_list",
  status: "active",
  steps: [
    { id: "1", text: "Say hello", status: "completed" },
    { id: "2", text: "Count to three", status: "running" },
    { id: "3", text: "Name a color", status: "pending" },
    { id: "4", text: "Say goodbye", status: "running" },
  ],
};

it("filters the expanded list by status and returns to every step", async () => {
  await using screen = await render(<ThreadDetailsTasks plan={plan} compact={false} />);
  const steps = () =>
    [...document.querySelectorAll("[data-thread-details-task-list] li")].map(
      (item) => item.textContent,
    );
  await screen.getByRole("button", { name: /Expand tasks/ }).click();
  expect(steps()).toHaveLength(4);

  const running = screen.getByRole("button", { name: "Running 2" });
  await running.click();
  await expect.element(running).toHaveAttribute("aria-pressed", "true");
  expect(steps()).toEqual(["Running: Count to three", "Running: Say goodbye"]);

  await running.click();
  const all = screen.getByRole("button", { name: "Tasks 4" });
  await expect.element(all).toHaveAttribute("aria-pressed", "true");
  expect(steps()).toHaveLength(4);
});

it("keeps the chosen filter while the agent rewrites the list", async () => {
  const withStatuses = (...statuses: ReadonlyArray<"pending" | "running" | "completed">) => (
    <ThreadDetailsTasks
      plan={{
        ...plan,
        threadId: ThreadId.make("rewritten"),
        steps: statuses.map((status, index) => ({
          id: String(index),
          text: `Step ${index}`,
          status,
        })),
      }}
      compact={false}
    />
  );
  await using screen = await render(withStatuses("pending", "pending"));
  await screen.getByRole("button", { name: /Expand tasks/ }).click();
  await screen.getByRole("button", { name: "Pending 2" }).click();

  await screen.rerender(withStatuses("running", "running"));
  await expect
    .element(screen.getByRole("button", { name: "Pending 0" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText("Nothing under these filters")).toBeVisible();

  await screen.rerender(null);
  await screen.rerender(withStatuses("running", "pending"));
  await expect
    .element(screen.getByRole("button", { name: "Pending 1" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(document.querySelectorAll("[data-thread-details-task-list] li")).toHaveLength(1);
});
