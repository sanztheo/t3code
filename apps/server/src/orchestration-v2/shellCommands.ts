// The folder of a command run by its path, like `/opt/homebrew/bin/gh`.
const COMMAND_FOLDER = "(?:[^\\s=;&|(){}`'\"<>]*\\/)?";
// Where a shell starts a command, past `NAME=value` and wrappers like `timeout 60` or `env -u NAME`.
// Elsewhere, as in `echo "gh pr create"`, it is text. The lookahead leaves one way to match a value
// that starts with `$(...)`, or repeated assignments backtrack exponentially. Leading space stops at
// a newline, which starts a command itself, or blank lines are rescanned.
export const COMMAND_START = `(?:^|[;&|({\`\\n]|\\b(?:do|then|else)\\s)[^\\S\\n]*(?:(?:\\w+=(?:\\$\\([^()\\n]*\\)|(?!\\$\\([^()\\n]*\\)))\\S*|${COMMAND_FOLDER}(?:env(?:[ \\t]+(?:-u[ \\t]*|--unset(?:=|[ \\t]+))[^\\s\\\\=;&|(){}\`'"<>]+)*|time|nohup|timeout\\s+\\S+))\\s+)*${COMMAND_FOLDER}`;
// A push, directly or through a stack tool, that can start checks on a linked pull request.
const PUSH_COMMAND = new RegExp(
  `${COMMAND_START}(?:git(?:\\s+-[cC]\\s+\\S+)*\\s+push|gh\\s+stack\\s+(?:push|submit)|cafe\\s+stack\\s+submit|jj\\s+git\\s+push)(?=$|[\\s;&|)])`,
  "u",
);

