import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CiRunJob, ThreadCiRun } from "@t3tools/contracts/ciRun";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { ciRunEnvironment } from "~/state/ciRuns";

import { render } from "../../../test/render";
import { CiRunJobs, CiRunsSection } from "./ThreadDetailsCiRuns";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("thread");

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

it("lists the newest run first, and a row's own click only opens and closes it", async () => {
  const onStopWatching = vi.fn();
  const target = ({ host, repository, runId }: ThreadCiRun) => ({
    environmentId,
    input: { threadId, host, repository, runId },
  });
  const noJobs = AsyncResult.success({ jobs: [] });
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(ciRunEnvironment.jobs(target(finished)), noJobs),
      Atom.initialValue(ciRunEnvironment.liveJobs(target(running)), noJobs),
    ],
  });
  await using screen = await render(
    <RegistryContext value={registry}>
      <CiRunsSection
        environmentId={environmentId}
        threadId={threadId}
        runs={[finished, running]}
        compact={false}
        onStopWatching={onStopWatching}
      />
    </RegistryContext>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Hide CI runs" }))
    .toHaveTextContent("1 running");
  const rows = [...document.querySelectorAll("[data-thread-details-ci-runs] > li")];
  expect(rows[0]?.textContent).toContain("Running: Deploy · server");
  expect(rows[1]?.textContent).toMatch(/Succeeded: Lint · web.*1m 5s/);

  const stop = screen.getByRole("button", { name: "Stop watching" });
  const lint = screen.getByRole("button", { name: /Lint/ });
  await lint.click();
  await expect.element(screen.getByRole("link", { name: "Open on GitHub" })).toBeVisible();
  expect(stop.query()).toBeNull();
  // The pointer still rests on the row it opened.
  await lint.click();
  await expect.element(lint).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("link", { name: "Open on GitHub" }).query()).toBeNull();
  expect(onStopWatching).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: /Deploy/ }).click();
  await stop.click();
  expect(onStopWatching).toHaveBeenCalledExactlyOnceWith(running);
});

it("shows five runs and scrolls to the others", async () => {
  await using screen = await render(
    <CiRunsSection
      environmentId={environmentId}
      threadId={ThreadId.make("many-runs")}
      runs={Array.from({ length: 10 }, (_, index) => ({ ...finished, runId: index + 1 }))}
      compact={false}
      onStopWatching={null}
    />,
  );
  const list = screen.getByRole("list").element();
  const listBottom = list.getBoundingClientRect().bottom;
  const whole = [...list.children].filter(
    (row) => row.getBoundingClientRect().bottom <= listBottom,
  );
  expect(whole).toHaveLength(5);
  list.scrollTop = list.scrollHeight;
  expect(list.lastElementChild!.getBoundingClientRect().bottom).toBeLessThanOrEqual(listBottom);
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
