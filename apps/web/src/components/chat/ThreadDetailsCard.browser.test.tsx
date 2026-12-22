import { StrictMode, type ReactNode } from "react";
import { EnvironmentId, NodeId, PlanId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { useRightPanelStore } from "../../rightPanelStore";
import { PopoverCreateHandle } from "../ui/popover";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ActionsSection } from "./ThreadDetailsActions";
import { ThreadDetailsBlocks } from "./ThreadDetailsBlocks";
import { ThreadDetailsCard } from "./ThreadDetailsCard";
import { ThreadDetailsTasks } from "./ThreadDetailsTasks";

vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: () => ({ data: null, error: null }) as never,
}));
const threadB: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread-b"),
};
const container = { width: 1200, height: 800 };
const placement = { x: 908, y: 0, right: 12, width: 280, height: 400 } as const;

function setup() {
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    [Symbol.dispose]: () => anchor.remove(),
  };
}

function Card({
  threadRef,
  inline,
  fixture,
  rows = 1,
  automationRows = 0,
  serverOverflowRows = 0,
  issueListRows = 0,
  sections = null,
}: {
  threadRef: ScopedThreadRef;
  inline: boolean;
  fixture: ReturnType<typeof setup>;
  /** Rows of 100px shown at full density. Compact always takes 50px. */
  rows?: number;
  /** Rows of 100px in an automations list shown at full density. */
  automationRows?: number;
  /** Rows of 100px that expanded server lists add, which density ignores. */
  serverOverflowRows?: number;
  /** Rows of 100px that expanded linked issues add, which density ignores. */
  issueListRows?: number;
  /** Real sections below the placeholder rows. */
  sections?: ReactNode;
}) {
  return (
    // The web root renders in StrictMode, which re-runs ref callbacks on every mount.
    <StrictMode>
      <ChatCanvasContext
        value={{
          container,
          lane: { padding: 48, minChatWidth: 640 },
          layout: resolveChatCanvasLayout({ container, preview: null }),
          previewKey: null,
          measureDetailsCard: () => {},
          detailsCardTopInset: 0,
          preferredDetailsCard: placement,
          detailsCardPlacement: inline ? placement : null,
        }}
      >
        <ThreadDetailsCard
          threadRef={threadRef}
          anchor={fixture.anchor}
          handle={fixture.handle}
          contentKey={String(rows)}
        >
          {(density) => (
            <>
              <p style={{ height: density === "full" ? rows * 100 : 50 }}>
                Details for {threadRef.threadId}
              </p>
              <button type="button" aria-roledescription="sortable" aria-pressed="false">
                Grip
              </button>
              {density === "full" && automationRows > 0 ? (
                <section data-thread-automations-panel style={{ height: automationRows * 100 }} />
              ) : null}
              {density === "full" && serverOverflowRows > 0 ? (
                <div
                  data-thread-details-server-overflow
                  style={{ height: serverOverflowRows * 100 }}
                />
              ) : null}
              {issueListRows > 0 ? (
                <div data-thread-details-issue-list style={{ height: issueListRows * 100 }} />
              ) : null}
              {sections}
            </>
          )}
        </ThreadDetailsCard>
      </ChatCanvasContext>
    </StrictMode>
  );
}

it("reopens after a normal close", async () => {
  using fixture = setup();
  await using _screen = await render(<Card threadRef={threadB} inline={false} fixture={fixture} />);
  const setOpen = (open: boolean) =>
    act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, "popover", open));
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
  await setOpen(false);
  await expect.element(page.getByText("Details for thread-b")).not.toBeInTheDocument();
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
});

it.each(["tasks", "ciRuns"] as const)(
  "scrolls no further than its content with a long %s list",
  async (id) => {
    using fixture = setup();
    const threadRef = { ...threadB, threadId: ThreadId.make(`long-${id}`) };
    useRightPanelStore.getState().setThreadPanelOpen(threadRef, "inline", true);
    const section =
      id === "tasks" ? (
        <ThreadDetailsTasks
          plan={{
            id: PlanId.make("plan"),
            threadId: threadRef.threadId,
            runId: RunId.make("run"),
            nodeId: NodeId.make("node"),
            kind: "todo_list",
            status: "active",
            steps: Array.from({ length: 21 }, (_, index) => ({
              id: String(index),
              text: `Step ${index + 1}`,
              status: "pending",
            })),
          }}
          compact={false}
        />
      ) : (
        <ActionsSection
          actions={[]}
          environmentId={threadRef.environmentId}
          threadId={threadRef.threadId}
          runs={Array.from({ length: 40 }, (_, index) => ({
            host: "github.com",
            repository: "acme/web",
            runId: index + 1,
            name: "Lint",
            status: "completed",
            conclusion: "success",
            attempt: 1,
            startedAt: "2026-01-01T00:00:00.000Z",
            completedAt: "2026-01-01T00:01:05.000Z",
            addedAt: "2026-01-01T00:00:00.000Z",
            watching: false,
          }))}
          compact={false}
          onStopWatching={null}
        />
      );
    await using _screen = await render(
      <Card
        threadRef={threadRef}
        inline
        fixture={fixture}
        sections={<ThreadDetailsBlocks order={[id]} blocks={{ [id]: section } as never} />}
      />,
    );
    if (id === "tasks") await page.getByRole("button", { name: /Expand tasks/ }).click();
    const list = page.getByRole("list").element();
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
    const viewport = list.closest("[data-slot=scroll-area-viewport]")!;
    const content = viewport.firstElementChild as HTMLElement;
    expect(viewport.scrollHeight).toBeLessThanOrEqual(
      Math.max(viewport.clientHeight, content.offsetHeight),
    );
  },
);
