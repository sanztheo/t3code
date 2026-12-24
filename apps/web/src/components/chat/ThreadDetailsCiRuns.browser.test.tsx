import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CiRunJob, ThreadCiRun } from "@t3tools/contracts/ciRun";
import type { ThreadAction } from "@t3tools/contracts/threadAction";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { ciRunEnvironment } from "~/state/ciRuns";
import { threadActionEnvironment } from "~/state/threadActions";

import { render } from "../../../test/render";
import { ActionsSection } from "./ThreadDetailsActions";
import { CiRunJobs } from "./ThreadDetailsCiRuns";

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

const action: ThreadAction = {
  id: "release",
  parentId: null,
  title: "Release",
  announced: true,
  state: "running",
  announcedEnd: null,
  exitCode: null,
  note: null,
  step: "Merge queue",
  progress: null,
  url: "https://ci.example.com/42",
  startedAt: "2026-01-01T00:02:00.000Z",
  endedAt: null,
  updatedAt: "2026-01-01T00:02:00.000Z",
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
      <ActionsSection
        actions={[]}
        environmentId={environmentId}
        threadId={threadId}
        runs={[finished, running]}
        compact={false}
        onStopWatching={onStopWatching}
      />
    </RegistryContext>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Hide actions" }))
    .toHaveTextContent("1 running");
  const rows = [...document.querySelectorAll("[data-thread-details-action-list] > li")];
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
    <ActionsSection
      actions={[]}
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

it("says how each action ended, and calls none a success that did not announce it", async () => {
  const endedAt = "2026-01-01T00:03:00.000Z";
  const ended = { ...action, endedAt, step: "Checks" };
  const command = { ...ended, announced: false, step: null, url: null };
  const actions: ReadonlyArray<ThreadAction> = [
    { ...command, id: "1", title: null, state: "finished", exitCode: 0 },
    { ...command, id: "2", title: "Backup", state: "failed", exitCode: 3 },
    { ...ended, id: "3", title: "Deploy", state: "failed", announcedEnd: "ok", exitCode: 1 },
    { ...ended, id: "4", title: "Bench", state: "warned", announcedEnd: "warn", note: "2 red" },
    { ...ended, id: "5", title: "Export", state: "stopped" },
    { ...ended, id: "6", title: "Import", state: "interrupted" },
    { ...ended, id: "7", title: "Sync", state: "succeeded", announcedEnd: "ok" },
  ];
  await using screen = await render(
    <ActionsSection
      environmentId={environmentId}
      threadId={ThreadId.make("ended-actions")}
      runs={[]}
      actions={actions}
      compact={false}
      onStopWatching={null}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Hide actions" }))
    .toHaveTextContent("2 failed");
  const rows = [...document.querySelectorAll("[data-thread-details-action-list] > li")];
  expect(rows.map((row) => row.textContent)).toEqual([
    "Succeeded: Sync1m 0s",
    "Tracking interrupted: Import1m 0sTracking interrupted at “Checks”",
    "Stopped: Export1m 0sStopped at “Checks”",
    "Finished with a warning: Bench1m 0s2 red",
    "Failed: Deploy1m 0sAnnounced success, but the command failed",
    "Failed: Backup1m 0sFailed, code 3",
    "Finished: Command1m 0sFinished",
  ]);
  expect(document.querySelectorAll("[data-thread-details-action-list] .text-success")).toHaveLength(
    1,
  );
});

it("names the child that still runs after its parent ended, in the compact card", async () => {
  const ended = { ...action, state: "stopped" as const, endedAt: action.startedAt };
  await using screen = await render(
    <ActionsSection
      environmentId={environmentId}
      threadId={ThreadId.make("compact-actions")}
      runs={[finished]}
      actions={[ended, { ...action, id: "bench", parentId: action.id, title: "Bench" }]}
      compact
      onStopWatching={null}
    />,
  );
  await expect.element(screen.getByText("Bench")).toBeVisible();
  await expect.element(screen.getByText("1 running")).toBeVisible();
});

it("puts an action among the runs by age, its child under it, and opens on its steps", async () => {
  const id = ThreadId.make("nested-actions");
  const steps = [
    { name: "Checks", startedAt: action.startedAt, endedAt: "2026-01-01T00:05:10.000Z" },
    { name: "Merge queue", startedAt: "2026-01-01T00:05:10.000Z", endedAt: null },
  ];
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(
        threadActionEnvironment.liveSteps({
          environmentId,
          input: { threadId: id, actionId: action.id },
        }),
        AsyncResult.success({ steps }),
      ),
    ],
  });
  await using screen = await render(
    <RegistryContext value={registry}>
      <ActionsSection
        environmentId={environmentId}
        threadId={id}
        runs={[finished, { ...running, addedAt: "2026-01-01T00:04:00.000Z" }]}
        actions={[
          action,
          {
            ...action,
            id: "bench",
            parentId: action.id,
            title: "Bench",
            step: "Conversations",
            progress: { done: 12, total: 40, unit: null },
            startedAt: "2026-01-01T00:06:00.000Z",
          },
        ]}
        compact={false}
        onStopWatching={null}
      />
    </RegistryContext>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Hide actions" }))
    .toHaveTextContent("3 running");
  const rows = [...document.querySelectorAll("[data-thread-details-action-list] > li")];
  expect(rows).toHaveLength(3);
  expect(rows[0]?.textContent).toContain("Deploy");
  expect(rows[1]?.textContent).toMatch(/Running: Release.*Last news.*Running: Bench.*12\/40/);
  expect(rows[2]?.textContent).toContain("Lint");

  await screen.getByRole("button", { name: /Running: Release/ }).click();
  await expect.element(screen.getByRole("link", { name: "ci.example.com" })).toBeVisible();
  await expect.element(screen.getByText("Announced by the tool")).toBeVisible();
  expect(rows[1]?.querySelector("ol > li")?.textContent).toBe("Finished: Checks3m 10s");
  expect(rows[1]?.querySelector("ol > li:last-child")?.textContent).toContain(
    "Running: Merge queue",
  );
});

