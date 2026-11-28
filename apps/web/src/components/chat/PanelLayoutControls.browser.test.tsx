import "~/index.css";

import { useState } from "react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { getWorkspaceFocusRequestVersion, startWorkspaceFocus } from "../../lib/workspaceFocus";
import { PanelLayoutControls, WorkspaceTitlebarControls } from "./PanelLayoutControls";

function Workspace() {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <div data-workspace-area="composer">
        <input aria-label="Message main thread" />
      </div>
      <PanelLayoutControls
        showThreadPanelControl={false}
        showTerminalControl={false}
        terminalAvailable={false}
        terminalOpen={false}
        terminalShortcutLabel={null}
        threadPanelOpen={false}
        threadPanelPresentation="inline"
        threadPanelShortcutLabel={null}
        rightPanelAvailable
        rightPanelOpen={open}
        rightPanelShortcutLabel={null}
        onToggleTerminal={() => {}}
        onToggleThreadPanel={() => {}}
        onToggleRightPanel={() => setOpen((value) => !value)}
      />
      {open ? (
        <div data-workspace-area="panel">
          <input aria-label="Message side chat" />
        </div>
      ) : null}
    </div>
  );
}

describe("PanelLayoutControls right panel toggle", () => {
  it("focuses the chat composer when a click closes the panel from inside it", async () => {
    using _focus = {
      [Symbol.dispose]: startWorkspaceFocus({ subscribe: () => () => {} } as never),
    };
    await using screen = await render(<Workspace />);
    await userEvent.click(screen.getByRole("textbox", { name: "Message side chat" }));

    await userEvent.click(screen.getByRole("button", { name: "Toggle right panel" }));

    await expect
      .element(screen.getByRole("textbox", { name: "Message main thread" }))
      .toHaveFocus();
  });

  it("keeps focus on the toggle when a keyboard close follows a press released off it", async () => {
    using _focus = {
      [Symbol.dispose]: startWorkspaceFocus({ subscribe: () => () => {} } as never),
    };
    await using screen = await render(<Workspace />);
    const toggle = screen.getByRole("button", { name: "Toggle right panel" });
    await userEvent.click(screen.getByRole("textbox", { name: "Message side chat" }));
    await act(() =>
      toggle.element().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
    );
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(toggle).toHaveFocus();

    const focusRequests = getWorkspaceFocusRequestVersion();

    await userEvent.keyboard("{Enter}");

    await expect
      .element(screen.getByRole("textbox", { name: "Message side chat" }))
      .not.toBeInTheDocument();
    expect(getWorkspaceFocusRequestVersion()).toBe(focusRequests);
    await expect.element(toggle).toHaveFocus();
  });
});

function controls(placement: "window" | "pane") {
  return (
    <WorkspaceTitlebarControls
      placement={placement}
      showMaximizeControl={false}
      rightPanelOpen={false}
      animationsActive={false}
      maximized={false}
      maximizeShortcutLabel={null}
      onToggleMaximized={() => {}}
    >
      <button type="button">Close pane</button>
    </WorkspaceTitlebarControls>
  );
}

/** A pane in the window's bottom-left quarter of a 1000×600 viewport. */
function bottomLeftPane() {
  const container = document.createElement("div");
  container.style.cssText = "position:fixed;left:0;top:300px;width:500px;height:300px";
  return container;
}

it("keeps a split pane's controls in that pane's own top-right corner", async () => {
  await page.viewport(1000, 600);
  await using screen = await render(controls("pane"), { container: bottomLeftPane() });
  const rect = screen.getByRole("button", { name: "Close pane" }).element().getBoundingClientRect();
  expect(rect.top).toBeGreaterThanOrEqual(300);
  expect(rect.right).toBeLessThanOrEqual(500);
  expect(rect.right).toBeGreaterThan(450);
});

it("keeps a lone chat's controls in the window's top-right corner", async () => {
  await page.viewport(1000, 600);
  await using screen = await render(controls("window"), { container: bottomLeftPane() });
  const rect = screen.getByRole("button", { name: "Close pane" }).element().getBoundingClientRect();
  expect(rect.top).toBeLessThan(300);
  expect(rect.right).toBeGreaterThan(950);
});
