// oxlint-disable t3code/no-mock-soup-in-tests -- Fork test written before upstream adopted this rule; it isolates one component from app state.
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import appCss from "../../index.css?inline";
import { fakeTimers, render } from "../../../test/render";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { makeThreadFixture } from "../../test-fixtures";
import { SidebarChildToggle } from "./SidebarChildToggle";
import { SortableThreadRow, type SidebarProviderEntry } from "./SidebarThreadRow";
import { resolveSidebarRowLayout } from "./sidebarRowLayout";

vi.mock("../../state/session", { spy: true });

const environmentId = EnvironmentId.make("local");
const instanceId = ProviderInstanceId.make("claudeAgent");
const projectDisplayName = "GetSolva";
const parentId = ThreadId.make("parent");
const childStartedAt = "2026-01-01T00:00:00.000Z";

const claudeEntry: SidebarProviderEntry = {
  instanceId,
  driverKind: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  displayName: "Claude",
  models: [
    { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, capabilities: null },
  ],
};

// A running subagent, like the ones nested under a parent.
function runningSubagent(title: string) {
  const runId = RunId.make("run-child");
  const startedAt = childStartedAt;
  return makeThreadFixture({
    environmentId,
    id: ThreadId.make("child"),
    projectId: ProjectId.make("getsolva"),
    title,
    branch: "voice-urgence",
    modelSelection: { instanceId, model: "claude-opus-5-5" },
    lineage: { rootThreadId: parentId, parentThreadId: parentId, relationshipToParent: "subagent" },
    latestRun: {
      runId,
      status: "running",
      requestedAt: startedAt,
      startedAt,
      completedAt: null,
      assistantMessageId: null,
    },
    runtime: {
      status: "running",
      activeRunId: runId,
      activityStartedAt: startedAt,
      providerInstanceId: instanceId,
      providerName: null,
      lastError: null,
      updatedAt: startedAt,
    },
  });
}

type RowProps = ComponentProps<typeof SortableThreadRow>;

function rowProps(overrides: Partial<RowProps>): RowProps {
  const thread = overrides.thread ?? runningSubagent("Agent voix : urgence transmise");
  return {
    sortableId: `${thread.environmentId}:${thread.id}`,
    sortableDisabled: true,
    contextDrag: false,
    thread,
    variant: "child",
    layout: resolveSidebarRowLayout({}),
    variantAction: "settle",
    settlementSupported: false,
    snoozeSupported: false,
    pinningSupported: false,
    multiplePullRequestsSupported: false,
    isPinned: false,
    dropVerb: null,
    dragOverPinned: false,
    sweepAction: null,
    snoozedUntil: null,
    wokeAt: null,
    isActive: false,
    isRouteThread: false,
    readOpensPullRequestsInRightPanel: () => false,
    jumpLabel: null,
    environmentLabel: null,
    environmentMachine: "server",
    project: null,
    projectDisplayName,
    providerEntryByInstanceId: new Map([[instanceId, claudeEntry]]),
    timestampFormat: "locale",
    onThreadClick: vi.fn(),
    onThreadActivate: vi.fn(),
    onStartRename: vi.fn(),
    onRenameTitleChange: vi.fn(),
    onCommitRename: vi.fn(),
    onCancelRename: vi.fn(),
    isRenaming: false,
    renamingTitle: "",
    onContextMenu: vi.fn(),
    onSettle: vi.fn(),
    onActionSweepStart: vi.fn(),
    onUnsettle: vi.fn(),
    onSnooze: vi.fn(),
    onUnsnooze: vi.fn(),
    onUnpin: vi.fn(),
    onAcknowledgeWoke: vi.fn(),
    ...overrides,
  };
}

function renderRow(overrides: Partial<RowProps> = {}, options?: Parameters<typeof render>[1]) {
  // The user may operate every thread, so a missing action is the row's choice, not a missing permission.
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  vi.mocked(readEnvironmentScope).mockReturnValue(true);
  return render(
    <ul>
      <SortableThreadRow {...rowProps(overrides)} />
    </ul>,
    options,
  );
}

