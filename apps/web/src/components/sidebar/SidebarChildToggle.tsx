import { ChevronDownIcon } from "lucide-react";
import { useGT } from "gt-react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";

import { cn } from "~/lib/utils";

// The row under the toggle opens its thread, starts a drag or a rename; the toggle does none of that.
const keepFromRow = (event: ReactMouseEvent | ReactPointerEvent) => event.stopPropagation();

/** Folds a parent's running children; the row's agent count says how many there are. */
export function SidebarChildToggle(props: { expanded: boolean; onToggle: () => void }) {
  const gt = useGT();
  return (
    <button
      type="button"
      aria-expanded={props.expanded}
      aria-label={props.expanded ? gt`Collapse child threads` : gt`Expand child threads`}
      onClick={(event) => {
        event.preventDefault();
        keepFromRow(event);
        props.onToggle();
      }}
      onDoubleClick={keepFromRow}
      onPointerDown={keepFromRow}
      className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <ChevronDownIcon
        aria-hidden
        className={cn(
          "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
          !props.expanded && "-rotate-90",
        )}
      />
    </button>
  );
}
