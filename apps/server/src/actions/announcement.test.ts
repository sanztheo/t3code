import type { ThreadAction } from "@t3tools/contracts/threadAction";
import { describe, expect, it } from "@effect/vitest";

import { announcedRow, type CommandEnd, commandRow } from "./actionState.ts";
import {
  type Announcement,
  isRelayedBy,
  NOTHING_ANNOUNCED,
  readAnnouncement,
} from "./announcement.ts";
import { syncThreadActions } from "./threadActions.ts";

const START = 1_790_000_000;
const NOW_MS = (START + 3_600) * 1_000;
const HEADER = [`${START} pid 4242`, `${START} thread thread-1`, `${START} name Ship · web #12`];

const at = (seconds: number, text: string) => `${START + seconds} ${text}`;
const file = (...lines: ReadonlyArray<string>) => `${[...HEADER, ...lines].join("\n\n")}\n`;
const read = (text: string) => readAnnouncement(NOTHING_ANNOUNCED, text, NOW_MS);

interface Fate {
  readonly died?: boolean;
  readonly relayed?: boolean;
  readonly parentId?: string;
  readonly command?: CommandEnd | null;
}
const rowOf = (said: Announcement, { died, relayed, parentId, command }: Fate = {}) =>
  announcedRow({
    id: "a1",
    parentId: parentId ?? null,
    said,
    diedAt: died === true ? (START + 60) * 1_000 : null,
    relayedAt: relayed === true ? (START + 50) * 1_000 : null,
    command: command === undefined ? null : { end: command, newsAt: 0 },
  });

const exited = (code: number): CommandEnd => ({ kind: "exited", code });
const stopped: CommandEnd = { kind: "stopped" };
const lost: CommandEnd = { kind: "lost" };

describe("readAnnouncement", () => {
  it.each<{
    readonly name: string;
    readonly text: string;
    readonly shown: Partial<ThreadAction>;
  }>([
    {
      name: "a tool on its way",
      text: file(
        at(1, "step Checks"),
        at(5, "step Tests"),
        at(9, "progress 12/40 conversations"),
        at(9, "link https://example.com/runs/1"),
      ),
      shown: {
        title: "Ship · web #12",
        state: "running",
        step: "Tests",
        progress: { done: 12, total: 40, unit: "conversations" },
        url: "https://example.com/runs/1",
        endedAt: null,
      },
    },
    {
      name: "a new step, which starts its own count",
      text: file(at(1, "progress 40/40"), at(2, "step Summary")),
      shown: { step: "Summary", progress: null },
    },
    {
      name: "a line cut by a full disk, and the whole one after it",
      text: file(at(1, "step Checks"), "17900", at(2, "end ok")),
      shown: { state: "succeeded", step: "Checks" },
    },
    {
      name: "a last line still being written",
      text: `${file(at(1, "step Checks"))}${at(2, "end ok")}`,
      shown: { state: "running", step: "Checks" },
    },
    {
      name: "verbs and texts it does not know",
      text: file(at(1, "step Checks"), at(2, "percent 12"), at(3, "progress 3/0"), "words"),
      shown: { step: "Checks", progress: null },
    },
    {
      name: "a carriage return, and characters that hide or reorder text",
      text: file(at(1, "step Lot 1/2\r Lot 2/2\u202E\u0007")),
      shown: { step: "Lot 1/2 Lot 2/2" },
    },
    {
      name: "the first of two ends",
      text: file(at(1, "end warn Not confirmed"), at(2, "end ok"), at(3, "step Later")),
      shown: { state: "warned", announcedEnd: "warn", note: "Not confirmed", step: null },
    },
    {
      name: "an end it cannot read",
      text: file(at(1, "end okay")),
      shown: { state: "unknown", announcedEnd: null },
    },
    {
      name: "links that are not web addresses, or carry a password",
      text: file(at(1, "link javascript:alert(1)"), at(2, "link https://me:secret@example.com/")),
      shown: { url: null },
    },
  ])("reads $name", ({ text, shown }) => {
    expect(rowOf(read(text))).toMatchObject(shown);
  });

  it("reads a file in parts as it reads it whole", () => {
    const text = file(at(1, "step Checks"), at(2, "step Tests"), at(3, "progress 1/2"));
    const cut = text.indexOf("\n", 90) + 1;
    expect(readAnnouncement(read(text.slice(0, cut)), text.slice(cut), NOW_MS)).toEqual(read(text));
  });

  it("closes a step with the next one, and the last with the end", () => {
    const { steps } = read(
      file(at(1, "step Checks"), at(2, "step Checks"), at(5, "step Tests"), at(9, "end ok")),
    );
    expect(steps).toEqual([
      { name: "Checks", startedAt: (START + 1) * 1_000, endedAt: (START + 5) * 1_000 },
      { name: "Tests", startedAt: (START + 5) * 1_000, endedAt: (START + 9) * 1_000 },
    ]);
  });
});

