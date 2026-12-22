import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CiRunJob, ThreadCiRun } from "@t3tools/contracts/ciRun";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { CiRunJobs, CiRunsSection } from "./ThreadDetailsCiRuns";

const environmentId = EnvironmentId.make("environment");

const finished: ThreadCiRun = {
  host: "github.com",
  repository: "acme/web",
  runId: 1,
  name: "Lint",
  status: "completed",
  conclusion: "success",
  attempt: 1,
  startedAt: "2026-01-01T00:00:00.000Z",
  completedAt: "2026-01-01T00:01:05.000Z",
  addedAt: "2026-01-01T00:00:00.000Z",
  watching: false,
};
const running: ThreadCiRun = {
  ...finished,
  repository: "acme/server",
  runId: 2,
  name: "Deploy",
  status: "running",
  conclusion: null,
  completedAt: null,
  watching: true,
};

it("lists the newest run first and ends only the watch whose cross is clicked", async () => {
  const onRemove = vi.fn();
  await using screen = await render(
    <CiRunsSection
      environmentId={environmentId}
      threadId={ThreadId.make("thread")}
      runs={[finished, running]}
      compact={false}
      onRemove={onRemove}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Hide CI runs" }))
    .toHaveTextContent("1 running");
  const rows = [...document.querySelectorAll("[data-thread-details-ci-runs] > li")];
  expect(rows[0]?.textContent).toContain("Running: Deploy · server");
  expect(rows[1]?.textContent).toMatch(/Succeeded: Lint · web.*1m 5s/);

  await screen.getByRole("button", { name: "Stop watching Deploy" }).click();
  expect(onRemove).toHaveBeenCalledExactlyOnceWith(running);
});

it("opens the failed job on its steps", async () => {
  const job: CiRunJob = {
    id: 1,
    name: "build",
    status: "completed",
    conclusion: "success",
    startedAt: finished.startedAt,
    completedAt: finished.completedAt,
    url: null,
    steps: [],
  };
  const step = { ...job, steps: undefined };
  await using screen = await render(
    <CiRunJobs
      environmentId={environmentId}
      jobs={[
        { ...job, steps: [{ ...step, number: 1, name: "Compile" }] },
        {
          ...job,
          id: 2,
          name: "test",
          conclusion: "failed",
          steps: [{ ...step, number: 1, name: "Unit tests", conclusion: "failed" }],
        },
      ]}
    />,
  );
  await expect.element(screen.getByText(/Unit tests/)).toBeVisible();
  await expect.element(screen.getByText(/Compile/)).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /build/ }).click();
  await expect.element(screen.getByText(/Compile/)).toBeVisible();
});
