import { CommandId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadAction } from "@t3tools/contracts/threadAction";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import {
  backgroundEnd,
  backgroundLaunch,
  ciRunIntents,
  printedRunIds,
} from "../ciRuns/ciRunDetector.ts";
import { readCommandOutput } from "../ciRuns/commandOutputFile.ts";
import * as ServerConfig from "../config.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ActionProcesses from "./ActionProcesses.ts";
import { actionPaths, installActionProgram } from "./actionProgram.ts";
import { announcedRow, type CommandEnd, commandRow } from "./actionState.ts";
import {
  ACTION_ID,
  type Announcement,
  isRelayedBy,
  NOTHING_ANNOUNCED,
  readAnnouncement,
} from "./announcement.ts";
import { readAnnouncementFile } from "./announcementFile.ts";
import { commandTitle } from "./commandTitle.ts";
import { saveIntervalMs } from "./threadActions.ts";

/** A command without an announcement is shown once it ran this long. */
const SHOWN_AFTER_MS = 60_000;
/** Between two looks at the processes and outputs of what still runs. */
const LOOK_INTERVAL_MS = 15_000;
/** Lets the lines of one step, or the start of several tools, come together. */
const SETTLE = "250 millis";
/** How long a tool that died waits for its command's exit code. */
const DEATH_GRACE_MS = 5_000;
/** How long a stopped tool may clean up and still count as stopped. */
const STOP_GRACE_MS = 5 * 60_000;
/** `date` drops the fraction of a second, and the clock may be set while a tool runs. */
const CLOCK_SLACK_MS = 2_000;
const LINK_LOOKS = 4;
const ANCESTORS_MAX = 20;
/** Every save sends the whole list, so a tool that starts actions in a loop must not fill it. */
const RUNNING_SHOWN_MAX = 50;
const RESTORED_FILES_MAX = 500;
const RESTORED_MS = 24 * 60 * 60 * 1_000;
const FILES_KEPT_MS = 7 * RESTORED_MS;
/** Longer than a run's address, which two reads may cut in half. */
const OUTPUT_OVERLAP_CHARS = 300;
const REMEMBERED_MAX = 4_000;

type CommandExecution = Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>;

/** A shell command of an agent, from its start to its end. */
interface AgentCommand {
  readonly itemId: TurnItemId;
  /** The thread that ran it, which may be a subagent's. */
  readonly threadId: ThreadId;
  readonly nativeId: string | null;
  readonly input: string;
  readonly title: string | null;
  readonly startedAt: number;
  /** From before this server started, when Stop and a restart look the same. */
  readonly restored: boolean;
  readonly runIds: Set<number>;
  newsAt: number;
  /** Where it writes once it goes on in the background. */
  output: { readonly file: string; readonly taskId: string; offset: number; kept: string } | null;
  lookAt: number;
  unlisted: number;
  /** A tool below it tells more than its own row would. */
  announced: boolean;
  /** A GitHub run of the thread tells how it goes. */
  showsRun: boolean;
  /** That run is not over yet. */
  runGoesOn: boolean;
  /** It ran long enough to have a row, which then stays until its end. */
  long: boolean;
  end: CommandEnd | null;
  endedAt: number | null;
}

interface AnnouncedAction {
  readonly id: string;
  /** The thread that lists it. */
  readonly threadId: ThreadId;
  readonly restored: boolean;
  /** Orders two starts of the same second. */
  readonly createdAt: number;
  parentId: string | null;
  said: Announcement;
  offset: number;
  command: AgentCommand | null;
  taskId: string | null;
  linkLooks: number;
  diedAt: number | null;
  /** When T3 Code noticed, which a restart separates from `diedAt`. */
  foundDeadAt: number;
  relayedAt: number | null;
  /** Saved with an end that only the tool itself can still change. */
  closed: boolean;
}

interface SavedRows {
  savedAt: number;
  readonly rows: Map<string, ThreadAction>;
}

const dropOldest = (entries: Map<string, unknown> | Set<string>) => {
  for (const key of entries.keys()) {
    if (entries.size <= REMEMBERED_MAX) return;
    entries.delete(key);
  }
};

const logFailure =
  (message: string, annotations: Record<string, unknown> = {}) =>
  (cause: Cause.Cause<unknown>): Effect.Effect<void> =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logWarning(message, { ...annotations, cause });

/** The runs a command names, in what it does or in what it printed. */
const namedRuns = (input: string, output: string): ReadonlyArray<number> => [
  ...printedRunIds(output),
  ...ciRunIntents({ input, output, ended: false, succeeded: false }).flatMap((intent) =>
    intent.kind === "commit" ? [] : [intent.runId],
  ),
];