describe("sidebar thread group", () => {
  it.each([
    { provider: "codex", model: "gpt-6.2-astra" },
    { provider: "claudeAgent", model: "claude-opus-5-5" },
  ])("keeps the $provider total beside a long title after hover", async (entry) => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const container = document.createElement("div");
    container.style.width = "256px";
    const modelSelection = {
      instanceId: ProviderInstanceId.make(entry.provider),
      model: entry.model,
    };
    const thread = {
      ...makeThreadFixture({ title: "A long thread title ".repeat(8).trim(), modelSelection }),
      tokenTotals: {
        selfTokens: 89_500_000,
        delegatedTokens: 5_040_000,
        delegatedThreads: 1,
        cachedTokens: 0,
        byModel: { unknown: 89_500_000, [entry.model]: 5_040_000 },
      },
    };
    const onSettle = vi.fn();
    await using screen = await renderRow(
      {
        thread,
        variant: "outline",
        settlementSupported: true,
        onSettle,
      },
      { container },
    );

    const title = screen.getByText(thread.title, { exact: true });
    await userEvent.hover(title);
    await userEvent.click(screen.getByRole("button", { name: "Settle thread", exact: true }));
    expect(onSettle).toHaveBeenCalledOnce();
    await userEvent.unhover(screen.getByRole("button", { name: "Settle thread", exact: true }));

    const total = screen.getByText("94.5M", { exact: true }).element();
    expect(total).toBeVisible();
    const titleBox = title.element().getBoundingClientRect();
    const totalBox = total.getBoundingClientRect();
    expect(title.element().scrollWidth).toBeGreaterThan(title.element().clientWidth);
    expect(totalBox.left).toBeGreaterThanOrEqual(titleBox.right);
    expect(totalBox.right).toBeLessThanOrEqual(container.getBoundingClientRect().right);
  });

  it("shows the hover controls of a parent row beside its total, in the default sidebar", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const container = document.createElement("div");
    container.style.width = "256px";
    const thread = {
      ...runningSubagent("Solva 2027 · Chapitre 4 bis · Unifier par famille"),
      tokenTotals: {
        selfTokens: 1_000_000_000,
        delegatedTokens: 540_000_000,
        delegatedThreads: 12,
        cachedTokens: 0,
        byModel: {},
      },
    };
    await using screen = await renderRow(
      {
        thread,
        variant: "outline",
        settlementSupported: true,
        snoozeSupported: true,
        childToggle: <SidebarChildToggle expanded={false} onToggle={vi.fn()} />,
      },
      { container },
    );

    const total = screen.getByText("1.54B", { exact: true });
    const snooze = screen.getByRole("button", { name: "Snooze thread" });
    const settle = screen.getByRole("button", { name: "Settle thread", exact: true });
    await userEvent.hover(screen.getByTestId("sidebar-row-outline"));
    const box = (locator: typeof total) => locator.element().getBoundingClientRect();
    expect(box(snooze).left).toBeGreaterThanOrEqual(box(total).right);
    expect(box(settle).right).toBeLessThanOrEqual(container.getBoundingClientRect().right);

    // Leaving gives the room back at once, so a fading control would cover the total.
    await userEvent.unhover(screen.getByTestId("sidebar-row-outline"));
    expect(getComputedStyle(settle.element().parentElement!).opacity).toBe("0");
  });
});

