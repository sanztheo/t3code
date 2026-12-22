import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/**
 * Each call appends one line, `<seconds> <verb> <text>`, to the action's own file. A call never
 * fails its caller: it exits 0 and prints nothing but the id of a new action.
 *
 * Stdout stays redirected until the program exits, because the `printf` of bash 3.2 keeps what a
 * full disk refused and writes it to whatever stdout is next.
 */
const PROGRAM = `#!/bin/sh
exec 2>/dev/null </dev/null
trap '' PIPE XFSZ
umask 077
PATH=/usr/bin:/bin\${PATH:+:$PATH}
LC_ALL=C
export PATH LC_ALL

log=\${0%/*}/log
now=$(date +%s)
nl='
'
clean() { printf '%s' "$1" | tr '\\000-\\037\\177' ' ' | cut -b "1-$2"; }
is_id() { case $1 in '' | *[!A-Za-z0-9]*) return 1 ;; esac; }
is_pid() { case $1 in '' | 0* | *[!0-9]* | ???????????*) return 1 ;; esac; }
# A cut line must not swallow the next one, so each starts on a line of its own.
line() { text="$text$nl$now $1 $(clean "$2" "\${3:-2000}")$nl"; }
add() ( exec >>"$1" && printf '%s' "$text" )

start() {
  name=$1 pid= parent=\${T3CODE_ACTION_PARENT:-}
  [ $# -eq 0 ] || shift
  while [ $# -gt 0 ]; do
    case $1 in
      --pid) pid=\${2:-} ;;
      --parent) parent=\${2:-} ;;
      *) shift; continue ;;
    esac
    shift
    [ $# -eq 0 ] || shift
  done
  if ! is_pid "$pid"; then
    pid=$PPID
    # \`$(action start ...)\` runs in a copy of the tool's shell that ends at once.
    for _ in 1 2 3 4; do
      up=$(ps -o ppid= -p "$pid" | tr -d ' ')
      is_pid "$up" && [ "$up" -gt 1 ] || break
      [ "$(ps -o args= -p "$pid")" = "$(ps -o args= -p "$up")" ] || break
      pid=$up
    done
  fi
  file=$(mktemp "$log/XXXXXXXXXX") || return
  text=
  line pid "$pid"
  line thread "\${T3CODE_THREAD_ID:-}" 4000
  [ -z "\${CODEX_TOOL_CALL_ID:-}" ] || line call "$CODEX_TOOL_CALL_ID" 4000
  ! is_id "$parent" || line parent "$parent"
  # Last, so a file without it is not complete yet.
  line name "$name"
  if add "$file"; then printf '%s\\n' "\${file##*/}"; else rm -f "$file"; fi
}

verb=\${1:-}
[ $# -eq 0 ] || shift
case $verb in
  start) start "$@" ;;
  step | progress | link | on-stop | end)
    exec >/dev/null
    id=\${1:-}
    if is_id "$id" && [ -f "$log/$id" ]; then
      shift
      text=
      line "$verb" "$*"
      add "$log/$id"
    fi
    ;;
esac
exit 0
`;

export interface ActionPaths {
  readonly program: string;
  /** One file per action, named by its id. */
  readonly log: string;
}

export const actionPaths = (stateDir: string, path: Path.Path): ActionPaths => {
  const root = path.join(stateDir, "actions");
  return { program: path.join(root, "action"), log: path.join(root, "log") };
};

/** Where an agent's tools find the program. Windows has no shell to run it. */
export const actionEnvironment = (
  stateDir: string,
  path: Path.Path,
  platform: NodeJS.Platform,
): Readonly<Record<string, string>> =>
  platform === "win32" ? {} : { T3CODE_ACTION: actionPaths(stateDir, path).program };

/** Writes the program where agents find it; a running shell never sees half of it. */
export const installActionProgram = Effect.fn("actions.installProgram")(function* (
  paths: ActionPaths,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.dirname(paths.program);
  yield* fileSystem.makeDirectory(paths.log, { recursive: true, mode: 0o700 });
  yield* Effect.forEach([root, paths.log], (directory) => fileSystem.chmod(directory, 0o700), {
    discard: true,
  });
  const draft = `${paths.program}.new`;
  yield* fileSystem.writeFileString(draft, PROGRAM, { mode: 0o700 });
  yield* fileSystem.chmod(draft, 0o700);
  yield* fileSystem.rename(draft, paths.program);
});
