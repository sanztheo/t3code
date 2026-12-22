import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProcessRunner from "../processRunner.ts";

const PROBE_TIMEOUT = "5 seconds";
const PROBE_MAX_BYTES = 4 * 1024 * 1024;
const TASK_OUTPUT = /\/tasks\/([\w-]+)\.output$/u;
const PROCESS_LINE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/u;

export interface ActionProcess {
  readonly parentPid: number;
  readonly startedAt: number;
}

/** What the system says about the processes that announce themselves. Nothing on Windows. */
export class ActionProcesses extends Context.Service<
  ActionProcesses,
  {
    /** Every live process, or null when the system does not tell. */
    readonly table: Effect.Effect<ReadonlyMap<number, ActionProcess> | null>;
    /** The Claude task whose output file each process prints to, for `pids` or every process. */
    readonly tasks: (pids?: ReadonlyArray<number>) => Effect.Effect<ReadonlyMap<number, string>>;
  }
>()("t3/actions/ActionProcesses") {}

/** Reads `ps -o pid=,ppid=,stat=,lstart=` in UTC. A zombie ended and only waits for its parent. */
const parseProcesses = (output: string): ReadonlyMap<number, ActionProcess> => {
  const processes = new Map<number, ActionProcess>();
  for (const line of output.split("\n")) {
    const [, pid, parentPid, stat = "", started] = PROCESS_LINE.exec(line) ?? [];
    const startedAt = Date.parse(`${started} UTC`);
    if (pid === undefined || stat.startsWith("Z") || Number.isNaN(startedAt)) continue;
    processes.set(Number(pid), { parentPid: Number(parentPid), startedAt });
  }
  return processes;
};

const parseLsof = (output: string): ReadonlyMap<number, string> => {
  const tasks = new Map<number, string>();
  let pid = 0;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    const taskId = line.startsWith("n") ? TASK_OUTPUT.exec(line)?.[1] : undefined;
    if (taskId !== undefined) tasks.set(pid, taskId);
  }
  return tasks;
};

const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const runner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;

  const lsof = (pids: ReadonlyArray<number> | undefined) => {
    const who = pids === undefined ? ["-u", String(process.getuid?.())] : ["-p", pids.join(",")];
    return runner
      .run({
        // macOS lsof closes every descriptor up to the limit Node raised.
        command: "/bin/sh",
        args: [
          "-c",
          'ulimit -n 256 2>/dev/null; PATH="$PATH:/usr/sbin" exec lsof "$@"',
          "lsof",
          "-nPwa",
          "-d1",
          ...who,
          "-Fpn",
        ],
        timeout: PROBE_TIMEOUT,
        maxOutputBytes: PROBE_MAX_BYTES,
      })
      .pipe(
        Effect.map(({ stdout }) => parseLsof(stdout)),
        Effect.orElseSucceed(() => new Map<number, string>()),
      );
  };

  const proc = Effect.fnUntraced(
    function* (pids: ReadonlyArray<number> | undefined) {
      const read =
        pids ??
        (yield* fileSystem.readDirectory("/proc"))
          .filter((name) => /^\d+$/u.test(name))
          .map((name) => Number(name));
      const found = yield* Effect.forEach(
        read,
        (pid) =>
          fileSystem.readLink(`/proc/${pid}/fd/1`).pipe(
            Effect.option,
            Effect.map((file) => {
              const taskId = TASK_OUTPUT.exec(Option.getOrElse(file, () => ""))?.[1];
              return taskId === undefined ? [] : [[pid, taskId] as const];
            }),
          ),
        { concurrency: 16 },
      );
      return new Map(found.flat());
    },
    Effect.orElseSucceed(() => new Map<number, string>()),
  );

  return ActionProcesses.of({
    table:
      platform === "win32"
        ? Effect.succeed(null)
        : runner
            .run({
              command: "ps",
              args: ["-axo", "pid=,ppid=,stat=,lstart="],
              env: { LC_ALL: "C", TZ: "UTC" },
              timeout: PROBE_TIMEOUT,
              maxOutputBytes: PROBE_MAX_BYTES,
            })
            .pipe(
              Effect.map(({ stdout }) => {
                const processes = parseProcesses(stdout);
                return processes.size === 0 ? null : processes;
              }),
              Effect.orElseSucceed(() => null),
              Effect.withSpan("ActionProcesses.table"),
            ),
    tasks: Effect.fn("ActionProcesses.tasks")(function* (pids) {
      if (platform === "win32" || pids?.length === 0) return new Map<number, string>();
      return yield* platform === "linux" ? proc(pids) : lsof(pids);
    }),
  });
});

export const layer = Layer.effect(ActionProcesses, make);
