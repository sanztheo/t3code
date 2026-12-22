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
const ciRun = {
  host: "github.com",
  repository: "acme/app",
  runId: 2,
  name: "CI",
  status: "running",
  conclusion: null,
  attempt: 1,
  startedAt: ciRunStartedAt,
  completedAt: null,
  addedAt: ciRunStartedAt,
  watching: true,
} as const;
const earlier = { ...ciRun, runId: 1, startedAt: "2026-12-21T09:00:00.000Z" };
const ciRuns = [
  { ...ciRun, runId: 3, startedAt: "2026-12-21T10:05:00.000Z" },
  { ...earlier, watching: false },
  ciRun,
];
const devServer = [{ taskId: "dev", kind: "command" }] as const;
const awaitedCommand = [{ taskId: "build", kind: "command", awaited: true }] as const;
const list = (completed: number, running: number, total: number) => ({ completed, running, total });

describe("resolveThreadProgress", () => {
  it("names the first thing the thread waits on", () => {
    const agents = { ...working, runningSubagentCount: 3, pendingBackgroundTasks: awaitedCommand };
    const kinds = [
      resolveThreadProgress({ ...agents, ciRuns, hasPendingUserInput: true }),
      resolveThreadProgress({ ...agents, ciRuns, pendingSubagentRequest: "approval" }),
      resolveThreadProgress({ ...agents, ciRuns }),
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

  it("keeps open tasks on an idle thread until it is settled", () => {
    const thread = { ...idle, taskProgress: list(3, 0, 9) };
    const open = { tasks: list(3, 0, 9), waitsOn: null };
    expect(resolveThreadProgress(thread)).toEqual(open);
    expect(resolveThreadProgress({ ...thread, pendingBackgroundTasks: devServer })).toEqual(open);
    expect(resolveThreadProgress({ ...thread, settledOverride: "settled" })).toBeNull();
  });

  it("drops a finished list, even while the thread still waits on something", () => {
    const thread = { ...idle, taskProgress: list(9, 0, 9) };
    expect(resolveThreadProgress(thread)).toBeNull();
    expect(resolveThreadProgress({ ...thread, ciRuns })).toEqual({
      tasks: null,
      waitsOn: { kind: "ci", startedAt: ciRunStartedAt },
    });
  });

  it("names what can still move a step after the turn", () => {
    const thread = { ...idle, taskProgress: list(3, 1, 9) };
    expect(resolveThreadProgress({ ...thread, pendingBackgroundTasks: devServer })).toEqual({
      tasks: list(3, 1, 9),
      waitsOn: { kind: "background", work: "command" },
    });
    expect(resolveThreadProgress({ ...thread, runningSubagentCount: 1 })?.waitsOn?.kind).toBe(
      "agents",
    );
    expect(resolveThreadProgress({ ...thread, ciRuns })?.waitsOn?.kind).toBe("ci");
    const quiet = ciRuns.map((run) => ({ ...run, quiet: true as const }));
    expect(resolveThreadProgress({ ...thread, ciRuns: quiet })?.waitsOn).toBeNull();
  });

  it("disappears while the environment is unreachable", () => {
    expect(resolveThreadProgress({ ...working, connectionPhase: "offline" })).toBeNull();
  });
});
