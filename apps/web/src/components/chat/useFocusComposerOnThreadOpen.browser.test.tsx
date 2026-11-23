import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { SPLIT_GROUP_PANE_ATTRIBUTE } from "../splitView/splitDrag";
import { useFocusComposerOnThreadOpen } from "./useFocusComposerOnThreadOpen";

function ThreadProbe(props: { threadId: string }) {
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  useFocusComposerOnThreadOpen(
    scopeThreadRef(EnvironmentId.make("rename"), ThreadId.make(props.threadId)),
    root,
    true,
    false,
    () => composerRef.current?.focus(),
  );
  return (
    <div ref={setRoot}>
      <div data-sidebar-row="thread:beta">
        <input aria-label="Thread title" />
      </div>
      <textarea aria-label="Message" ref={composerRef} />
    </div>
  );
}

// regression: #27195 double-clicking another thread's row lost its rename field to the composer
it("keeps the sidebar rename input when a double-click opens another thread", async () => {
  // Focus lands immediately on mount and must not steal a rename input on the next frame either.
  using _frames = fakeTimers();
  await using screen = await render(<ThreadProbe threadId="alpha" />, {
    // A bare hook probe; nothing here navigates.
    router: false,
  });
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }).element());

  const renameInput = screen.getByRole("textbox", { name: "Thread title" });
  renameInput.element().focus();
  await screen.rerender(<ThreadProbe threadId="beta" />);
  await act(() => vi.advanceTimersToNextFrame());
  await expect.element(renameInput).toHaveFocus();
});

function ThreadEntry(props: { threadId: string; focusComposer: () => void; pressed: boolean }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [threadRef] = useState(() =>
    scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make(props.threadId)),
  );
  useFocusComposerOnThreadOpen(threadRef, root, true, false, props.focusComposer);
  return (
    <section {...{ [SPLIT_GROUP_PANE_ATTRIBUTE]: "" }}>
      <div ref={setRoot}>
        {/* Stands in for a field in the pane's right panel that the press focused. */}
        <input
          aria-label="Panel field"
          ref={(input) => {
            if (props.pressed) input?.focus();
          }}
        />
      </div>
    </section>
  );
}

/** Runs the frame the hook waits for at once, so the assertions follow the render directly. */
const immediateFrames = () =>
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    callback(performance.now());
    return 0;
  });

it("leaves the focus where a press inside a split pane put it when that pane becomes active", async () => {
  using _frames = immediateFrames();
  const focusComposer = vi.fn();
  await using _screen = await render(
    <ThreadEntry threadId="pressed" focusComposer={focusComposer} pressed />,
  );
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Panel field");
  expect(focusComposer).not.toHaveBeenCalled();
});

it("still focuses the composer of a split pane entered from elsewhere", async () => {
  using _frames = immediateFrames();
  const focusComposer = vi.fn();
  await using _screen = await render(
    <ThreadEntry threadId="entered" focusComposer={focusComposer} pressed={false} />,
  );
  expect(focusComposer).toHaveBeenCalledOnce();
});