// Codex runs each command as `/bin/zsh -lc <script>`, quoting the script in pieces such as
// `"a "'`b`'" c"`.
const SHELL_WRAPPER = /^\s*(?:\S*\/)?(?:ba|z|da|k)?sh\s+-l?c\s+(?=["'])([\s\S]*)$/u;
const SHELL_WORD_PIECE = /"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|\\([\s\S])|(\S)/gu;
const HEREDOC_OPENER = /<<-?[ \t]*(['"]?)(\w+)\1/uy;
export const COMMAND_SEPARATOR = /&&|\|\||[;|\n]/u;
const COMMAND_SEPARATORS = new RegExp(COMMAND_SEPARATOR, "gu");
export const URL_LINE = /^[ \t]*(https?:\/\/\S+)[ \t]*$/gmu;

/** The script a shell input runs, unwrapped from Codex's `sh -lc`. */
export function shellScript(input: string): string {
  const [, wrapped] = SHELL_WRAPPER.exec(input) ?? [];
  return wrapped === undefined
    ? input
    : Array.from(
        wrapped.matchAll(SHELL_WORD_PIECE),
        ([, double, single, escaped, bare]) =>
          double?.replace(/\\(["\\$`])/gu, "$1") ?? single ?? escaped ?? bare,
      ).join("");
}

function heredocOpener(script: string, at: number) {
  HEREDOC_OPENER.lastIndex = at;
  const [, , tag] = HEREDOC_OPENER.exec(script) ?? [];
  return tag === undefined ? undefined : { end: HEREDOC_OPENER.lastIndex, tag };
}

/** Where a heredoc body starting after the newline at `lineStart` ends, or at EOF. */
function heredocBodyEnd(script: string, lineStart: number, tag: string): number {
  while (lineStart !== -1) {
    const lineEnd = script.indexOf("\n", lineStart + 1);
    const end = lineEnd === -1 ? script.length : lineEnd;
    if (script.slice(lineStart + 1, end).trim() === tag) return end;
    lineStart = lineEnd;
  }
  return script.length;
}

/** Where a heredoc opened at `at` ends: after its terminator line, or at the end of the script. */
function heredocEnd(script: string, at: number): number | undefined {
  const heredoc = heredocOpener(script, at);
  if (heredoc === undefined) return undefined;
  const lineStart = script.indexOf("\n", heredoc.end);
  return lineStart === -1 ? undefined : heredocBodyEnd(script, lineStart, heredoc.tag);
}

/** Where a double-quoted string opened at `at` ends. A heredoc that `$(` opens inside it is read first. */
function doubleQuoteEnd(script: string, at: number): number {
  let index = at + 1;
  while (index < script.length) {
    const char = script[index];
    if (char === '"') return index + 1;
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (script.startsWith("$(", index)) {
      let opener = index + 2;
      while (opener < script.length && !'"()'.includes(script[opener] ?? "")) {
        if (script.startsWith("<<", opener)) break;
        opener++;
      }
      const end = heredocEnd(script, opener);
      index = end ?? index + 2;
      continue;
    }
    index++;
  }
  return script.length;
}

type CarriedText = {
  readonly start: number;
  readonly end: number;
  readonly kind: "escape" | "text" | "heredoc";
  readonly opener?: number;
};

/**
 * The text a script carries rather than runs: escapes, quoted strings, comments and heredoc
 * bodies, read in one left-to-right scan as the shell does. A `#` opens a comment only where an
 * unquoted, unescaped separator comes before it. An unclosed quote carries the rest of the script.
 */
function carriedText(script: string): ReadonlyArray<CarriedText> {
  const pieces: Array<CarriedText> = [];
  const pending: Array<{ readonly opener: number; readonly tag: string }> = [];
  let wordStart = true;
  let index = 0;
  const carry = (end: number, kind: CarriedText["kind"]) => {
    pieces.push({ start: index, end: Math.min(end, script.length), kind });
    index = end;
    wordStart = false;
  };
  while (index < script.length) {
    const char = script[index] ?? "";
    if (char === "\n" && pending.length > 0) {
      for (const { opener, tag } of pending) {
        if (index >= script.length) break;
        const end = heredocBodyEnd(script, index, tag);
        pieces.push({ start: index, end, kind: "heredoc", opener });
        index = end;
      }
      pending.length = 0;
    } else if (char === "\\") carry(index + 2, "escape");
    else if (script.startsWith("$'", index)) {
      let end = index + 2;
      while (end < script.length && script[end] !== "'") end += script[end] === "\\" ? 2 : 1;
      carry(end + 1, "text");
    } else if (char === "'") {
      const close = script.indexOf("'", index + 1);
      carry(close === -1 ? script.length : close + 1, "text");
    } else if (char === '"') carry(doubleQuoteEnd(script, index), "text");
    else if (char === "#" && wordStart) {
      const lineEnd = script.indexOf("\n", index);
      carry(lineEnd === -1 ? script.length : lineEnd, "text");
    } else if (script.startsWith("<<<", index)) {
      // A here-string, not a heredoc whose tag starts after its second `<`.
      index += 3;
      wordStart = false;
    } else {
      const heredoc = char === "<" ? heredocOpener(script, index) : undefined;
      if (heredoc !== undefined) {
        pending.push({ opener: index, tag: heredoc.tag });
        index = heredoc.end;
        wordStart = false;
      } else {
        wordStart = /[\s;&|(]/u.test(char);
        index++;
      }
    }
  }
  return pieces;
}

/** The script with each piece of text it carries replaced. */
function replaceCarriedText(
  script: string,
  replace: (piece: CarriedText) => string,
  pieces = carriedText(script),
): string {
  let result = "";
  let index = 0;
  for (const piece of pieces) {
    result += script.slice(index, piece.start) + replace(piece);
    index = piece.end;
  }
  return result + script.slice(index);
}

/** The commands a script runs, without the text it carries. */
export const shellCode = (script: string) =>
  replaceCarriedText(script, ({ start, end, kind }) =>
    kind === "escape" ? script.slice(start, end) : kind === "heredoc" ? "" : "''",
  );

/**
 * A script split at the command separators in its code, leaving carried text intact and keeping
 * each heredoc body with the segment that opened it.
 */
export function shellSegments(script: string): ReadonlyArray<string> {
  const pieces = carriedText(script);
  const masked = replaceCarriedText(script, ({ start, end }) => "_".repeat(end - start), pieces);
  const heredocs = pieces.filter((piece) => piece.kind === "heredoc");
  let body = 0;
  let owner = 0;
  const slice = (from: number, to: number) => {
    let text = "";
    let pos = from;
    for (let h = heredocs[body]; h !== undefined && h.start < to; h = heredocs[++body]) {
      text += script.slice(pos, h.start);
      pos = h.end;
    }
    text += script.slice(pos, to);
    for (let h = heredocs[owner]; h?.opener !== undefined && h.opener < to; h = heredocs[++owner]) {
      text += script.slice(h.start, h.end);
    }
    return text;
  };
  const segments: Array<string> = [];
  let start = 0;
  for (const separator of masked.matchAll(COMMAND_SEPARATORS)) {
    segments.push(slice(start, separator.index));
    start = separator.index + separator[0].length;
  }
  segments.push(slice(start, script.length));
  return segments;
}

export const isPushCommand = (input: string) => PUSH_COMMAND.test(shellCode(shellScript(input)));
