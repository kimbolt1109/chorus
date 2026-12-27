/** One command of a line: its words, and whether another command's output is piped into it. */
export interface Segment {
  tokens: string[];
  piped: boolean;
}

const NULL_DEVICES = new Set(["/dev/null", "nul", "$null"]);

/** What may stand directly before a `>` and belong to it: a stream, or the first `>` of `>>`. */
const REDIRECT_START = /^[\d&*]?>?$/;

/**
 * Splits a line into its commands at `&&`, `||`, `&`, `;`, `|` and newlines outside quotes. A quoted
 * piece and what touches it are one word, as in `"ls"/../evil`.
 */
export function splitCommand(command: string): Segment[] {
  const segments: Segment[] = [];
  let tokens: string[] = [];
  let word: string | null = null;
  let quote: string | null = null;
  let piped = false;
  const endWord = () => {
    if (word !== null) tokens.push(word);
    word = null;
  };
  const endCommand = (nextPiped: boolean) => {
    endWord();
    // `| &` and a newline after `|` still pipe into what follows.
    if (tokens.length === 0) {
      piped ||= nextPiped;
      return;
    }
    segments.push({ tokens, piped });
    tokens = [];
    piped = nextPiped;
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";
    const next = command[index + 1];
    const before: string = word ?? "";
    if (quote !== null) {
      if (char === quote) quote = null;
      else word = before + char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word = before;
    } else if (char === ";" || char === "\n" || char === "\r") {
      endCommand(false);
    } else if (/\s/.test(char)) {
      endWord();
    } else if (char === "|") {
      endCommand(next !== "|");
      if (next === "|" || next === "&") index += 1;
    } else if (char === "&" && /[<>]$/.test(before)) {
      word = before + char;
    } else if (char === "&" && next === ">") {
      endWord();
      word = char;
    } else if (char === "&") {
      endCommand(false);
      if (next === "&") index += 1;
    } else if (char === ">" && !REDIRECT_START.test(before)) {
      endWord();
      word = char;
    } else {
      word = before + char;
    }
  }
  endCommand(false);
  return segments;
}

/** Paths that redirections write to, ignoring joined streams such as `2>&1` and null devices. */
export function redirectTargets(tokens: string[]): string[] {
  const targets: string[] = [];
  tokens.forEach((token, index) => {
    const match = /^[\d&*]?>>?(.*)$/s.exec(token);
    if (match === null) return;
    const rest = match[1] ?? "";
    if (/^&[\d-]/.test(rest)) return;
    // `>& file` writes to the file like `&> file` does.
    const attached = rest.replace(/^&/, "");
    const target = attached !== "" ? attached : tokens[index + 1];
    if (target === undefined || NULL_DEVICES.has(target.toLowerCase())) return;
    targets.push(target);
  });
  return targets;
}

/**
 * False when the line can start a program that `splitCommand` does not see: inside a substitution,
 * brackets or a PowerShell block, or where a shell ends a quote at another place, as after an
 * escaped or curly quote, in a comment or in a here-document.
 */
export function isPlainCommand(command: string): boolean {
  if (/\$\(|`|[\\^]["']|[\u2018-\u201f]/.test(command)) return false;
  const outsideQuotes = command
    .replace(/"[^"]*"|'[^']*'/g, "_")
    // `\( -name a -o -name b \)` groups the tests of find.
    .replace(/\\\(\s+-/g, "_")
    // `${name}`, and the Git revisions `@{1}` and `@{u}`.
    .replace(/\$\{\w+\}|@\{(?:\d+|u|upstream|push)\}/g, "_");
  return !/[({"']|<[<#]|(?:^|[\s;&|])#/.test(outsideQuotes);
}
