const POSIX_SHELLS = new Set(["bash", "sh", "zsh"]);
const POWERSHELLS = new Set(["powershell", "pwsh"]);
const POSIX_FLAG = /^-l?c$/;
const POWERSHELL_FLAGS = /^(?:-(?:nologo|noprofile|noninteractive) )*-c(?:ommand)?$/i;

/** One quoted or bare piece of a word. A bare backslash is only read as part of a program path. */
const WORD_PIECE = /'([^']*)'|"((?:[^"\\$`]|\\[^\n])*)"|([\w+\-./:@\]\\]+)/y;

/**
 * The script inside `bash -lc '...'` or `powershell.exe -Command '...'`, the wrapper Codex puts
 * around every command it reports. People decide on this text, so anything that is not exactly
 * that wrapper comes back unchanged.
 */
export function unwrapShellCommand(command: string): string {
  const words = quotedWords(command);
  const script = words?.at(-1);
  if (words === undefined || script === undefined || script.trim() === "") return command;
  const shell = (words[0] ?? "")
    .replace(/^.*[\\/]/, "")
    .toLowerCase()
    .replace(/\.exe$/, "");
  const flags = words.slice(1, -1).join(" ");
  const isWrapper =
    (POSIX_SHELLS.has(shell) && POSIX_FLAG.test(flags)) ||
    (POWERSHELLS.has(shell) && POWERSHELL_FLAGS.test(flags));
  return isWrapper ? script : command;
}

/** Splits a line quoted by Codex into its words, or undefined when it uses any other syntax. */
function quotedWords(line: string): string[] | undefined {
  const words: string[] = [];
  let index = 0;
  while (index < line.length) {
    let word = "";
    let afterSingleQuotes = false;
    while (index < line.length && line[index] !== " ") {
      WORD_PIECE.lastIndex = index;
      const piece = WORD_PIECE.exec(line);
      if (piece === null) return undefined;
      const [text, single, double, bare] = piece;
      // PowerShell writes a quote as '', and Codex only joins two such pieces before a caret.
      if (single !== undefined && afterSingleQuotes && !single.startsWith("^")) return undefined;
      if (bare?.includes("\\") === true && words.length > 0) return undefined;
      word += single ?? bare ?? (double ?? "").replace(/\\([\\"$`])/g, "$1");
      afterSingleQuotes = single !== undefined;
      index += text.length;
    }
    words.push(word);
    index += 1;
  }
  return words;
}
