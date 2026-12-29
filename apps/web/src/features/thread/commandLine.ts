/** One command of a line: its words, and whether another command's output is piped into it. */
export interface Segment {
  tokens: string[];
  piped: boolean;
  /** A word begins with a wildcard, so the name of any file can stand there, also `--option`. */
  startsWithGlob?: true;
  /** The round brackets between the command before and this one. */
  brackets?: string;
}

const NULL_DEVICES = new Set(["/dev/null", "$null"]);

/** What may stand directly before a `>` and belong to it: a stream, or the first `>` of `>>`. */
const REDIRECT_START = /^[\d&*]?>?$/;

/** A character that shells disagree about, or that nobody sees: only some split words at it. */
const ODD_CHARACTER = /(?![ \t\r\n])[\p{Z}\p{Cc}\p{Cf}]/u;

/**
 * Splits a line into its commands at `&&`, `||`, `&`, `;`, `|`, brackets, braces that stand alone
 * and newlines outside quotes. A quoted piece and what touches it are one word, as in
 * `"ls"/../evil`. For cmd.exe a single quote, a semicolon and a bracket are letters like any other,
 * `^` disappears, and the end of a line ends a quote.
 */
export function splitCommand(command: string, shell?: "cmd"): Segment[] {
  const isCmd = shell === "cmd";
  const segments: Segment[] = [];
  let tokens: string[] = [];
  let word: string | null = null;
  let quote: string | null = null;
  let piped = false;
  let startsWithGlob = false;
  let brackets = "";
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
    segments.push({
      tokens,
      piped,
      ...(startsWithGlob ? { startsWithGlob } : {}),
      ...(brackets === "" ? {} : { brackets }),
    });
    tokens = [];
    startsWithGlob = false;
    brackets = "";
    piped = nextPiped;
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";
    const next = command[index + 1];
    const before: string = word ?? "";
    const isLineEnd = char === "\n" || char === "\r";
    if (quote !== null && !(isCmd && isLineEnd)) {
      if (char === quote) quote = null;
      else word = before + char;
    } else if (char === '"' || (char === "'" && !isCmd)) {
      quote = char;
      word = before;
    } else if (isCmd && char === "^") {
      if (next !== undefined) word = before + next;
      index += 1;
    } else if ((char === ";" && !isCmd) || isLineEnd) {
      quote = null;
      endCommand(false);
    } else if (!isCmd && /[()]/.test(char) && !before.endsWith("\\")) {
      endCommand(false);
      brackets += char;
    } else if (!isCmd && before === "" && /^(?:\}|\{\s)/.test(char + (next ?? " "))) {
      endCommand(false);
    } else if (/\s/.test(char)) {
      endWord();
    } else if (char === "|" && /^[\d&*]?>$/.test(before)) {
      word = before + char;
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
      if (before === "" && /[*?[]/.test(char)) startsWithGlob = true;
      word = before + char;
    }
  }
  endCommand(false);
  return segments;
}

/**
 * Paths that redirections write to, ignoring joined streams such as `2>&1` and null devices. To a
 * POSIX shell `nul` is a file like any other, also on Windows.
 */
export function redirectTargets(tokens: string[], shell?: "posix" | "powershell"): string[] {
  const isNullDevice = (target: string) =>
    NULL_DEVICES.has(target.toLowerCase()) || (shell !== "posix" && /^nul$/i.test(target));
  const targets: string[] = [];
  tokens.forEach((token, index) => {
    const match = /^[\d&*]?>[>|]?(.*)$/s.exec(token);
    if (match === null) return;
    const rest = match[1] ?? "";
    if (/^&(?:\d+-?|-)$/.test(rest)) return;
    // `>& file` writes to the file like `&> file` does.
    const attached = rest.replace(/^&/, "");
    const target = attached !== "" ? attached : tokens[index + 1];
    if (target === undefined || isNullDevice(target)) return;
    targets.push(target);
  });
  return targets;
}

/**
 * False when the line can start a program that `splitCommand` does not see: inside a substitution,
 * brackets or a PowerShell block, or where a shell ends a quote at another place, as after an
 * escaped or curly quote, in a comment or in a here-document; or when a word is written in codes, as
 * in `$'\x2d-pre'`, or has an odd character.
 */
export function isPlainCommand(command: string): boolean {
  if (/\$\(|`|[\\^]["']|[\u2018-\u201f]/.test(command) || ODD_CHARACTER.test(command)) return false;
  const outsideQuotes = command
    .replace(/\$?(?:"[^"]*"|'[^']*')/g, (piece) => (piece.startsWith("$") ? "(" : "_"))
    // `\( -name a -o -name b \)` groups the tests of find.
    .replace(/\\\(\s+-/g, "_")
    // `${name}`, and the Git revisions `@{1}` and `@{u}`.
    .replace(/\$\{\w+\}|@\{(?:\d+|u|upstream|push)\}/g, "_");
  return !/[({"']|<[<#]|(?:^|[\s;&|])#/.test(outsideQuotes);
}

/**
 * False when cmd.exe would put a variable in the line from which a quote or any other character can
 * be cut: `%CMDCMDLINE%`, which holds quotes, `%NAME:~3,1%` and `%NAME:a=b%`. Also when the line
 * begins with a quote and `cmd /c`, which drops the first and the last one of such a line, would
 * then read an operator that stood in quotes. Also when a quote is doubled, which programs take for
 * a letter and the end of the quoted piece.
 */
export function isPlainInCmd(command: string): boolean {
  if (/[^\s]""|""[^\s]/.test(command)) return false;
  return !/^\s*"(?![^"&|<>^]*"[^"]*$)|%cmdcmdline|%[^%\s:]+:(?:~|[^%=]*=[^%]*%)/i.test(command);
}

/**
 * False when PowerShell would find other words in the line than `splitCommand`. To PowerShell a word
 * that begins with a quote ends with it, so `'a'--b` is two words, and a doubled quote is a letter.
 * A dot before a quote and a `]` that begins a word are words of their own. Behind `--%` a single
 * quote is a letter too, and a `|` after it starts a program.
 */
export function isPlainInPowerShell(command: string): boolean {
  const sameWords = /^(?:[^"'\]]|(?<=[^\s,])\]|(?<!\.)(?:"[^"]*"|'[^']*')(?=[\s;|&<>,]|$))*$/;
  return !command.includes("--%") && sameWords.test(command);
}