const itemEnd = (item: CommandExecution, restored: boolean): CommandEnd => {
  if (item.exitCode !== undefined) return { kind: "exited", code: item.exitCode };
  if (item.status === "completed") {
    return item.outputIndicatesFailure === true ? { kind: "failed" } : { kind: "exited", code: 0 };
  }
  if (item.status === "failed") return { kind: "failed" };
  // Codex found the process gone. Its result may still come.
  if (item.status === "cancelled" && item.toolNonExecutionKind === undefined) {
    return { kind: "lost" };
  }
  return { kind: restored ? "lost" : "stopped" };
};

/**
 * Owns the rows of what agents run that lasts: tools that announce themselves in their file, and
 * commands that run for a minute.
 */
export class ActionWatchReactor extends Context.Service<
  ActionWatchReactor,
  { readonly start: () => Effect.Effect<void, never, Scope.Scope> }
>()("t3/actions/ActionWatchReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const commandOutput = yield* CommandOutputHub.CommandOutputHub;
  const processes = yield* ActionProcesses.ActionProcesses;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const paths = actionPaths((yield* ServerConfig.ServerConfig).stateDir, path);
  const announces = (yield* HostProcess.Platform) !== "win32";

  const commands = new Map<string, AgentCommand>();
  /** Commands that ended, which a late event must not start again. */
  const over = new Set<string>();
  /** Shown commands that ended without a result, which a late event may still bring. */
  const lost = new Set<string>();
  /** The command of each Claude task. */
  const taskItems = new Map<string, string>();
  /** Background tasks by provider thread. */
  const tasks = new Map<string, ReadonlySet<string>>();
  const actions = new Map<string, AnnouncedAction>();
  const saved = new Map<ThreadId, SavedRows>();
  const listThreads = new Map<string, ThreadId>();
  const changedFiles = new Set<string>();
  const poke = yield* Queue.sliding<void>(1);
  let processesAt = Number.NEGATIVE_INFINITY;
  /** Set when announcements may have been missed. */
  let rescan = false;

  const wake = Queue.offer(poke, undefined).pipe(Effect.asVoid);

  const install = announces
    ? installActionProgram(paths).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.catchCause(logFailure("installing the action program failed")),
      )
    : Effect.void;

  /** The conversation lists what its subagents run. */
  const listThreadOf = Effect.fnUntraced(function* (threadId: ThreadId) {
    const known = listThreads.get(threadId);
    if (known !== undefined) return known;
    const shell = yield* engine.getThreadShell(threadId);
    if (shell === null) return null;
    const listThreadId =
      shell.lineage.relationshipToParent === "subagent" ? shell.lineage.rootThreadId : threadId;
    listThreads.set(threadId, listThreadId);
    dropOldest(listThreads);
    return listThreadId;
  });

  const nameRuns = (command: AgentCommand, output: string) => {
    for (const runId of namedRuns(command.input, output)) command.runIds.add(runId);
  };

  const goOnInBackground = (
    command: AgentCommand,
    launch: NonNullable<ReturnType<typeof backgroundLaunch>>,
  ) => {
    command.output = { ...launch, offset: 0, kept: "" };
    // The provider lists the task by then.
    command.lookAt = command.startedAt + DEATH_GRACE_MS;
    taskItems.set(launch.taskId, command.itemId);
    dropOldest(taskItems);
  };

  /** Takes what an event says about a command, and tells whether anything changed. */
  const onCommand = (item: CommandExecution, restored = false): boolean => {
    if (item.input === "" || item.input === Orchestrator.WORKSPACE_PREPARATION_INPUT) return false;
    if (over.has(item.id)) return false;
    const active = isOrchestrationV2WorkActive(item.status);
    const launch = item.status === "completed" ? backgroundLaunch(item.output) : null;
    const late = !active && lost.delete(item.id);
    let command = commands.get(item.id);
    if (command === undefined) {
      if (!active && !restored && !late) return false;
      const startedAt = DateTime.toEpochMillis(item.startedAt ?? item.updatedAt);
      command = {
        itemId: item.id,
        threadId: item.threadId,
        nativeId: item.nativeItemRef?.nativeId ?? null,
        input: item.input,
        title: commandTitle(item),
        startedAt,
        restored,
        runIds: new Set(namedRuns(item.input, "")),
        newsAt: startedAt,
        output: null,
        lookAt: 0,
        unlisted: 0,
        announced: false,
        showsRun: false,
        runGoesOn: false,
        long: restored || late,
        end: null,
        endedAt: null,
      };
      commands.set(item.id, command);
    } else if (active) {
      return false;
    }
    if (active || command.output !== null) return true;
    if (command.end !== null && command.end.kind !== "lost") return true;
    if (launch !== null) {
      goOnInBackground(command, launch);
      return true;
    }
    nameRuns(command, item.output ?? "");
    command.end = itemEnd(item, command.restored);
    command.endedAt = DateTime.toEpochMillis(item.completedAt ?? item.updatedAt);
    return true;
  };

  const readOutput = (file: string, offset: number) =>
    readCommandOutput(file, offset).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.orElseSucceed(() => null),
    );

  /** Reads what a background command wrote, which also holds how it ended. */
  const lookAtOutput = Effect.fn("ActionWatchReactor.lookAtOutput")(function* (
    command: AgentCommand,
    output: NonNullable<AgentCommand["output"]>,
    now: number,
  ) {
    const shownAt = command.startedAt + SHOWN_AFTER_MS;
    command.lookAt =
      now < shownAt ? Math.min(shownAt, now + LOOK_INTERVAL_MS) : now + LOOK_INTERVAL_MS;
    const read = yield* readOutput(output.file, output.offset);
    if (read !== null && read.text !== "") {
      const text = output.kept + read.text;
      nameRuns(command, text);
      output.offset = read.offset;
      output.kept = text.slice(-OUTPUT_OVERLAP_CHARS);
    }
    command.newsAt = Math.min(now, Math.max(command.newsAt, read?.writtenAt ?? 0));
    const listed = [...tasks.values()].some((ids) => ids.has(output.taskId));
    const end = backgroundEnd(output.kept);
    if (listed && end === null) {
      command.unlisted = 0;
      return;
    }
    // Claude lists a task that ended until its turn does, and a tool can print the same words. Once
    // Claude no longer lists it, a process it left behind may still hold its output.
    if (listed || end === null) {
      const holders = yield* processes.tasks();
      if ([...holders.values()].includes(output.taskId)) return;
    }
    if (end === null && ++command.unlisted < 2) {
      command.lookAt = now + DEATH_GRACE_MS;
      return;
    }
    command.end =
      end === null
        ? { kind: "lost" }
        : end.code === null
          ? { kind: "stopped" }
          : { kind: "exited", code: end.code };
    command.endedAt = end === null && !command.restored ? now : command.newsAt;
  });

  /** Drops a parent T3 Code does not know, one of another thread, or one below its own child. */
  const knownParent = (action: AnnouncedAction): string | null => {
    const { parentId } = action.said;
    if (parentId === null || actions.get(parentId)?.threadId !== action.threadId) return null;
    const seen = new Set([action.id]);
    for (let id: string | null | undefined = parentId; id; id = actions.get(id)?.said.parentId) {
      if (seen.has(id)) return null;
      seen.add(id);
    }
    return parentId;
  };

  const readAction = Effect.fnUntraced(function* (id: string, now: number, restored = false) {
    const known = actions.get(id);
    const read = yield* readAnnouncementFile(path.join(paths.log, id), known?.offset ?? 0);
    if (read === null) return;
    if (known !== undefined) {
      known.said = readAnnouncement(known.said, read.text, now);
      known.offset = read.offset;
      return;
    }
    const said = readAnnouncement(NOTHING_ANNOUNCED, read.text, now);
    if (said.startedAt === null || said.threadId === null) return;
    const threadId = yield* listThreadOf(ThreadId.make(said.threadId));
    if (threadId === null) return;
    const action: AnnouncedAction = {
      id,
      threadId,
      restored,
      createdAt: read.createdAt,
      parentId: null,
      said,
      offset: read.offset,
      command: null,
      taskId: null,
      linkLooks: LINK_LOOKS,
      diedAt: null,
      foundDeadAt: 0,
      relayedAt: null,
      closed: false,
    };
    actions.set(id, action);
    dropOldest(actions);
  });

  const isAlive = (
    { said }: AnnouncedAction,
    table: ReadonlyMap<number, ActionProcesses.ActionProcess>,
  ) => {
    const process = table.get(said.pid ?? 0);
    // Numbers are used again: a process born after the announcement is another one.
    return process !== undefined && process.startedAt <= (said.startedAt ?? 0) + CLOCK_SLACK_MS;
  };

  /** The command a tool runs under, as far as T3 Code can tell without asking the system. */
  const commandOf = (action: AnnouncedAction): AgentCommand | null => {
    const parent = action.parentId === null ? undefined : actions.get(action.parentId);
    if (parent?.command) return parent.command;
    const { callId } = action.said;
    return callId === null
      ? (commands.get(taskItems.get(action.taskId ?? "") ?? "") ?? null)
      : ([...commands.values()].find(({ nativeId }) => nativeId === callId) ?? null);
  };

  /**
   * Claude gives each command an output file, which the command's shell prints to even when the tool
   * below it prints elsewhere. A tool that left its shell has no link left to find.
   */
  const findTask = Effect.fn("ActionWatchReactor.findTask")(function* (
    action: AnnouncedAction,
    table: ReadonlyMap<number, ActionProcesses.ActionProcess> | null,
  ) {
    if (table !== null && !isAlive(action, table)) return;
    const ancestors: Array<number> = [];
    let pid = action.said.pid ?? 0;
    while (pid > 1 && ancestors.length < ANCESTORS_MAX && !ancestors.includes(pid)) {
      ancestors.push(pid);
      pid = table?.get(pid)?.parentPid ?? 0;
    }
    const printsTo = yield* processes.tasks(ancestors);
    action.taskId = ancestors.map((id) => printsTo.get(id)).find((id) => id !== undefined) ?? null;
  });

  /** Links a tool to its command. A link that cannot be shown leaves two rows, never none. */
  const link = Effect.fnUntraced(function* (
    action: AnnouncedAction,
    table: Effect.Effect<ReadonlyMap<number, ActionProcesses.ActionProcess> | null>,
  ) {
    let command = commandOf(action);
    if (command === null && action.said.callId === null && action.taskId === null) {
      yield* findTask(action, yield* table);
      if (action.taskId === null) action.linkLooks = 1;
      command = commandOf(action);
    }
    action.linkLooks--;
    if (command === null) return;
    action.command = command;
    action.linkLooks = 0;
    command.announced = true;
  });

  const isBelow = (action: AnnouncedAction, ancestorId: string) => {
    let id = action.parentId;
    for (let depth = 0; id !== null && depth < ANCESTORS_MAX; depth++) {
      if (id === ancestorId) return true;
      id = actions.get(id)?.parentId ?? null;
    }
    return false;
  };

  /** Whether T3 Code still has to look at the tool itself. */
  const isLive = (action: AnnouncedAction) =>
    !action.closed &&
    action.said.end === null &&
    action.diedAt === null &&
    action.relayedAt === null;

  /** A tool ends with its command, unless Stop leaves it to clean up. */
  const endsSoon = ({ command }: AnnouncedAction, now: number) =>
    command !== null &&
    command.end !== null &&
    (command.end.kind !== "stopped" || now < (command.endedAt ?? 0) + DEATH_GRACE_MS);

  const lookAtProcesses = Effect.fn("ActionWatchReactor.lookAtProcesses")(function* (now: number) {
    let tableAt = now;
    const table = yield* Effect.cached(
      Effect.suspend(() => {
        processesAt = now;
        return Effect.tap(Clock.currentTimeMillis, (at) =>
          Effect.sync(() => {
            tableAt = at;
          }),
        ).pipe(Effect.andThen(processes.table));
      }),
    );
    for (const action of actions.values()) {
      if (!action.closed && action.command === null && action.linkLooks > 0) {
        yield* link(action, table);
      }
    }
    const live = [...actions.values()].filter(isLive);
    const due =
      live.some((action) => endsSoon(action, now)) ||
      processesAt === now ||
      now >= processesAt + LOOK_INTERVAL_MS;
    if (live.length === 0 || !due) return;
    const running = yield* table;
    for (const action of live) {
      // Its start is cut to the second, and it may be younger than the table.
      if ((action.said.startedAt ?? 0) + 1_000 > tableAt) continue;
      const alive =
        running === null
          ? action.command === null || action.command.end === null
          : isAlive(action, running);
      if (alive) {
        const { command } = action;
        const cleansUp =
          command?.end?.kind === "stopped" && now < (command.endedAt ?? 0) + STOP_GRACE_MS;
        // The command only launched it, so its exit code says nothing about the tool.
        if (command?.end && !cleansUp) action.command = null;
        continue;
      }
      // Its last words may have come after the last read.
      yield* readAction(action.id, now);
      if (action.said.end !== null) continue;
      action.diedAt = action.restored ? action.said.newsAt : now;
      action.foundDeadAt = now;
      if (action.command?.output && action.command.end === null) {
        action.command.lookAt = Math.min(action.command.lookAt, now + 1_000);
      }
    }
  });

  const findRelays = () => {
    const all = [...actions.values()];
    for (const action of all) {
      if (action.closed || action.relayedAt !== null) continue;
      const next = all.find(
        (other) =>
          other.createdAt > action.createdAt &&
          isRelayedBy(action.said, other.said, {
            nested: isBelow(other, action.id),
            processEnded: action.diedAt !== null,
          }),
      );
      if (next !== undefined) action.relayedAt = next.said.startedAt;
    }
  };

  /** A tool that just died waits for the exit code its command is about to give. */
  const awaitsCode = (action: AnnouncedAction, now: number) =>
    action.said.end === null &&
    action.relayedAt === null &&
    action.diedAt !== null &&
    action.command?.end === null &&
    now < action.foundDeadAt + DEATH_GRACE_MS;

  /** The end T3 Code shows can no longer change. */
  const isFinal = (action: AnnouncedAction, now: number) =>
    action.said.end === null
      ? (action.diedAt !== null || action.relayedAt !== null) && !awaitsCode(action, now)
      : action.parentId !== null ||
        (action.command === null ? action.linkLooks === 0 : action.command.end !== null);

  /** The exit code is the last tool's: the command went on after the ones before it. */
  const ranBeforeAnother = ({ command, createdAt }: AnnouncedAction) =>
    command !== null &&
    [...actions.values()].some(
      (other) =>
        other.command === command && other.parentId === null && other.createdAt > createdAt,
    );

  const actionRow = (action: AnnouncedAction, now: number): ThreadAction =>
    announcedRow({
      ...action,
      command: action.said.end !== null && ranBeforeAnother(action) ? null : action.command,
      diedAt: awaitsCode(action, now) ? null : action.diedAt,
    });

  const hasFailed = ({ end }: AgentCommand) =>
    end?.kind === "failed" || (end?.kind === "exited" && end.code !== 0);

  /**
   * Whether a GitHub run of the thread says all there is to say about the command: it does while
   * it goes on, then until the command outlasts it or fails though the run succeeded.
   */
  const checkShownRun = Effect.fnUntraced(function* (
    command: AgentCommand,
    listThreadId: ThreadId,
    now: number,
  ) {
    if (command.runIds.size === 0) return false;
    const runs = ((yield* engine.getThreadShell(listThreadId))?.ciRuns ?? []).filter(({ runId }) =>
      command.runIds.has(runId),
    );
    command.runGoesOn = runs.some(
      ({ status }) => status !== "completed" && status !== "unreadable",
    );
    if (command.runGoesOn) command.showsRun = true;
    // The thread keeps a few finished runs only.
    if (command.runGoesOn || runs.length === 0) return command.showsRun;
    const runsEndedAt = Math.max(
      ...runs.map(({ addedAt, completedAt }) => Date.parse(completedAt ?? addedAt)),
    );
    const failedAlone =
      hasFailed(command) && runs.every(({ conclusion }) => conclusion === "success");
    command.showsRun = (command.endedAt ?? now) < runsEndedAt + (failedAlone ? 0 : SHOWN_AFTER_MS);
    return command.showsRun;
  });

  const isLong = (command: AgentCommand, now: number) => {
    command.long ||= (command.endedAt ?? now) - command.startedAt >= SHOWN_AFTER_MS;
    return command.long;
  };

  /** Its row stays hidden, and an event tells its end. */
  const isWaitingForRun = (command: AgentCommand) => command.showsRun && command.output === null;

  const lookAtForeground = Effect.fnUntraced(function* (command: AgentCommand, now: number) {
    const first = command.lookAt === 0;
    command.lookAt = now + LOOK_INTERVAL_MS;
    const target = { threadId: command.threadId, itemId: command.itemId };
    command.newsAt = Math.max(command.newsAt, (yield* commandOutput.lastOutputAt(target)) ?? 0);
    if (!first && !command.restored) return;
    const item = yield* projections.getTurnItem(target);
    if (item?.type !== "command_execution") {
      command.end = { kind: "lost" };
      command.endedAt = command.newsAt;
    } else if (isOrchestrationV2WorkActive(item.status)) {
      const live = yield* commandOutput.withLiveOutput(item);
      if (live.type === "command_execution") nameRuns(command, live.output ?? "");
    } else {
      onCommand(item);
    }
  });

  const lookAtCommands = Effect.fnUntraced(function* (now: number) {
    for (const command of commands.values()) {
      if (command.end !== null || now < command.lookAt || isWaitingForRun(command)) continue;
      if (command.output !== null) yield* lookAtOutput(command, command.output, now);
      else if (isLong(command, now)) yield* lookAtForeground(command, now);
    }
  });

  const save = Effect.fn("ActionWatchReactor.save")(function* (
    threadId: ThreadId,
    changes: {
      readonly actions: ReadonlyArray<ThreadAction>;
      readonly removed: ReadonlyArray<string>;
    },
  ) {
    yield* engine.dispatch({
      type: "thread.actions.sync",
      commandId: CommandId.make(
        `server:actions-sync:${threadId}:${yield* random.uuidV4().pipe(Effect.orDie)}`,
      ),
      threadId,
      actions: [...changes.actions],
      removed: [...changes.removed],
    });
  });

  /** Saves the rows that changed, and returns the threads that have to wait, with their time. */
  const saveRows = Effect.fnUntraced(function* (
    rows: ReadonlyMap<ThreadId, ReadonlyArray<ThreadAction>>,
    now: number,
  ) {
    const waiting = new Map<ThreadId, number>();
    for (const threadId of new Set([...rows.keys(), ...saved.keys()])) {
      const before: SavedRows = saved.get(threadId) ?? {
        savedAt: Number.NEGATIVE_INFINITY,
        rows: new Map(),
      };
      const wanted = rows.get(threadId) ?? [];
      const ids = new Set(wanted.map(({ id }) => id));
      const intervals = wanted.flatMap((row) => saveIntervalMs(before.rows.get(row.id), row) ?? []);
      const removed = [...before.rows.values()].flatMap(({ id, state }) =>
        state === "running" && !ids.has(id) ? [id] : [],
      );
      if (removed.length > 0) intervals.push(0);
      if (intervals.length === 0) continue;
      const due = before.savedAt + Math.min(...intervals);
      if (now < due) {
        waiting.set(threadId, due);
        continue;
      }
      const changed = wanted.filter((row) => saveIntervalMs(before.rows.get(row.id), row) !== null);
      const done = yield* save(threadId, { actions: changed, removed }).pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          logFailure("saving a thread's actions failed", { threadId })(cause).pipe(
            Effect.as(false),
          ),
        ),
      );
      saved.set(threadId, before);
      before.savedAt = now;
      if (!done) {
        const shell = yield* engine.getThreadShell(threadId);
        if (shell !== null && shell.deletedAt === null) {
          waiting.set(threadId, now + LOOK_INTERVAL_MS);
          continue;
        }
      }
      for (const id of removed) before.rows.delete(id);
      for (const row of changed) before.rows.set(row.id, row);
    }
    return waiting;
  });

  /** Forgets what ended once its last row is saved. */
  const forget = (
    waiting: ReadonlyMap<ThreadId, number>,
    ended: {
      readonly commands: ReadonlyMap<AgentCommand, CommandEnd>;
      readonly actions: ReadonlyArray<AnnouncedAction>;
    },
  ) => {
    for (const [command, end] of ended.commands) {
      // Its result came while the row that lacked it was being saved.
      if (command.end !== end) continue;
      const listThreadId = listThreads.get(command.threadId);
      if (listThreadId !== undefined && waiting.has(listThreadId)) continue;
      commands.delete(command.itemId);
      const mayTell = end.kind === "lost" && command.long && !command.announced;
      const ids = mayTell ? lost : over;
      ids.add(command.itemId);
      dropOldest(ids);
    }
    for (const action of ended.actions) {
      if (waiting.has(action.threadId)) continue;
      action.closed = true;
      action.command = null;
    }
    for (const [threadId, { rows }] of saved) {
      if (waiting.has(threadId)) continue;
      for (const [id, { state }] of rows) {
        const open = commands.has(id) || actions.get(id)?.closed === false;
        if (state !== "running" && !open) rows.delete(id);
      }
      if (rows.size === 0) saved.delete(threadId);
    }
  };

  const nextLook = (waiting: ReadonlyMap<ThreadId, number>, now: number): number => {
    const due = [...waiting.values()];
    for (const command of commands.values()) {
      if (command.end !== null || isWaitingForRun(command)) {
        if (command.showsRun) due.push(now + LOOK_INTERVAL_MS);
        continue;
      }
      const shownAt = command.startedAt + SHOWN_AFTER_MS;
      due.push(command.output === null ? Math.max(command.lookAt, shownAt) : command.lookAt);
    }
    for (const action of actions.values()) {
      if (action.closed) continue;
      if (action.command === null && action.linkLooks > 0) due.push(now + 1_000);
      if (isLive(action)) {
        due.push(endsSoon(action, now) ? now + 1_000 : processesAt + LOOK_INTERVAL_MS);
      }
      if (awaitsCode(action, now)) due.push(action.foundDeadAt + DEATH_GRACE_MS);
    }
    return Math.max(now + 100, Math.min(...due));
  };

  /** Reads the recent announcements again, and deletes the old ones. */
  const scan = Effect.fn("ActionWatchReactor.scan")(function* (now: number) {
    const files = yield* fileSystem.readDirectory(paths.log).pipe(
      Effect.flatMap((names) =>
        Effect.forEach(
          names.filter((name) => ACTION_ID.test(name)),
          (id) =>
            fileSystem.stat(path.join(paths.log, id)).pipe(
              Effect.map(({ mtime }) => ({
                id,
                writtenAt: Option.getOrUndefined(mtime)?.getTime() ?? now,
              })),
              Effect.option,
            ),
          { concurrency: 16 },
        ),
      ),
      Effect.map((found) => found.flatMap((file) => Option.toArray(file))),
      Effect.orElseSucceed(() => []),
    );
    const recent = files
      .filter(({ id, writtenAt }) => !actions.has(id) && now - writtenAt < RESTORED_MS)
      .toSorted((left, right) => left.writtenAt - right.writtenAt)
      .slice(-RESTORED_FILES_MAX);
    for (const { id } of recent) {
      yield* readAction(id, now, true);
      const action = actions.get(id);
      if (action === undefined) continue;
      const shell = yield* engine.getThreadShell(action.threadId);
      const row = shell?.actions?.find((candidate) => candidate.id === id);
      // The command's exit code is gone by now, so an end already shown is worth more.
      if (row !== undefined && row.state !== "running") action.closed = true;
    }
    yield* Effect.forEach(
      files.filter(({ writtenAt }) => now - writtenAt >= FILES_KEPT_MS),
      ({ id }) => fileSystem.remove(path.join(paths.log, id)).pipe(Effect.ignore),
      { discard: true },
    );
  });

  /** Looks at everything that changed or still runs, and returns when to look again. */
  const pass = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (rescan) {
      rescan = false;
      yield* scan(now);
    }
    const changed = [...changedFiles];
    changedFiles.clear();
    for (const id of changed) {
      const action = actions.get(id);
      const ended = action?.said.end;
      yield* readAction(id, now);
      // T3 Code took a tool for dead that then told its own end.
      if (ended === null && action?.said.end) action.closed = false;
    }
    for (const action of actions.values()) {
      if (!action.closed && action.parentId === null) action.parentId = knownParent(action);
    }
    yield* lookAtCommands(now);
    yield* lookAtProcesses(now);
    findRelays();

    const rows = new Map<ThreadId, Array<ThreadAction>>();
    const add = (threadId: ThreadId, row: ThreadAction) =>
      rows.set(threadId, [...(rows.get(threadId) ?? []), row]);
    // An event can end a command while its row is being saved, which is for the next pass to tell.
    const endedActions = [...actions.values()].filter(
      (action) => !action.closed && isFinal(action, now),
    );
    for (const action of actions.values()) {
      if (!action.closed) add(action.threadId, actionRow(action, now));
    }
    const endedCommands = new Map<AgentCommand, CommandEnd>();
    for (const command of commands.values()) {
      const listThreadId =
        command.announced || !isLong(command, now) ? null : yield* listThreadOf(command.threadId);
      const showsRun = listThreadId !== null && (yield* checkShownRun(command, listThreadId, now));
      if (listThreadId !== null && !showsRun) add(listThreadId, commandRow(command));
      // The run it failed beside may have succeeded without T3 Code knowing yet.
      const awaitsRun = showsRun && command.runGoesOn && hasFailed(command);
      if (command.end !== null && !awaitsRun) endedCommands.set(command, command.end);
    }
    for (const [threadId, all] of rows) {
      const running = all.filter(({ state }) => state === "running");
      if (running.length <= RUNNING_SHOWN_MAX) continue;
      const hidden = new Set(running.slice(0, -RUNNING_SHOWN_MAX));
      rows.set(
        threadId,
        all.filter((row) => !hidden.has(row)),
      );
    }
    const waiting = yield* saveRows(rows, now);
    forget(waiting, { commands: endedCommands, actions: endedActions });
    return nextLook(waiting, now);
  }).pipe(
    Effect.catchCause((cause) =>
      logFailure("following an agent's actions failed")(cause).pipe(
        Effect.andThen(Clock.currentTimeMillis),
        Effect.map((now) => now + LOOK_INTERVAL_MS),
      ),
    ),
    Effect.withSpan("ActionWatchReactor.pass"),
  );

  /** Takes up the rows that ran when the server stopped. */
  const restore = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* scan(now);
    for (const threadId of yield* projections.getThreadIdsWithRunningActions) {
      const running = (yield* engine.getThreadShell(threadId))?.actions?.filter(
        ({ state }) => state === "running",
      );
      if (running === undefined || running.length === 0) continue;
      saved.set(threadId, {
        savedAt: Number.NEGATIVE_INFINITY,
        rows: new Map(running.map((row) => [row.id, row])),
      });
      const lost: Array<ThreadAction> = [];
      for (const row of running) {
        if (row.announced) {
          if (!actions.has(row.id)) yield* readAction(row.id, now, true);
        } else {
          const item = yield* projections.getTurnItemById(TurnItemId.make(row.id));
          if (item?.type === "command_execution") onCommand(item, true);
        }
        if (actions.has(row.id) || commands.has(row.id)) continue;
        lost.push({ ...row, state: "unknown", endedAt: row.updatedAt });
      }
      if (lost.length === 0) continue;
      yield* save(threadId, { actions: lost, removed: [] });
      for (const { id } of lost) saved.get(threadId)?.rows.delete(id);
    }
  }).pipe(
    Effect.catchCause(logFailure("reading the actions that ran before failed")),
    Effect.withSpan("ActionWatchReactor.restore"),
  );

  const watchFiles = fileSystem
    .watch(paths.log, {
      onReady: () => {
        rescan = true;
        Queue.offerUnsafe(poke, undefined);
      },
    })
    .pipe(
      Stream.runForEach((event) => {
        const id = path.basename(event.path);
        if (!ACTION_ID.test(id)) return Effect.void;
        changedFiles.add(id);
        return wake;
      }),
      Effect.catchCause(logFailure("watching what tools announce failed")),
      Effect.andThen(Effect.sleep("1 minute")),
      Effect.andThen(install),
      Effect.forever,
    );

  const start: ActionWatchReactor["Service"]["start"] = Effect.fn("ActionWatchReactor.start")(
    function* () {
      yield* install;
      yield* forkParked(
        Stream.runForEach(engine.streamReactorEvents("withTurnItems"), (event) => {
          if (event.type === "turn-item.updated") {
            return event.payload.type === "command_execution" && onCommand(event.payload)
              ? wake
              : Effect.void;
          }
          if (event.type !== "provider-thread.updated") return Effect.void;
          const { id, pendingBackgroundTasks = [] } = event.payload;
          const before = tasks.get(id);
          const listed = new Set(pendingBackgroundTasks.map(({ taskId }) => taskId));
          if (listed.size === 0) tasks.delete(id);
          else tasks.set(id, listed);
          let ended = false;
          for (const command of commands.values()) {
            const taskId = command.output?.taskId;
            if (taskId === undefined || !before?.has(taskId) || listed.has(taskId)) continue;
            command.lookAt = 0;
            ended = true;
          }
          return ended ? wake : Effect.void;
        }).pipe(Effect.catchCause(logFailure("the actions event stream failed"))),
      );
      yield* forkParked(
        Stream.runForEach(commandOutput.commandTasks, ({ itemId, taskId }) => {
          taskItems.set(taskId, itemId);
          dropOldest(taskItems);
          return Effect.void;
        }),
      );
      yield* forkParked(
        Stream.runForEach(commandOutput.ciRunOutput, ({ itemId, chunk }) => {
          const command = commands.get(itemId);
          if (command === undefined) return Effect.void;
          nameRuns(command, chunk);
          return Effect.void;
        }),
      );
      if (announces) yield* forkParked(watchFiles);
      yield* forkParked(
        Effect.gen(function* () {
          yield* restore;
          let due = yield* pass;
          for (;;) {
            const wait = due - (yield* Clock.currentTimeMillis);
            yield* Number.isFinite(wait)
              ? Queue.take(poke).pipe(Effect.timeoutOption(Math.max(0, wait)))
              : Queue.take(poke);
            yield* Effect.sleep(SETTLE);
            due = yield* pass;
          }
        }),
      );
    },
  );

  return ActionWatchReactor.of({ start });
});

export const layer = Layer.effect(ActionWatchReactor, make);