describe("the end of an action", () => {
  it.each<{
    readonly says: string;
    readonly fate: Fate;
    readonly state: ThreadAction["state"];
    readonly exitCode?: number;
    readonly note?: string;
  }>([
    { says: "end ok", fate: {}, state: "succeeded" },
    { says: "end ok", fate: { command: null }, state: "succeeded" },
    { says: "end ok", fate: { command: exited(0) }, state: "succeeded", exitCode: 0 },
    { says: "end ok", fate: { command: exited(1) }, state: "failed", exitCode: 1 },
    { says: "end ok", fate: { command: { kind: "failed" } }, state: "failed" },
    { says: "end ok", fate: { command: stopped }, state: "succeeded" },
    // The command's code answers for the tool above, which tells its own end.
    { says: "end ok", fate: { command: exited(1), parentId: "a0" }, state: "succeeded" },
    // Tools announce a warning, then exit with an error.
    {
      says: "end warn Held",
      fate: { command: exited(1) },
      state: "warned",
      exitCode: 1,
      note: "Held",
    },
    {
      says: "end warn Held",
      fate: { command: exited(0) },
      state: "warned",
      exitCode: 0,
      note: "Held",
    },
    {
      says: "end fail Red",
      fate: { command: exited(0) },
      state: "failed",
      exitCode: 0,
      note: "Red",
    },
    { says: "end maybe", fate: { command: exited(1) }, state: "failed", exitCode: 1 },
    { says: "step Merge", fate: { command: null }, state: "running" },
    {
      says: "step Merge",
      fate: { died: true, command: exited(0) },
      state: "finished",
      exitCode: 0,
    },
    { says: "step Merge", fate: { died: true, command: exited(2) }, state: "failed", exitCode: 2 },
    { says: "step Merge", fate: { died: true, command: stopped }, state: "stopped" },
    { says: "step Merge", fate: { died: true, command: lost }, state: "interrupted" },
    { says: "step Merge", fate: { died: true, command: null }, state: "interrupted" },
    { says: "step Merge", fate: { died: true }, state: "interrupted" },
    { says: "step Merge", fate: { died: true, relayed: true }, state: "relayed" },
    { says: "on-stop Merged", fate: {}, state: "running" },
    { says: "on-stop Merged", fate: { died: true }, state: "warned", note: "Merged" },
    {
      says: "on-stop Merged",
      fate: { died: true, command: exited(1) },
      state: "warned",
      exitCode: 1,
      note: "Merged",
    },
    {
      says: "on-stop Merged",
      fate: { died: true, command: stopped },
      state: "warned",
      note: "Merged",
    },
    { says: "on-stop Merged; on-stop", fate: { died: true }, state: "interrupted" },
    {
      says: "on-stop Merged; on-stop",
      fate: { died: true, command: exited(1) },
      state: "failed",
      exitCode: 1,
    },
  ])("$says, $fate: $state", ({ says, fate, state, exitCode, note }) => {
    const row = rowOf(read(file(...says.split("; ").map((line) => at(9, line)))), fate);
    expect(row).toMatchObject({ state, exitCode: exitCode ?? null, note: note ?? null });
    expect(row.endedAt === null).toBe(state === "running");
  });

  it.each<{ readonly end: CommandEnd | null; readonly state: ThreadAction["state"] }>([
    { end: null, state: "running" },
    { end: exited(0), state: "finished" },
    { end: exited(3), state: "failed" },
    { end: { kind: "failed" }, state: "failed" },
    { end: stopped, state: "stopped" },
    { end: lost, state: "unknown" },
  ])("a command that announced nothing, $end: $state", ({ end, state }) => {
    const row = commandRow({
      itemId: "item-1",
      title: null,
      startedAt: START * 1_000,
      newsAt: START * 1_000,
      end,
      endedAt: end === null ? null : NOW_MS,
    });
    expect(row).toMatchObject({ state, announced: false });
  });

  it("goes to the action that took over the process, unless that one is only nested in it", () => {
    const first = read(file(at(1, "step Build")));
    const next = read(file().replaceAll(String(START), String(START + 4)));
    const elsewhere = { ...next, pid: 4343 };
    const alive = { nested: false, processEnded: false };
    expect(isRelayedBy(first, next, alive)).toBe(true);
    expect(isRelayedBy(next, first, alive)).toBe(false);
    expect(isRelayedBy(first, elsewhere, alive)).toBe(false);
    expect(isRelayedBy(first, next, { nested: true, processEnded: false })).toBe(false);
    expect(isRelayedBy(first, next, { nested: true, processEnded: true })).toBe(true);
    expect(isRelayedBy(read(file(at(1, "end ok"))), next, alive)).toBe(false);
  });
});

describe("syncThreadActions", () => {
  it("keeps ten ended rows of the last day, a command never pushing out a failure", () => {
    const ended = (id: string, minute: number, row: Partial<ThreadAction> = {}): ThreadAction => ({
      ...commandRow({
        itemId: id,
        title: null,
        startedAt: START * 1_000,
        newsAt: START * 1_000,
        end: exited(0),
        endedAt: (START + minute * 60) * 1_000,
      }),
      ...row,
    });
    const commands = Array.from({ length: 12 }, (_, index) => ended(`c${index}`, 10 + index));
    const failed = ended("failed", 1, { state: "failed" });
    const announced = ended("announced", 2, { announced: true });
    const running = ended("running", 0, { state: "running", endedAt: null });
    const kept = syncThreadActions(
      [running, failed, announced],
      { actions: commands, removed: [] },
      NOW_MS,
    );
    expect(kept.map(({ id }) => id)).toEqual([
      "running",
      "failed",
      "announced",
      ...commands.slice(4).map(({ id }) => id),
    ]);
    const nextDay = NOW_MS + 24 * 60 * 60 * 1_000;
    expect(syncThreadActions(kept, { actions: [], removed: [] }, nextDay)).toEqual([running]);
  });
});
