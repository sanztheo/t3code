import type { ThreadAction, ThreadActionProgress } from "@t3tools/contracts/threadAction";

const TEXT_MAX_CHARS = 200;
/** The program cuts longer addresses, and a cut one leads elsewhere. */
const URL_MAX_CHARS = 1_900;
/** The oldest go first. */
const STEPS_MAX = 500;

const LINE = /^(\d{9,11}) ([a-z-]+)(?: (.*))?$/u;
const PROGRESS = /^(\d{1,9})\/(\d{1,9})(?:\s+(.*))?$/u;
const END = /^(ok|warn|fail)(?:\s+(.*))?$/u;
export const ACTION_ID = /^[A-Za-z0-9]{1,64}$/u;
/** Controls, and marks that reorder or hide the text around them. */
const UNSAFE = /[\p{Cc}\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069\uFEFF]+/gu;

export interface AnnouncedStep {
  readonly name: string;
  readonly startedAt: number;
  readonly endedAt: number | null;
}

export interface AnnouncedEnd {
  readonly kind: NonNullable<ThreadAction["announcedEnd"]> | "unreadable";
  readonly note: string | null;
  readonly at: number;
}

/** What a tool said about one action so far. Times are in milliseconds. */
export interface Announcement {
  readonly pid: number | null;
  readonly threadId: string | null;
  /** The Codex tool call the tool runs under. */
  readonly callId: string | null;
  readonly parentId: string | null;
  readonly title: string | null;
  /** Null until the name is read, which the program writes last. */
  readonly startedAt: number | null;
  readonly newsAt: number;
  readonly steps: ReadonlyArray<AnnouncedStep>;
  readonly progress: ThreadActionProgress | null;
  readonly url: string | null;
  readonly onStop: string | null;
  readonly end: AnnouncedEnd | null;
}

export const NOTHING_ANNOUNCED: Announcement = {
  pid: null,
  threadId: null,
  callId: null,
  parentId: null,
  title: null,
  startedAt: null,
  newsAt: 0,
  steps: [],
  progress: null,
  url: null,
  onStop: null,
  end: null,
};

/** Text from a tool or an agent, made safe to show on one line, or null when nothing is left. */
export const shownText = (text: string | undefined): string | null => {
  const clean = Array.from(
    (text ?? "").toWellFormed().replace(UNSAFE, " ").replace(/\s+/gu, " ").trim(),
  )
    .slice(0, TEXT_MAX_CHARS)
    .join("")
    // What a cut inside a character leaves.
    .replace(/\uFFFD+$/u, "")
    .trim();
  return clean === "" ? null : clean;
};

const shownUrl = (text: string): string | null => {
  if (text.length > URL_MAX_CHARS || !URL.canParse(text)) return null;
  const url = new URL(text);
  return /^https?:$/u.test(url.protocol) && url.username === "" && url.password === ""
    ? url.href
    : null;
};

const closeStep = (steps: ReadonlyArray<AnnouncedStep>, at: number) =>
  steps.map((step) => (step.endedAt === null ? { ...step, endedAt: at } : step));

/** What each verb changes, or null when its text says nothing T3 Code can use. */
const VERBS = new Map<
  string,
  (said: Announcement, text: string, at: number) => Partial<Announcement> | null
>([
  [
    "pid",
    (said, text) => (/^[1-9]\d{0,9}$/u.test(text) ? { pid: said.pid ?? Number(text) } : null),
  ],
  ["thread", (said, text) => (text === "" ? null : { threadId: said.threadId ?? text })],
  ["call", (said, text) => (text === "" ? null : { callId: said.callId ?? text })],
  ["parent", (said, text) => (ACTION_ID.test(text) ? { parentId: said.parentId ?? text } : null)],
  [
    "name",
    (said, text, at) =>
      said.startedAt === null ? { title: shownText(text), startedAt: at } : null,
  ],
  [
    "step",
    (said, text, at) => {
      const name = shownText(text);
      if (name === null) return null;
      if (said.steps.at(-1)?.name === name) return {};
      return {
        steps: [...closeStep(said.steps, at), { name, startedAt: at, endedAt: null }].slice(
          -STEPS_MAX,
        ),
        // It counted what the step before had to do.
        progress: null,
      };
    },
  ],
  [
    "progress",
    (_said, text) => {
      const [, done, total, unit] = PROGRESS.exec(text) ?? [];
      return Number(total) > 0
        ? { progress: { done: Number(done), total: Number(total), unit: shownText(unit) } }
        : null;
    },
  ],
  [
    "link",
    (_said, text) => {
      const url = shownUrl(text);
      return url === null ? null : { url };
    },
  ],
  ["on-stop", (_said, text) => ({ onStop: shownText(text) })],
  [
    "end",
    (said, text, at) => {
      const [, kind, note] = END.exec(text) ?? [];
      return {
        steps: closeStep(said.steps, at),
        end: {
          kind: (kind as ThreadAction["announcedEnd"]) ?? "unreadable",
          note: shownText(note),
          at,
        },
      };
    },
  ],
]);

/** Reads the whole lines of `text`. A line cut short, unknown or after the end changes nothing. */
export function readAnnouncement(before: Announcement, text: string, nowMs: number): Announcement {
  const said = { ...before };
  for (const line of text.slice(0, text.lastIndexOf("\n") + 1).split("\n")) {
    if (said.end !== null) break;
    const [, seconds, verb = "", rest = ""] = LINE.exec(line.replace(/\r/gu, " ").trimEnd()) ?? [];
    const at = Math.min(Number(seconds) * 1_000, nowMs);
    const change = VERBS.get(verb)?.(said, rest.trim(), at) ?? null;
    if (change !== null) Object.assign(said, change, { newsAt: Math.max(said.newsAt, at) });
  }
  return said;
}

/**
 * Whether `next` took over the process of `said`: `exec` keeps the process and loses the first
 * action's id, so nothing more can be said about it. An action nested in `said` proves that only
 * once the process is gone.
 */
export const isRelayedBy = (
  said: Announcement,
  next: Announcement,
  options: { readonly nested: boolean; readonly processEnded: boolean },
): boolean =>
  said.end === null &&
  said.pid !== null &&
  said.pid === next.pid &&
  next.startedAt !== null &&
  next.startedAt >= said.newsAt &&
  (!options.nested || options.processEnded);
