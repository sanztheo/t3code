import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { THREAD_DECISIONS_MAX, type ThreadDecisions } from "@t3tools/contracts/threadDecisions";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { create } from "zustand";

import { cn } from "../../lib/utils";
import {
  useClosedQuestionsRevision,
  useEnvironmentSupportsThreadDecisions,
} from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { threadDecisionsEnvironment } from "../../state/threadDecisions";
import { Button } from "../ui/button";
import { ThreadDecisionSummary, threadDecisionRows } from "./ThreadDecisionSummary";
import { ThreadDecisionsDialog } from "./ThreadDecisionsDialog";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

// Outlives the section, which unmounts when the card switches between inline and popover.
const useExpandedDecisionsStore = create<{
  readonly byThread: Readonly<Record<string, boolean>>;
}>()(() => ({ byThread: {} }));

/** The questions this thread asked, newest first, with what the user answered; folded, the newest. */
export function ThreadDetailsDecisions(props: {
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | null;
}) {
  return useEnvironmentSupportsThreadDecisions(props.threadRef.environmentId) ? (
    <LoadedDecisions key={scopedThreadKey(props.threadRef)} {...props} />
  ) : null;
}

function LoadedDecisions({
  threadRef,
  cwd,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | null;
}) {
  const gt = useGT();
  const threadKey = scopedThreadKey(threadRef);
  const expanded = useExpandedDecisionsStore((state) => state.byThread[threadKey] ?? false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const revision = useClosedQuestionsRevision(threadRef);
  const query = useEnvironmentQuery(
    threadDecisionsEnvironment.listQuery({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        limit: expanded || openKey !== null ? THREAD_DECISIONS_MAX : 1,
        revision,
      },
    }),
  );
  // Each revision or limit is a new query; the last list stays until it answers.
  const [shown, setShown] = useState<ThreadDecisions | null>(null);
  if (query.data !== null && shown !== query.data) setShown(query.data);
  const result = query.data ?? shown;
  if (result === null) return null;

  const rows = threadDecisionRows(result.decisions);
  if (!result.hasMore && !rows.some((row) => row.answered)) return null;
  return (
    <ThreadDetailsSection
      headingId="thread-details-decisions-heading"
      title={gt`Decisions`}
      actions={
        result.hasMore || rows.length > 1 ? (
          <Button
            variant="ghost-muted"
            size="micro"
            aria-expanded={expanded}
            aria-label={expanded ? gt`Show only the newest decision` : gt`Show all decisions`}
            onClick={() =>
              useExpandedDecisionsStore.setState(({ byThread }) => ({
                byThread: { ...byThread, [threadKey]: !expanded },
              }))
            }
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
            />
          </Button>
        ) : null
      }
    >
      <div>
        {/* Five rows, and the edge of a sixth to say it scrolls. */}
        <ul
          data-thread-details-decision-list
          className="m-0 max-h-64 list-none overflow-y-auto p-0"
        >
          {(expanded ? rows : rows.slice(0, 1)).map((row) => (
            <li key={row.key}>
              <ThreadDetailsControl multiline onClick={() => setOpenKey(row.key)}>
                <ThreadDecisionSummary row={row} />
              </ThreadDetailsControl>
            </li>
          ))}
        </ul>
        <ThreadDecisionsDialog
          rows={rows}
          selectedKey={openKey}
          onSelect={setOpenKey}
          threadRef={threadRef}
          cwd={cwd ?? undefined}
        />
      </div>
    </ThreadDetailsSection>
  );
}
