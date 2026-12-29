/**
 * Where tests are declared, in each language a runner is known for. It reads lines, not syntax, and a
 * test's body is taken to be what is indented under it.
 */
import type { SideLine } from "./patchSides.js";

export interface TestCase {
  name: string;
  /** The declaration with its annotations and body, trimmed: the same when a test moved unchanged. */
  block: string;
  hunk: number;
  /** First line of the block within its hunk. */
  start: number;
  /** One past its last line. */
  end: number;
  /** The declaring line itself was removed or added. */
  changed: boolean;
  conflict: SideLine["conflict"];
}

interface Language {
  files: RegExp;
  /** Lines that declare a test and name it. */
  declares?: readonly RegExp[];
  /** A line that makes a test of the function under it. */
  marks?: RegExp;
  /** In JavaScript a line opening with "[" is a row of a table, not an attribute. */
  tables?: boolean;
}

const JS_CALL = String.raw`^\s*(?:await\s+)?(?:(?:t|ctx|context)\.)?[xf]?(?:it|test|specify)`;

const LANGUAGES: readonly Language[] = [
  {
    files: /\.[cm]?[jt]sx?$/i,
    tables: true,
    declares: [
      new RegExp(`${JS_CALL}\\s*\\(\\s*(?:["'\`]|$|[A-Za-z_$][\\w$.\\[\\]]*\\s*,)`),
      new RegExp(
        `${JS_CALL}(?:\\.(?:skip|only|todo|fixme|failing|fails|concurrent|sequential|serial))+\\s*\\(\\s*(?:["'\`]|$)`,
      ),
      new RegExp(`${JS_CALL}(?:\\.\\w+)*\\.(?:each|for|skipIf|runIf)\\b`),
      /^\s*Deno\.test\s*\(/,
    ],
  },
  { files: /\.py$/i, declares: [/^\s*(?:async\s+)?def\s+test\w*\s*\(/] },
  {
    files: /\.go$/i,
    declares: [/^func\s+(?:\([^)]*\)\s*)?(?!TestMain\b)(?:Test|Benchmark|Fuzz)(?![a-z])\w*\s*[([]/],
  },
  {
    files: /\.rs$/i,
    marks: /^\s*#\[\s*(?:(?:\w+::)*test|(?:\w+::)*quickcheck|rstest|test_case|wasm_bindgen_test)\b/,
  },
  {
    files: /\.(?:java|kt|kts|scala)$/i,
    marks:
      /^\s*@(?:[\w.]+\.)?(?:Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate|Theory|Property)\b/,
  },
  {
    files: /\.cs$/i,
    marks:
      /^\s*\[(?:[^\]"]*[,\s])?(?:[\w.]+\.)?(?:Fact|Theory|Test|TestMethod|DataTestMethod|TestCase|TestCaseSource)(?:Attribute)?\s*(?=[\](,])/,
  },
  {
    files: /\.rb$/i,
    declares: [
      /^\s*(?:def\s+(?:self\.)?test_\w+|[xf]?(?:it|specify|scenario|example)\b\s*(?:\(\s*)?(?:["':{]|do\b)|(?:test|should)\s*(?:\(\s*)?["'])/,
    ],
  },
  {
    files: /\.php$/i,
    declares: [
      /^\s*(?:(?:public|protected|private|static|final)\s+)*function\s+test\w*\s*\(/i,
      /^\s*(?:it|test)\s*\(\s*["']/,
    ],
    marks: /^\s*(?:#\[\s*(?:[\w\\]+\\)?Test\b|(?:\/\*\*|\*)\s*@test\b)/,
  },
];

const ANNOTATION = /^\s*(?:@[\w.]|#\[|\[)/;
const COMMENT = /^\s*(?:\/\/|\/\*|\*)/;
/** An annotation with the function it marks on the same line. */
const SIGNATURE_AFTER =
  /[\s\]](?:fun|fn|void|def|async|public|private|internal|protected|static|function)\b.*\(/;
const LEADING_ANNOTATIONS =
  /^\s*(?:(?:@[\w.]+(?:\([^()]*\))?|#\[[^\]]*\]|\[[^\]]*\]|\/\*.*?\*\/)\s*)+/;
const NAMED_FUNCTION =
  /^\s*(?:(?:public|protected|private|static|final|async)\s+)*(?:def|func|function)\s+(?:self\.)?(?:\([^)]*\)\s*)?(\w+)/;
/** A line at the declaration's own depth that still belongs to it. */
const CLOSER = /^\s*(?:[{}\])`]|end\b)/;
const CONTINUES = /(?:^\s*\{|[{([,:]|=>|\bdo)\s*$/;

/** The tests declared on one side of a file's patch. */
export function testCasesIn(path: string, hunks: readonly SideLine[][]): TestCase[] {
  const language = LANGUAGES.find(({ files }) => files.test(path));
  if (language === undefined) return [];
  return hunks.flatMap((lines, hunk) => casesInHunk(language, lines, hunk));
}

/**
 * The tests only one side has, matched by name. The two sides of a conflict hold two copies of what
 * both kept, so a name counts there as often as the side that has it most.
 */
export function caseDifference(
  before: readonly TestCase[],
  after: readonly TestCase[],
): { removed: TestCase[]; added: TestCase[] } {
  const removed: TestCase[] = [];
  const added: TestCase[] = [];
  for (const name of new Set([...before, ...after].map((test) => test.name))) {
    const old = before.filter((test) => test.name === name);
    const kept = after.filter((test) => test.name === name);
    const inSide = (side: SideLine["conflict"]) =>
      old.filter((test) => test.conflict === side).length;
    const excess = inSide(null) + Math.max(inSide("ours"), inSide("theirs")) - kept.length;
    if (excess > 0) removed.push(...changedFirst(old).slice(0, excess));
    if (excess < 0) added.push(...changedFirst(kept).slice(0, -excess));
  }
  return { removed, added };
}

function changedFirst(tests: readonly TestCase[]): TestCase[] {
  return [...tests].sort((a, b) => Number(b.changed) - Number(a.changed));
}

function casesInHunk(language: Language, lines: readonly SideLine[], hunk: number): TestCase[] {
  const cases: TestCase[] = [];
  /** Functions already counted by the annotation above them. */
  const marked = new Set<number>();
  lines.forEach((line, at) => {
    const annotated = language.marks?.test(line.text) === true;
    const declared = !marked.has(at) && language.declares?.some((form) => form.test(line.text));
    if (!annotated && declared !== true) return;
    const header = annotated ? signatureAt(lines, at) : at;
    if (annotated) marked.add(header);
    let start = at;
    while (!language.tables && start > 0 && ANNOTATION.test(lines[start - 1]?.text ?? "")) {
      start -= 1;
    }
    const end = bodyEnd(lines, header);
    cases.push({
      name: annotated ? signatureName(lines[header]?.text ?? "") : nameOf(lines, at, end),
      block: lines
        .slice(start, end)
        .map((entry) => entry.text.trim())
        .filter((text) => text !== "")
        .join("\n"),
      hunk,
      start,
      end,
      changed: line.changed,
      conflict: line.conflict,
    });
  });
  return cases;
}

/** The line of the function an annotation marks. */
function signatureAt(lines: readonly SideLine[], at: number): number {
  if (SIGNATURE_AFTER.test(lines[at]?.text ?? "")) return at;
  for (let index = at + 1; index < lines.length; index += 1) {
    const text = lines[index]?.text ?? "";
    if (text.trim() !== "" && !ANNOTATION.test(text) && !COMMENT.test(text)) return index;
  }
  return at;
}

function signatureName(line: string): string {
  const signature = line.replace(LEADING_ANNOTATIONS, "");
  const found =
    /\bfun\s+`([^`]+)`/.exec(signature) ?? /([A-Za-z_]\w*)\s*(?:<[^<>()]*>)?\s*\(/.exec(signature);
  return found?.[1] ?? line.trim();
}

/** A function's name, or the title a call gives its test, which may sit on a later line. */
function nameOf(lines: readonly SideLine[], at: number, end: number): string {
  const declaration = lines[at]?.text ?? "";
  const named = NAMED_FUNCTION.exec(declaration)?.[1];
  if (named !== undefined) return named;
  const table = /\.(?:each|for|skipIf|runIf)\b/.test(declaration);
  const title = table ? /[)`]\s*\(\s*(["'`])(.*?)\1/ : /(?:\(\s*|^\s*(?:[a-z]+\s+)?)(["'`])(.*?)\1/;
  for (let index = at; index < end; index += 1) {
    const text = lines[index]?.text ?? "";
    const found = title.exec(text)?.[2];
    if (found !== undefined) return found;
    if (!table && index > at && text.trim() !== "") break;
  }
  return declaration.trim();
}

function bodyEnd(lines: readonly SideLine[], header: number): number {
  const depth = indentOf(lines[header]?.text ?? "");
  let end = header + 1;
  for (let index = header + 1; index < lines.length; index += 1) {
    const text = lines[index]?.text ?? "";
    if (text.trim() === "") continue;
    const indent = indentOf(text);
    if (indent < depth || (indent === depth && !CLOSER.test(text))) break;
    end = index + 1;
    if (indent === depth && !CONTINUES.test(text)) break;
  }
  return end;
}

function indentOf(text: string): number {
  return text.length - text.trimStart().length;
}
