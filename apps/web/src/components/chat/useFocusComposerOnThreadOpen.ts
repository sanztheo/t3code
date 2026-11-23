import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useRef } from "react";

import { restoreFocusOnThreadEnter } from "../../lib/terminalFocus";
import { canReturnFocusTo, requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { SPLIT_GROUP_PANE_ATTRIBUTE } from "../splitView/splitDrag";

/** Restores thread focus as soon as the composer mounts. */
export function useFocusComposerOnThreadOpen(
  threadRef: ScopedThreadRef | null,
  root: HTMLElement | null,
  enabled: boolean,
  terminalOpen: boolean,
  focusComposer: () => void,
) {
  const drawerOpenRef = useRef(terminalOpen);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores DOM focus on thread entry and after the drawer opens or closes
  useEffect(() => {
    const drawerToggled = drawerOpenRef.current !== terminalOpen;
    drawerOpenRef.current = terminalOpen;
    if (!threadRef || !enabled || !root) return;
    return restoreFocusOnThreadEnter(threadRef, {
      root,
      // Pressing inside a split pane makes it active, and the press already put the focus (a
      // field, the caret in the draft) where the user wants it. A drawer toggle in the active
      // pane still restores it, since the toggle button holds the focus then.
      keepFocus:
        !drawerToggled &&
        root.closest(`[${SPLIT_GROUP_PANE_ATTRIBUTE}]`)?.contains(document.activeElement) === true,
      focusComposer: (sideChatId) => {
        // Keep focus on a sidebar rename input or the draft project picker trigger.
        const active = root.ownerDocument.activeElement;
        if (active?.matches("[data-sidebar-row] input, [data-draft-project-trigger]")) return;
        // Thread pop-outs leave conversation tabs in the main window.
        if (sideChatId && root.ownerDocument === document) {
          if (window.matchMedia("(pointer: coarse)").matches) return;
          const selector = `[data-side-chat-pane="${CSS.escape(sideChatId)}"] [data-workspace-area="composer"] [contenteditable="true"]`;
          const editor = document.querySelector<HTMLElement>(selector);
          if (editor && canReturnFocusTo(editor)) {
            editor.focus({ preventScroll: true });
            if (document.activeElement === editor) return;
          }
          requestWorkspaceFocus({ area: "panel", selector });
          return;
        }
        focusComposer();
      },
    });
  }, [
    threadRef,
    root,
    enabled,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Drawer visibility changes also restore focus after explicit open/close actions.
    terminalOpen,
    focusComposer,
  ]);
}