describe("sidebar thread progress", () => {
  const machine = "MacBook Air de Sanz";
  const taskProgress = { completed: 31, running: 2, total: 48 };
  const tokenTotals = {
    selfTokens: 553_000_000,
    delegatedTokens: 0,
    delegatedThreads: 0,
    cachedTokens: 0,
    byModel: {},
  };

  // The outline row nests under a thread group; the card also has a project line.
  it.each(["outline", "card"] as const)(
    "%s row shows progress in the machine name's place until everything closes",
    async (variant) => {
      using stack = new DisposableStack();
      const style = document.createElement("style");
      style.textContent = appCss;
      document.head.append(style);
      stack.defer(() => style.remove());
      const container = document.createElement("div");
      container.style.width = "360px";
      const open = {
        ...runningSubagent("orcha"),
        tokenTotals,
        taskProgress,
        runningSubagentCount: 3,
      };
      const idle = { ...open, latestRun: null, runtime: null, runningSubagentCount: 0 };
      const closed = { ...idle, taskProgress: { completed: 48, running: 0, total: 48 } };
      const row = (thread: typeof open | typeof idle) => (
        <ul>
          <SortableThreadRow {...rowProps({ variant, thread, environmentLabel: machine })} />
        </ul>
      );
      vi.mocked(useEnvironmentScope).mockReturnValue(true);
      vi.mocked(readEnvironmentScope).mockReturnValue(true);
      await using screen = await render(row(closed), { container });
      const rowBox = () =>
        screen.container.querySelector("[data-sidebar-row]")!.getBoundingClientRect();
      const nameBox = screen.getByText(machine).element().getBoundingClientRect();
      const closedHeight = rowBox().height;
      expect(screen.container.querySelector("[data-sidebar-progress]")).toBeNull();

      await screen.rerender(row(open));
      const progress = screen.container.querySelector("[data-sidebar-progress]")!;
      const bar = screen.container.querySelector("[data-sidebar-progress-bar]")!;
      expect(screen.getByText(machine).query()).toBeNull();
      expect(screen.getByRole("img", { name: machine }).element()).toBeVisible();
      expect(screen.getByText("31/48").element()).toBeVisible();
      expect(screen.getByText("3 agents", { exact: true }).element()).toBeVisible();
      const progressBox = progress.getBoundingClientRect();
      expect(progressBox.left).toBeCloseTo(nameBox.left, 0);
      expect(progressBox.top).toBeCloseTo(nameBox.top, 0);
      expect(bar.getBoundingClientRect().top).toBeCloseTo(progressBox.top, 0);
      expect(rowBox().height).toBe(closedHeight);

      // The narrowest sidebar: the bar goes first, then the word truncates, and the items on the
      // right keep their place.
      container.style.width = "192px";
      const metaLine = progress.parentElement!.parentElement!;
      const lineEnd = () =>
        metaLine.lastElementChild!.lastElementChild ?? metaLine.lastElementChild!;
      const expectRoomForLineEnd = () => {
        const end = lineEnd().getBoundingClientRect();
        expect(end.width).toBeGreaterThan(0);
        expect(end.left).toBeGreaterThanOrEqual(progress.getBoundingClientRect().right);
        expect(end.right).toBeLessThanOrEqual(rowBox().right);
        expect(rowBox().height).toBe(closedHeight);
      };
      expect(bar.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        progress.getBoundingClientRect().bottom,
      );
      expectRoomForLineEnd();
      await screen.rerender(row({ ...open, hasPendingUserInput: true }));
      const word = screen.getByText("waiting for you").element();
      expect(word.scrollWidth).toBeGreaterThan(word.clientWidth);
      expect(screen.getByText("31/48").element()).toBeVisible();
      expectRoomForLineEnd();

      // Open tasks outlast the turn, with nothing to wait for.
      await screen.rerender(row(idle));
      expect(screen.container.querySelector("[data-sidebar-progress]")!.textContent).toBe("31/48");

      await screen.rerender(row(closed));
      expect(screen.getByText(machine).element()).toBeVisible();
      expect(screen.container.querySelector("[data-sidebar-progress]")).toBeNull();
    },
  );

  it("leads the line under the title when the layout hides the machine", async () => {
    await using screen = await renderRow({
      thread: { ...runningSubagent("orcha"), taskProgress },
      environmentLabel: machine,
      layout: resolveSidebarRowLayout({
        top: ["projectIcon", "projectName", "spacer", "time"],
        middle: ["title"],
        bottom: ["spacer", "agents"],
        hidden: ["environment:wide"],
      }),
    });
    expect(screen.getByText("31/48").element()).toBeInTheDocument();
    expect(screen.getByRole("img", { name: machine }).query()).toBeNull();
  });
});

