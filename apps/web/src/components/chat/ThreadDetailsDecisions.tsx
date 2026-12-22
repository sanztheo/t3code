import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { THREAD_DECISIONS_MAX, type ThreadDecisions } from "@t3tools/contracts/threadDecisions";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useState } from "react";

import {
  useClosedQuestionsRevision,
  useEnvironmentSupportsThreadDecisions,
} from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { threadDecisionsEnvironment } from "../../state/threadDecisions";
import { ThreadDecisionSummary, threadDecisionRows } from "./ThreadDecisionSummary";
import { ThreadDecisionsDialog } from "./ThreadDecisionsDialog";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const INITIAL_COUNT = 4;

/** The questions this thread asked, newest first, with what the user answered. */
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
  const [expanded, setExpanded] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const revision = useClosedQuestionsRevision(threadRef);
  const query = useEnvironmentQuery(
    threadDecisionsEnvironment.listQuery({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        limit: expanded || openKey !== null ? THREAD_DECISIONS_MAX : INITIAL_COUNT,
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
  const canExpand = result.hasMore || rows.length > INITIAL_COUNT;
  return (
    <ThreadDetailsSection headingId="thread-details-decisions-heading" title={gt`Decisions`}>
      <div>
        <ul className="m-0 max-h-72 list-none overflow-y-auto p-0">
          {(expanded ? rows : rows.slice(0, INITIAL_COUNT)).map((row) => (
            <li key={row.key}>
              <ThreadDetailsControl multiline onClick={() => setOpenKey(row.key)}>
                <ThreadDecisionSummary row={row} />
              </ThreadDetailsControl>
            </li>
          ))}
        </ul>
        {canExpand || expanded ? (
          <ThreadDetailsControl
            tone="muted"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <ChevronUpIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
            {expanded ? <T>Show less</T> : <T>Show all</T>}
          </ThreadDetailsControl>
        ) : null}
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
