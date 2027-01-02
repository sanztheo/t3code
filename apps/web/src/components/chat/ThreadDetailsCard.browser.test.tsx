import { StrictMode, type ReactNode } from "react";
import { EnvironmentId, NodeId, PlanId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useRightPanelStore } from "../../rightPanelStore";
import { PopoverCreateHandle } from "../ui/popover";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ActionsSection } from "./ThreadDetailsActions";
import { ThreadDetailsBlocks } from "./ThreadDetailsBlocks";
import { ThreadDetailsCard } from "./ThreadDetailsCard";
import { ThreadDetailsTasks } from "./ThreadDetailsTasks";
import { ThreadDetailsAccounts } from "./ThreadDetailsUsage";

vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: () => ({ data: null, error: null }) as never,
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  Link: (({ to, children, ...props }: { to: string; children: ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  )) as never,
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
  footer,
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
  footer?: ReactNode;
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
          footer={footer}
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

it("keeps the footer in view while a long list scrolls above it", async () => {
  using fixture = setup();
  useRightPanelStore.getState().setThreadPanelOpen(threadB, "inline", true);
  await using _screen = await render(
    <Card
      threadRef={threadB}
      inline
      fixture={fixture}
      sections={<div style={{ height: 3000 }}>Long list</div>}
      footer={<p style={{ height: 120 }}>Machine and accounts</p>}
    />,
  );
  const card = document.querySelector("[data-thread-details-card]")!;
  const inView = () => {
    const footer = page.getByText("Machine and accounts").element().getBoundingClientRect();
    const frame = card.getBoundingClientRect();
    return footer.top >= frame.top && footer.bottom <= frame.bottom && footer.height === 120;
  };
  expect(card.getBoundingClientRect().height).toBeLessThanOrEqual(placement.height);
  expect(inView()).toBe(true);
  const viewport = page
    .getByText("Long list")
    .element()
    .closest("[data-slot=scroll-area-viewport]")!;
  viewport.scrollTop = viewport.scrollHeight;
  expect(viewport.scrollTop).toBeGreaterThan(2000);
  expect(inView()).toBe(true);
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

const checkedAt = "2027-01-02T13:00:00.000Z";
const resetsAt = "2027-01-08T10:00:00.000Z";
const weekly = (id: string, label: string, usedPercent: number) => ({
  id,
  kind: "weekly" as const,
  label,
  usedPercent,
  windowDurationMins: 10_080,
  resetsAt,
});

function account(
  instanceId: string,
  driver: string,
  displayName: string,
  usageLimits: ServerProviderUsageLimits,
  enabled = true,
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    displayName,
    accentColor: displayName === "Solva" ? "#0050ff" : "#ff0000",
    enabled,
    installed: true,
    version: null,
    status: enabled ? "ready" : "disabled",
    auth: { status: "authenticated", email: `${instanceId}@example.com` },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

const added = (driver: string, enabled = true) => ({
  driver: ProviderDriverKind.make(driver),
  enabled,
});
const entries = providerInstanceEntriesFor(
  [
    account("claudeAgent", "claudeAgent", "Sanz", {
      checkedAt,
      windows: [weekly("seven_day", "Weekly", 13), weekly("seven_day_fable", "Fable", 0)],
    }),
    account("claude_solva_t3", "claudeAgent", "Solva", {
      checkedAt,
      windows: [weekly("seven_day", "Weekly", 29), weekly("seven_day_fable", "Fable", 0)],
    }),
    account("codex", "codex", "Sanz", { checkedAt, windows: [weekly("primary", "Weekly", 22)] }),
    account("azure_astra", "codex", "Azure · Astra 6.3", {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported" },
    }),
    account("off", "codex", "Turned off", { checkedAt, windows: [] }, false),
  ],
  {
    providerInstances: {
      [ProviderInstanceId.make("claude_solva_t3")]: added("claudeAgent"),
      [ProviderInstanceId.make("azure_astra")]: added("codex"),
      [ProviderInstanceId.make("off")]: added("codex", false),
    },
    projectSettingsOverrides: {},
  },
  null,
);

it("shows what is left on every active account at once, in the narrow details card", async () => {
  // Six days left, so an account that spent 29% is ahead of pace and shows its arrow.
  vi.setSystemTime(checkedAt);
  onTestFinished(() => void vi.useRealTimers());
  await using _screen = await render(
    <div data-testid="card" style={{ width: 300 }}>
      <ThreadDetailsAccounts accounts={entries} sources={[]} />
    </div>,
  );

  const rows = page.getByRole("listitem");
  await expect.element(rows.nth(3)).toBeVisible();
  expect(rows.elements().map((row) => row.textContent)).toEqual([
    expect.stringMatching(/Claude · Sanz.*Weekly.*87%.*Fable.*100%/),
    expect.stringMatching(/Claude · Solva.*Weekly.*71%.*Fable.*100%/),
    expect.stringMatching(/Codex · Sanz.*Weekly.*78%/),
    expect.stringMatching(/Azure · Astra 6\.3.*Unavailable/),
  ]);

  // Each account keeps to one line, and nothing is cut off or spills out of the card.
  const card = page.getByTestId("card").element();
  expect(card.scrollWidth).toBeLessThanOrEqual(300);
  for (const row of rows.elements()) expect(row.getBoundingClientRect().height).toBeLessThan(30);
});
