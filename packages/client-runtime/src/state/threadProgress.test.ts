import { describe, expect, it } from "vite-plus/test";

import type { ThreadRuntimeSummary } from "./models.ts";
import { resolveThreadProgress } from "./threadProgress.ts";

const runtime = (status: ThreadRuntimeSummary["status"]) => ({ status }) as ThreadRuntimeSummary;
const idle = {
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingSubagentRequest: null,
  runtime: runtime("completed"),
} as const;
const working = { ...idle, runtime: runtime("running") };
const ciRunStartedAt = "2026-12-21T10:00:00.000Z";
const devServer = [{ taskId: "dev", kind: "command" }] as const;
const awaitedCommand = [{ taskId: "build", kind: "command", awaited: true }] as const;
const list = (completed: number, running: number, total: number) => ({ completed, running, total });

describe("resolveThreadProgress", () => {
  it("names the first thing the thread waits on", () => {
    const agents = { ...working, runningSubagentCount: 3, pendingBackgroundTasks: awaitedCommand };
    const kinds = [
      resolveThreadProgress({ ...agents, hasPendingUserInput: true }, ciRunStartedAt),
      resolveThreadProgress({ ...agents, pendingSubagentRequest: "approval" }, ciRunStartedAt),
      resolveThreadProgress(agents, ciRunStartedAt),
      resolveThreadProgress(agents),
      resolveThreadProgress({ ...working, pendingBackgroundTasks: awaitedCommand }),
      resolveThreadProgress(working),
    ].map((progress) => progress?.waitsOn);
    expect(kinds).toEqual([
      { kind: "user" },
      { kind: "user" },
      { kind: "ci", startedAt: ciRunStartedAt },
      { kind: "agents", count: 3 },
      { kind: "background", work: "command" },
      { kind: "working" },
    ]);
  });

  it.each([
    { name: "everything closed", thread: { taskProgress: list(48, 0, 48) } },
    { name: "a list abandoned mid-step", thread: { taskProgress: list(3, 1, 9) } },
    {
      name: "a dev server left running with no step under way",
      thread: { taskProgress: list(3, 0, 9), pendingBackgroundTasks: devServer },
    },
  ])("disappears on an idle thread with $name", ({ thread }) => {
    expect(resolveThreadProgress({ ...idle, ...thread })).toBeNull();
  });

  it("stays after the turn while something can still move a step", () => {
    const thread = { ...idle, taskProgress: list(3, 1, 9) };
    expect(resolveThreadProgress({ ...thread, pendingBackgroundTasks: devServer })).toEqual({
      tasks: list(3, 1, 9),
      waitsOn: { kind: "background", work: "command" },
    });
    expect(resolveThreadProgress({ ...thread, runningSubagentCount: 1 })?.waitsOn.kind).toBe(
      "agents",
    );
    expect(resolveThreadProgress(thread, ciRunStartedAt)?.waitsOn.kind).toBe("ci");
  });

  it("disappears while the environment is unreachable", () => {
    expect(resolveThreadProgress({ ...working, connectionPhase: "offline" })).toBeNull();
  });
});
