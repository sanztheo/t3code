import type { ThreadAction, ThreadActionState } from "@t3tools/contracts/threadAction";
import * as DateTime from "effect/DateTime";

import type { AnnouncedEnd, Announcement } from "./announcement.ts";

/** How the shell command under an action ended. */
export type CommandEnd =
  | { readonly kind: "exited"; readonly code: number }
  /** It failed, and nothing tells its exit code. */
  | { readonly kind: "failed" }
  /** The user or the agent stopped it. */
  | { readonly kind: "stopped" }
  /** It is over, and nothing tells how it went. */
  | { readonly kind: "lost" };

type CommandFact = "open" | "zero" | "error" | "stopped" | "lost";
type Ending = Exclude<ThreadActionState, "running" | "relayed">;

const commandFact = (end: CommandEnd | null): CommandFact => {
  if (end === null) return "open";
  if (end.kind === "exited") return end.code === 0 ? "zero" : "error";
  return end.kind === "failed" ? "error" : end.kind;
};

const always = (ending: Ending): Record<CommandFact, Ending> => ({
  open: ending,
  zero: ending,
  error: ending,
  stopped: ending,
  lost: ending,
});

/** Only `ok` turns green, and an error of the command takes that back. */
const ANNOUNCED_END: Record<AnnouncedEnd["kind"], Record<CommandFact, Ending>> = {
  ok: { ...always("succeeded"), error: "failed" },
  warn: always("warned"),
  fail: always("failed"),
  unreadable: { ...always("unknown"), error: "failed" },
};

/** The tool announced itself and died without an end. */
const DIED: Record<CommandFact, Ending> = {
  open: "interrupted",
  zero: "finished",
  error: "failed",
  stopped: "stopped",
  lost: "interrupted",
};

/** A command whose tool announced nothing. */
const UNANNOUNCED: Record<CommandFact, Ending | "running"> = {
  open: "running",
  zero: "finished",
  error: "failed",
  stopped: "stopped",
  lost: "unknown",
};

/** `end` decides, and only an error of the command can take back an `ok`. */
function announcedState(facts: {
  readonly end: AnnouncedEnd | null;
  readonly onStop: string | null;
  readonly relayed: boolean;
  readonly died: boolean;
  readonly command: CommandFact;
}): ThreadActionState {
  if (facts.end !== null) return ANNOUNCED_END[facts.end.kind][facts.command];
  if (facts.relayed) return "relayed";
  if (!facts.died) return "running";
  return facts.onStop === null ? DIED[facts.command] : "warned";
}

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const exitCodeOf = (end: CommandEnd | null) => (end?.kind === "exited" ? end.code : null);

/** The row of a command whose tool announced nothing. */
export const commandRow = (command: {
  readonly itemId: string;
  readonly title: string | null;
  readonly startedAt: number;
  readonly newsAt: number;
  readonly end: CommandEnd | null;
  readonly endedAt: number | null;
}): ThreadAction => {
  const { itemId, title, startedAt, newsAt, end } = command;
  const endedAt = end === null ? null : Math.max(startedAt, command.endedAt ?? newsAt);
  return {
    id: itemId,
    parentId: null,
    title,
    announced: false,
    state: UNANNOUNCED[commandFact(end)],
    announcedEnd: null,
    exitCode: exitCodeOf(end),
    note: null,
    step: null,
    progress: null,
    url: null,
    startedAt: iso(startedAt),
    endedAt: endedAt === null ? null : iso(endedAt),
    updatedAt: iso(endedAt ?? Math.max(startedAt, newsAt)),
  };
};

/** The row of a tool that announced itself, once its name is read. */
export const announcedRow = (action: {
  readonly id: string;
  readonly parentId: string | null;
  readonly said: Announcement;
  /** When its process was found gone. */
  readonly diedAt: number | null;
  /** When another action took over its process. */
  readonly relayedAt: number | null;
  /** The command it runs under, when the link is proven. */
  readonly command: { readonly end: CommandEnd | null; readonly newsAt: number } | null;
}): ThreadAction => {
  const { said, diedAt, relayedAt } = action;
  // The command's exit code answers for the tool it launched, not for each one below it that told
  // its own end.
  const commandEnd =
    said.end !== null && action.parentId !== null ? null : (action.command?.end ?? null);
  const state = announcedState({
    end: said.end,
    onStop: said.onStop,
    relayed: relayedAt !== null,
    died: diedAt !== null,
    command: commandFact(commandEnd),
  });
  const startedAt = said.startedAt ?? said.newsAt;
  const endedAt =
    state === "running"
      ? null
      : Math.max(startedAt, said.end?.at ?? relayedAt ?? diedAt ?? said.newsAt);
  return {
    id: action.id,
    parentId: action.parentId,
    title: said.title,
    announced: true,
    state,
    announcedEnd: said.end === null || said.end.kind === "unreadable" ? null : said.end.kind,
    exitCode: state === "running" ? null : exitCodeOf(commandEnd),
    note: said.end?.note ?? (said.end === null && state === "warned" ? said.onStop : null),
    step: said.steps.at(-1)?.name ?? null,
    progress: said.progress,
    url: said.url,
    startedAt: iso(startedAt),
    endedAt: endedAt === null ? null : iso(endedAt),
    updatedAt: iso(endedAt ?? Math.max(said.newsAt, action.command?.newsAt ?? 0)),
  };
};
