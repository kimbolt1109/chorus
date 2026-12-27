const POSIX_SHELLS = new Set(["bash", "sh", "zsh"]);
const POWERSHELLS = new Set(["powershell", "pwsh"]);
/** Folders only an administrator can write to. A shell-named program elsewhere can be anything. */
const SYSTEM_SHELLS = [
  /^\/(?:usr\/)?bin\/(?:bash|sh|zsh|pwsh)$/,
  /^c:\\windows\\(?:system32|syswow64|sysnative)\\windowspowershell\\v1\.0\\powershell\.exe$/i,
  /^c:\\program files(?: \(x86\))?\\powershell\\\d[\w.-]*\\pwsh\.exe$/i,
  /^c:\\program files(?: \(x86\))?\\git\\(?:usr\\)?bin\\(?:bash|sh)\.exe$/i,
];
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
  return shellWrapper(command)?.script ?? command;
}

/** The shell such a wrapper hands its script to; undefined without that wrapper. */
export function wrappingShell(command: string): "posix" | "powershell" | undefined {
  return shellWrapper(command)?.shell;
}

function shellWrapper(
  command: string,
): { script: string; shell: "posix" | "powershell" } | undefined {
  const words = quotedWords(command);
  const script = words?.at(-1);
  if (words === undefined || script === undefined || script.trim() === "") return undefined;
  const name = shellName(words[0] ?? "");
  const flags = words.slice(1, -1).join(" ");
  if (POSIX_SHELLS.has(name) && POSIX_FLAG.test(flags)) return { script, shell: "posix" };
  if (POWERSHELLS.has(name) && POWERSHELL_FLAGS.test(flags)) return { script, shell: "powershell" };
  return undefined;
}

/** The shell a program path stands for; empty when the path could lead to another program. */
function shellName(program: string): string {
  const path = /^c:/i.test(program) ? program.replaceAll("/", "\\") : program;
  const isKnown = !/[\\/]/.test(path) || SYSTEM_SHELLS.some((shell) => shell.test(path));
  if (!isKnown) return "";
  return path
    .replace(/^.*[\\/]/, "")
    .toLowerCase()
    .replace(/\.exe$/, "");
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