it("narrows the list to one state, and keeps that choice when its last row ends", async () => {
  const id = ThreadId.make("filtered-actions");
  const command = { ...action, announced: false, step: null, url: null };
  const ended = { ...command, endedAt: "2026-01-01T00:03:00.000Z" };
  const parent: ThreadAction = { ...ended, state: "stopped" };
  const child: ThreadAction = { ...command, id: "bench", parentId: parent.id, title: "Bench" };
  const others: ReadonlyArray<ThreadAction> = [
    { ...ended, id: "backup", title: "Backup", state: "failed", exitCode: 3 },
    { ...ended, id: "export", title: "Export", state: "finished", exitCode: 0 },
  ];
  const section = (run: ThreadCiRun, bench: ThreadAction) => (
    <ActionsSection
      environmentId={environmentId}
      threadId={id}
      runs={[run]}
      actions={[parent, bench, ...others]}
      compact={false}
      onStopWatching={null}
    />
  );
  await using screen = await render(section(running, child));
  const chips = () =>
    [...screen.getByRole("group", { name: "Actions" }).element().children].map(
      (chip) => chip.textContent,
    );
  const names = () =>
    [...document.querySelectorAll("[data-thread-details-action-list] > li")].map(
      (row) => /^Running: ([a-z]+)/i.exec(row.textContent)?.[1],
    );
  expect(chips()).toEqual(["Actions 5", "Running 2", "Failed 1", "Finished 2"]);

  const runningChip = screen.getByRole("button", { name: "Running 2" });
  await runningChip.click();
  await expect.element(runningChip).toHaveAttribute("aria-pressed", "true");
  expect(names()).toEqual(["Bench", "Deploy"]);

  await runningChip.click();
  await expect
    .element(screen.getByRole("button", { name: "Actions 5" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(names()).toHaveLength(4);

  await runningChip.click();
  await screen.rerender(
    section(
      { ...running, status: "completed", conclusion: "success" },
      { ...ended, id: child.id, parentId: child.parentId, title: child.title, state: "finished" },
    ),
  );
  await expect
    .element(screen.getByRole("button", { name: "Running 0" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText("Nothing under these filters")).toBeVisible();
  expect(chips()).toEqual(["Actions 5", "Running 0", "Failed 1", "Succeeded 1", "Finished 3"]);
});
