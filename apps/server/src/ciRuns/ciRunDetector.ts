import { shellCode, shellScript, shellSegments } from "../orchestration-v2/shellCommands.ts";

export interface CiRepository {
  readonly host: string;
  readonly repository: string;
}

/**
 * What a shell command says about CI runs. `cwd` is relative to the folder the command started in,
 * and `repository` is null where only that checkout can tell.
 */
export type CiRunIntent = {
  readonly cwd: string;
  readonly repository: CiRepository | null;
} & (
  | { readonly kind: "run" | "rerun"; readonly runId: number }
  /** The command printed the run's address, `listed` when it asked GitHub for anyone's runs. */
  | { readonly kind: "printed"; readonly runId: number; readonly listed: boolean }
  /** The runs a push or a new pull request starts on a commit. */
  | { readonly kind: "commit"; readonly rev: string }
);

/** More printed runs than this is a listing, of which the newest count. */
const PRINTED_RUNS_MAX = 6;

const MENTIONS_CI = /\bgh\b|\bgit\b[\s\S]*\bpush\b/u;
const WORD_PIECE = /"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|\\([\s\S])|([\s()]+)|([^\s"'\\()]+)/gu;
const LEADING_WORD =
  /^(?:[!{]|if|then|else|elif|do|while|until|time|nohup|env|exec|command|\w+=.*)$/su;
const RUN_URL = /https:\/\/([^/\s"'<>]+)\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)/gu;
const PULL_REQUEST_URL = /https:\/\/([^/\s"'<>]+)\/([\w.-]+\/[\w.-]+)\/pull\/\d+/u;
/** `gh run watch` heads its report with `* <title> · <run id>`. */
const RUN_HEADER = /^\S+ .+ · (\d{5,})\s*$/gmu;
const PUSHED_REF =
  /^\s*[+*]?\s*(?:[0-9a-f]{7,40}\.{2,3}([0-9a-f]{7,40})|\[new branch\])\s+(\S+)\s+->\s+\S+/u;
const FLAGS_WITH_VALUE = new Set(
  "-R --repo -i --interval -j --job -a --attempt -q --jq -t --template --json".split(" "),
);
const GH_LISTS =
  /^(?:run list|pr (?:checks|view|list|status)|(?:api|search|issue|release|repo)\b)/u;
/** What Claude answers for a command it moves to the background, after what it printed so far. */
const BACKGROUND_LAUNCH =
  /^Command [^\n]*\bOutput is being written to: ([^\n]+?[\\/]tasks[\\/]([\w-]+)\.output)\b/mu;
/** How Claude ends the output file of a background command. */
const BACKGROUND_END = /\[(?:exited with code (-?\d+)|killed)\]\s*$/u;

/** The number that ends an unfinished output may still grow. */
const withoutCutNumber = (output: string) => output.replace(/(?<!\d)\d+$/u, "");

const isGitHubHost = (host: string) => host === "github.com" || host.endsWith(".ghe.com");

function shellWords(segment: string): ReadonlyArray<string> {
  const words: Array<string> = [];
  let word: string | undefined;
  for (const [, double, single, escaped, space, bare] of segment.matchAll(WORD_PIECE)) {
    if (space !== undefined) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else {
      word = (word ?? "") + (double ?? single ?? escaped ?? bare ?? "");
    }
  }
  if (word !== undefined) words.push(word);
  const end = words.indexOf("&");
  return end === -1 ? words : words.slice(0, end);
}

interface SimpleCommand {
  readonly words: ReadonlyArray<string>;
  /** Null after a `cd` whose target only the shell knows. */
  readonly cwd: string | null;
}

const isLiteralPath = (path: string) => path !== "-" && !/^~|[$`*?]/u.test(path);

const joinPath = (cwd: string | null, path: string) =>
  !isLiteralPath(path) || (cwd === null && !path.startsWith("/"))
    ? null
    : path.startsWith("/") || cwd === ""
      ? path
      : `${cwd}/${path}`;

export function simpleCommands(script: string): ReadonlyArray<SimpleCommand> {
  const commands: Array<SimpleCommand> = [];
  const numbers = new Map<string, string>();
  const outer: Array<string | null> = [];
  let cwd: string | null = "";
  for (const segment of shellSegments(script)) {
    const code = shellCode(segment);
    const leading = /^[\s(]*/u.exec(code)?.[0].length ?? 0;
    for (const char of code.slice(0, leading)) if (char === "(") outer.push(cwd);
    let words = shellWords(segment).map(
      (word) => numbers.get(/^\$\{?(\w+)\}?$/u.exec(word)?.[1] ?? "") ?? word,
    );
    while (words[0] !== undefined) {
      const [, name, value] = /^(\w+)=(\d+)$/u.exec(words[0]) ?? [];
      if (name !== undefined && value !== undefined) numbers.set(name, value);
      if (LEADING_WORD.test(words[0])) words = words.slice(1);
      else if (words[0] === "timeout") {
        words = words.slice(words.findIndex((word, at) => at > 0 && /^\d/u.test(word)) + 1 || 1);
      } else break;
    }
    if (words[0] === "cd") cwd = words[1] === undefined ? null : joinPath(cwd, words[1]);
    else if (words[0] === "pushd" || words[0] === "popd") cwd = null;
    else if (words.length > 0) commands.push({ words, cwd });
    for (const char of code.slice(leading)) {
      if (char === "(") outer.push(cwd);
      else if (char === ")" && outer.length > 0) cwd = outer.pop() ?? null;
    }
  }
  return commands;
}

function repositoryNamed(value: string | undefined): CiRepository | null {
  const parts =
    value
      ?.replace(/^https:\/\//u, "")
      .replace(/\.git$/u, "")
      .split("/") ?? [];
  if (parts.some((part) => !/^[\w.-]+$/u.test(part))) return null;
  const [name, owner, host = "github.com"] = parts.toReversed();
  return name && owner && parts.length <= 3
    ? { host: host.toLowerCase(), repository: `${owner}/${name}` }
    : null;
}

/** The repository a remote URL names, or null for an SSH alias only the checkout can resolve. */
function repositoryOfRemote(remote: string): CiRepository | null {
  const [, host, path] =
    /^(?:https?|ssh):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/u.exec(remote) ??
    /^(?:[^@/:]+@)?([^/:]+):(.+)$/u.exec(remote) ??
    [];
  return host?.includes(".") && path !== undefined
    ? repositoryNamed(`${host}/${path.replace(/\/$/u, "")}`)
    : null;
}

function ghCommand({ words, cwd }: SimpleCommand) {
  let repo: string | undefined;
  const args: Array<string> = [];
  const flags = new Set<string>();
  for (let index = 1; index < words.length; index++) {
    const word = words[index]!;
    if (!word.startsWith("-")) {
      args.push(word);
      continue;
    }
    const [flag = word, inline] = word.split(/=(.*)/su);
    flags.add(flag);
    const value = FLAGS_WITH_VALUE.has(flag) ? (inline ?? words[++index]) : inline;
    if (flag === "-R" || flag === "--repo") repo = value;
  }
  return {
    cwd,
    verb: args.slice(0, 2).join(" "),
    id: args.find((arg, index) => index >= 2 && /^\d+$/u.test(arg)),
    flags,
    // A repository named by a variable is unknown, not the checkout's.
    known: repo === undefined ? cwd !== null : repositoryNamed(repo) !== null,
    repository: repositoryNamed(repo),
  };
}

function gitPush({ words, cwd: base }: SimpleCommand) {
  let cwd = base;
  let index = 1;
  for (; words[index]?.startsWith("-"); index++) {
    if (words[index] === "-C") cwd = joinPath(cwd, words[++index] ?? "$");
    else if (words[index] === "-c") index++;
  }
  if (words[index] !== "push") return null;
  const args = words.slice(index + 1).filter((word) => !/^\d*[<>]/u.test(word));
  if (args.some((arg) => /^(?:-d|--delete|-n|--dry-run|--mirror)$/u.test(arg))) return null;
  const refspec = args.filter((arg) => !arg.startsWith("-"))[1];
  const source = refspec?.replace(/^\+/u, "").split(":")[0];
  return { cwd, rev: source === undefined || source === "" ? "HEAD" : source };
}

/** What each push in the output reached, in order: one block per `To <remote>` line. */
function pushedBlocks(output: string) {
  const blocks: Array<{ readonly remote: string | null; readonly revs: Array<string> }> = [];
  for (const line of output.split("\n")) {
    const remote = /^To (\S+)\s*$/u.exec(line)?.[1];
    if (remote !== undefined) blocks.push({ remote, revs: [] });
    const [pushed, sha, source] = PUSHED_REF.exec(line) ?? [];
    if (pushed === undefined || source === undefined) continue;
    if (blocks.length === 0) blocks.push({ remote: null, revs: [] });
    blocks.at(-1)!.revs.push(sha ?? source);
  }
  return blocks;
}

function pushIntents(
  pushes: ReadonlyArray<NonNullable<ReturnType<typeof gitPush>>>,
  output: string,
  succeeded: boolean,
): ReadonlyArray<CiRunIntent> {
  const blocks = pushedBlocks(output);
  if (blocks.some(({ revs }) => revs.length > 0)) {
    // Blocks that cannot be matched to their pushes leave the checkout of each unknown.
    if (pushes.length !== 1 && pushes.length !== blocks.length) return [];
    return blocks.flatMap(({ remote, revs }, index) => {
      const cwd = (pushes.length === 1 ? pushes[0] : pushes[index])?.cwd ?? null;
      return cwd === null
        ? []
        : revs.map((rev) => ({
            kind: "commit" as const,
            cwd,
            repository: remote === null ? null : repositoryOfRemote(remote),
            rev,
          }));
    });
  }
  if (!succeeded || /Everything up-to-date|\[(?:remote )?rejected\]|\[deleted\]/u.test(output)) {
    return [];
  }
  return pushes.flatMap(({ cwd, rev }) =>
    cwd === null || /[$`]/u.test(rev) ? [] : [{ kind: "commit", cwd, repository: null, rev }],
  );
}

function printedRuns(
  commands: ReadonlyArray<SimpleCommand>,
  gh: ReadonlyArray<ReturnType<typeof ghCommand>>,
  loops: boolean,
  output: string,
): ReadonlyArray<Extract<CiRunIntent, { readonly kind: "printed" }>> {
  const dispatches = gh.some(({ verb }) => verb === "workflow run");
  const listed =
    gh.some(({ verb, flags }) => GH_LISTS.test(verb) && !flags.has("--watch")) ||
    commands.some(({ words }) => words[0] === "curl");
  // It polls a repository, where anyone's run can start in the meantime.
  if (listed && loops && !dispatches) return [];
  const printed = new Map<string, Extract<CiRunIntent, { readonly kind: "printed" }>>();
  for (const [, host = "", repository = "", id = ""] of output.matchAll(RUN_URL)) {
    if (!isGitHubHost(host) && gh.length === 0) continue;
    printed.set(id, {
      kind: "printed",
      runId: Number(id),
      listed,
      cwd: "",
      repository: { host: host.toLowerCase(), repository },
    });
  }
  return printed.size <= PRINTED_RUNS_MAX
    ? [...printed.values()]
    : [...printed.values()]
        .toSorted((left, right) => right.runId - left.runId)
        .slice(0, PRINTED_RUNS_MAX)
        .map((run) => ({ ...run, listed: true }));
}

/**
 * The CI runs a shell command waits for, starts or prints. Runs whose repository it leaves unclear
 * are left out.
 */
export function ciRunIntents(command: {
  readonly input: string;
  /** What it printed so far, or a part of it while it still runs. */
  readonly output: string;
  readonly ended: boolean;
  readonly succeeded: boolean;
}): ReadonlyArray<CiRunIntent> {
  const { input, ended, succeeded } = command;
  const output = ended ? command.output : withoutCutNumber(command.output);
  const printsRuns = output.includes("/actions/runs/");
  if (!printsRuns && !MENTIONS_CI.test(input)) return [];
  const script = shellScript(input);
  const commands = simpleCommands(script);
  const gh = commands.filter(({ words }) => words[0] === "gh").map(ghCommand);
  const loops = /(?:^|[\s;&|])(?:sleep|while|until|for)\s/u.test(shellCode(script));
  const printed = printsRuns ? printedRuns(commands, gh, loops, output) : [];
  const intents: Array<CiRunIntent> = [];

  for (const { verb, id, flags, known, repository, cwd } of gh) {
    if (!known) continue;
    const place = { cwd: cwd ?? "", repository };
    if (verb === "run watch" || (verb === "run view" && (loops || flags.has("--exit-status")))) {
      const ids =
        id !== undefined
          ? [id]
          : verb === "run watch"
            ? new Set(Array.from(output.matchAll(RUN_HEADER), ([, header = ""]) => header))
            : [];
      for (const named of ids) {
        const runId = Number(named);
        // A printed address names the repository for sure.
        const address = printed.find((run) => run.runId === runId);
        intents.push({
          kind: "run",
          runId,
          ...(address === undefined ? place : { cwd: "", repository: address.repository }),
        });
      }
    }
    if (!ended) continue;
    if (verb === "run rerun" && id !== undefined && succeeded) {
      intents.push({ kind: "rerun", runId: Number(id), ...place });
    }
    if (verb === "pr create" && succeeded) {
      const [, host, name] = PULL_REQUEST_URL.exec(output) ?? [];
      const created = host === undefined ? null : repositoryNamed(`${host}/${name}`);
      if (created !== null && cwd !== null) {
        intents.push({ kind: "commit", cwd, repository: created, rev: "HEAD" });
      }
    }
  }
  intents.push(...printed);

  if (ended) {
    const pushes = commands.flatMap((candidate) => {
      const push = candidate.words[0] === "git" ? gitPush(candidate) : null;
      return push === null ? [] : [push];
    });
    if (pushes.length > 0) intents.push(...pushIntents(pushes, output, succeeded));
  }

  const seen = new Set<string>();
  return intents.filter((intent) => {
    // A run's id is unique on its host.
    const key =
      intent.kind === "commit"
        ? `${intent.cwd}\0${intent.rev}\0${intent.repository?.repository ?? ""}`
        : `${intent.kind === "rerun" ? "rerun" : "run"} ${intent.runId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The runs an unfinished output names. */
export const printedRunIds = (output: string): ReadonlyArray<number> =>
  Array.from(withoutCutNumber(output).matchAll(RUN_URL), ([, , , id]) => Number(id));

/** The task and output file of a command that goes on in the background, or null. */
export function backgroundLaunch(output: string | undefined) {
  const [, file, taskId] = BACKGROUND_LAUNCH.exec(output ?? "") ?? [];
  return file === undefined || taskId === undefined ? null : { file, taskId };
}

/** How a background command ended, or null while its output file does not tell. */
export function backgroundEnd(output: string) {
  const end = BACKGROUND_END.exec(output);
  if (end === null) return null;
  /** Null when it was killed. */
  const code = end[1] === undefined ? null : Number(end[1]);
  return { killed: code === null, succeeded: code === 0, code };
}
