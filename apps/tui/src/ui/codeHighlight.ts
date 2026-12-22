import type { AnsiStyler } from "./ansi.js";
import type { Palette } from "./theme.js";

const KEYWORDS = new Set(
  (
    "abstract as async await break case catch class const continue def default defer del delete do elif else " +
    "enum except export extends finally fn for from func function if impl implements import in interface is " +
    "lambda let loop match mod module mut namespace new not of or and package pass private protected pub public " +
    "raise readonly return select self static struct super switch this throw trait try type typeof use var " +
    "void where while with yield"
  ).split(" "),
);
const LITERALS = new Set(["true", "false", "null", "undefined", "None", "True", "False", "nil"]);
const HASH_COMMENTS = new Set(["sh", "bash", "zsh", "py", "python", "yaml", "yml", "toml", "rb"]);

const TOKEN =
  /(\/\/.*$|\/\*.*?(?:\*\/|$))|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|(\b\d[\w.]*\b)|([A-Za-z_$][\w$]*)|([^\w\s"'`/]+|\s+|\/)/g;

/** Colours one line of code by token shape. It knows no grammar, so it can never drop text. */
export function highlightCode(
  line: string,
  language: string,
  styler: AnsiStyler,
  palette: Palette,
): string {
  if (styler.noColor) return line;
  if (HASH_COMMENTS.has(language) && line.trimStart().startsWith("#")) return styler.dim(line);
  let out = "";
  let last = 0;
  for (const match of line.matchAll(TOKEN)) {
    const [text, comment, string, number, word] = match;
    out += line.slice(last, match.index);
    last = match.index + text.length;
    if (comment !== undefined) out += styler.dim(text);
    else if (string !== undefined) out += styler.fgHex(palette.ok, text);
    else if (number !== undefined) out += styler.fgHex(palette.warn, text);
    else if (word !== undefined && KEYWORDS.has(word)) out += styler.fgHex(palette.plan, text);
    else if (word !== undefined && LITERALS.has(word)) out += styler.fgHex(palette.warn, text);
    else if (word !== undefined && line[last] === "(") out += styler.fgHex(palette.accent, text);
    else out += text;
  }
  return out + line.slice(last);
}