describe("sidebar child row", () => {
  it("child row shows title, status, model and provider but no project", async () => {
    using _timers = fakeTimers();
    vi.setSystemTime(Date.parse(childStartedAt) + 125_000);
    await using screen = await renderRow();

    // Assert synchronously: expect.element polls on the timers this test fakes.
    expect(screen.getByText("Agent voix : urgence transmise").element()).toBeVisible();
    expect(screen.getByText("Opus 5.5").element()).toBeVisible();
    // The status slot keeps the card's elapsed time.
    expect(screen.getByText("Working", { exact: false }).element().textContent).toBe("Working2m");
    expect(screen.getByText(projectDisplayName).query()).toBeNull();
  });

  it.each([
    { variant: "child", variantAction: "settle", offered: [] },
    { variant: "child", variantAction: "unsettle", offered: [] },
    // Control: the same setup on a folder row offers them, so the child's absences can fail.
    {
      variant: "folder-multiline",
      variantAction: "settle",
      offered: ["Settle thread", "Snooze thread", "Unpin thread"],
    },
  ] as const)(
    "$variant row in the $variantAction section offers lifecycle actions: $offered",
    async ({ variant, variantAction, offered }) => {
      const onStartRename = vi.fn();
      // An environment that supports every lifecycle still gives a child none.
      await using screen = await renderRow({
        variant,
        variantAction,
        settlementSupported: true,
        snoozeSupported: true,
        pinningSupported: true,
        isPinned: true,
        onStartRename,
      });
      const row = screen.getByTestId(
        variant === "child" ? "sidebar-row-child" : "sidebar-row-folder",
      );
      const title = row.getByText("Agent voix : urgence transmise", { exact: true });
      await userEvent.hover(title);

      for (const name of ["Settle thread", "Snooze thread", "Un-settle thread", "Unpin thread"]) {
        const button = screen.getByRole("button", { name }).query();
        if ((offered as readonly string[]).includes(name)) expect(button, name).not.toBeNull();
        else expect(button, name).toBeNull();
      }
      if (variant === "child") {
        await expect.element(screen.getByText("Working", { exact: false })).toBeVisible();
      }
      await userEvent.dblClick(title);
      screen.container.querySelector<HTMLElement>("[data-sidebar-row]")!.focus();
      await userEvent.keyboard("{F2}");
      expect(onStartRename).toHaveBeenCalledTimes(variant === "child" ? 0 : 2);
    },
  );

  it.each(["card", "child"] as const)(
    "%s row truncates a long model name and keeps the environment visible",
    async (variant) => {
      using stack = new DisposableStack();
      const style = document.createElement("style");
      style.textContent = appCss;
      document.head.append(style);
      stack.defer(() => style.remove());
      // The default sidebar width (16rem); an unlisted model shows its raw id.
      const container = document.createElement("div");
      container.style.width = "256px";
      const thread = {
        ...runningSubagent("Agent voix : urgence transmise"),
        // A finished thread: one at work shows its progress in place of the environment.
        latestRun: null,
        runtime: null,
        modelSelection: { instanceId, model: "accounts/fireworks/models/qwen3-coder-480b-a35b" },
      };
      await using screen = await renderRow(
        { variant, thread, environmentLabel: "Codespace voix" },
        { container },
      );

      const label = screen.getByText("accounts/fireworks", { exact: false });
      await expect.element(label).toBeInTheDocument();
      const row = screen.container.querySelector<HTMLElement>("[data-sidebar-row]")!;
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
      expect(label.element().scrollWidth).toBeGreaterThan(label.element().clientWidth);
      // The environment shares the line with the model; before the fix it shrank to 0px.
      const environment = screen.getByText("Codespace voix").element();
      expect(environment.getBoundingClientRect().width).toBeGreaterThan(40);
    },
  );

  it("card row shows the model label", async () => {
    await using screen = await renderRow({ variant: "card" });

    await expect.element(screen.getByText("Opus 5.5")).toBeVisible();
    await expect.element(screen.getByText(projectDisplayName)).toBeVisible();
  });

  it("last child draws a rounded connector", async () => {
    await using screen = await renderRow({
      childConnector: { depth: 1, isLast: true, lineContinues: [] },
    });

    const connector = screen.container.querySelector("[data-connector]");
    expect(connector?.getAttribute("data-connector")).toBe("last");
  });

  it("middle child draws a straight connector and its ancestors' lines", async () => {
    await using screen = await renderRow({
      childConnector: { depth: 3, isLast: false, lineContinues: [true, false] },
    });

    expect(screen.container.querySelector("[data-connector]")?.getAttribute("data-connector")).toBe(
      "mid",
    );
    expect(screen.container.querySelectorAll("[data-connector-ancestor]")).toHaveLength(1);
  });
});
