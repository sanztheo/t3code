import type { ThreadAction } from "@t3tools/contracts/threadAction";

/** Finished rows a thread keeps, and for how long. */
export const FINISHED_KEPT = 10;
export const FINISHED_KEPT_MS = 24 * 60 * 60 * 1_000;

const isProtected = (action: ThreadAction) => action.announced || action.state === "failed";

const pruneThreadActions = (actions: ReadonlyArray<ThreadAction>, nowMs: number) => {
  const endedAt = (action: ThreadAction) => Date.parse(action.endedAt ?? action.updatedAt);
  const kept = new Set(
    actions
      .filter(
        (action) => action.state !== "running" && nowMs - endedAt(action) < FINISHED_KEPT_MS,
      )
      .toSorted(
        (left, right) =>
          // An ordinary command never pushes out a failure or what a tool announced.
          Number(isProtected(right)) - Number(isProtected(left)) || endedAt(right) - endedAt(left),
      )
      .slice(0, FINISHED_KEPT),
  );
  return actions.filter((action) => action.state === "running" || kept.has(action));
};

const sameThreadAction = (left: ThreadAction, right: ThreadAction) =>
  left.parentId === right.parentId &&
  left.title === right.title &&
  left.announced === right.announced &&
  left.state === right.state &&
  left.announcedEnd === right.announcedEnd &&
  left.exitCode === right.exitCode &&
  left.note === right.note &&
  left.step === right.step &&
  left.progress?.done === right.progress?.done &&
  left.progress?.total === right.progress?.total &&
  left.progress?.unit === right.progress?.unit &&
  left.url === right.url &&
  left.startedAt === right.startedAt &&
  left.endedAt === right.endedAt &&
  left.updatedAt === right.updatedAt;

/** Returns `current` itself when the changes leave every row as it was. */
export const syncThreadActions = (
  current: ReadonlyArray<ThreadAction>,
  changes: { readonly actions: ReadonlyArray<ThreadAction>; readonly removed: ReadonlyArray<string> },
  nowMs: number,
): ReadonlyArray<ThreadAction> => {
  const rows = new Map(current.map((action) => [action.id, action]));
  for (const id of changes.removed) rows.delete(id);
  for (const action of changes.actions) rows.set(action.id, action);
  const next = pruneThreadActions([...rows.values()], nowMs);
  return next.length === current.length &&
    next.every((action, index) => sameThreadAction(action, current[index]!))
    ? current
    : next;
};
