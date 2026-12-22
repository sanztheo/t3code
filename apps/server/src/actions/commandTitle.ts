import { simpleCommands } from "../ciRuns/ciRunDetector.ts";
import { shellScript } from "../orchestration-v2/shellCommands.ts";
import { shownText } from "./announcement.ts";

const SCRIPT_FILE = /^[\w.-]{1,80}\.(?:sh|bash|zsh|py|[cm]?[jt]s|rb|pl)$/u;
const RUNS_A_SCRIPT = new Set(
  "bash sh zsh dash python python3 node tsx bun deno ruby perl uv npx run caffeinate nice".split(
    " ",
  ),
);

const baseName = (word: string) => word.slice(word.lastIndexOf("/") + 1);

function launchedScript(words: ReadonlyArray<string>): string | null {
  for (const word of words) {
    const name = baseName(word);
    if (SCRIPT_FILE.test(name)) return name;
    // `-c`, `-e`, `-m` and `-` run something else than a file.
    if (/^-(?:[a-z]*[cem])?$/u.test(word)) return null;
    if (!word.startsWith("-") && !RUNS_A_SCRIPT.has(name)) return null;
  }
  return null;
}

/** What the agent calls its command, or the script it launches. Never the command's own text. */
export function commandTitle(command: {
  readonly input: string;
  readonly description?: string | undefined;
}): string | null {
  const description = shownText(command.description);
  if (description !== null) return description;
  for (const { words } of simpleCommands(shellScript(command.input))) {
    const script = launchedScript(words);
    if (script !== null) return script;
  }
  return null;
}
