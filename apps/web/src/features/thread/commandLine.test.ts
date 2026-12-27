import { describe, expect, it } from "vitest";

import {
  isPlainCommand,
  isPlainInCmd,
  isPlainInPowerShell,
  redirectTargets,
  splitCommand,
} from "./commandLine";

const words = (command: string) => splitCommand(command).map((segment) => segment.tokens);

describe("splitCommand", () => {
  it.each(["a 1 && b", "a 1 || b", "a 1 & b", "a 1; b", "a 1\nb", "a 1\r\nb", "a 1\rb", "a 1&b"])(
    "sees two commands in %j",
    (command) => {
      expect(splitCommand(command)).toEqual([
        { tokens: ["a", "1"], piped: false },
        { tokens: ["b"], piped: false },
      ]);
    },
  );

  it.each(["a | b", "a|b", "a |& b", "a |\n b", "a | & b"])("sees the pipe in %j", (command) => {
    expect(splitCommand(command)).toEqual([
      { tokens: ["a"], piped: false },
      { tokens: ["b"], piped: true },
    ]);
  });

  it("splits nothing inside quotes and keeps what touches them in one word", () => {
    expect(words(`a "b & c" 'd; e|f' "" g"h i"'j'/k`)).toEqual([
      ["a", "b & c", "d; e|f", "", "gh ij/k"],
    ]);
  });

  it("does not take the & of a redirection for a separator", () => {
    expect(words("a 2>&1 &>b &>>c >&d <&3 & e")).toEqual([
      ["a", "2>&1", "&>b", "&>>c", ">&d", "<&3"],
      ["e"],
    ]);
  });

  it("starts a new word at a redirection", () => {
    expect(words(`a>b "c">>d 2>e`)).toEqual([["a", ">b", "c", ">>d", "2>e"]]);
  });

  it.each([
    ["a 'b & c'", [["a", "'b"], ["c'"]]],
    ["a 'b' | c", [["a", "'b'"], ["c"]]],
    ['a "b & c" d', [["a", "b & c", "d"]]],
    ['a "b\nc" d', [["a", "b"], ["c d"]]],
    ["a;b", [["a;b"]]],
    ["a ^-^-b ^& c", [["a", "--b", "&", "c"]]],
  ])("reads %j as cmd.exe does", (command, expected) => {
    expect(splitCommand(command, "cmd").map(({ tokens }) => tokens)).toEqual(expected);
  });

  it("splits at brackets outside quotes, and notes them before the next command", () => {
    expect(splitCommand("(cd a && (b)); c $(d) '(e)' \\( f")).toEqual([
      { tokens: ["cd", "a"], piped: false, brackets: "(" },
      { tokens: ["b"], piped: false, brackets: "(" },
      { tokens: ["c", "$"], piped: false, brackets: "))" },
      { tokens: ["d"], piped: false, brackets: "(" },
      { tokens: ["(e)", "\\(", "f"], piped: false, brackets: ")" },
    ]);
    expect(words("if ($x) { a b } else { c {} d{e} }")).toEqual([
      ["if"],
      ["$x"],
      ["a", "b"],
      ["else"],
      ["c", "{}", "d{e}"],
    ]);
    expect(splitCommand("a (b)", "cmd")).toEqual([{ tokens: ["a", "(b)"], piped: false }]);
  });

  it("notes in which command a word begins with a wildcard outside quotes", () => {
    const marks = splitCommand("a *.ts | b '*.ts' c*d | e ?x | f ''[ab]").map(
      ({ startsWithGlob }) => startsWithGlob === true,
    );
    expect(marks).toEqual([true, false, true, true]);
  });

  it("has no commands for an empty line", () => {
    expect(splitCommand(" ; \n & ")).toEqual([]);
  });
});

describe("redirectTargets", () => {
  it.each([
    "a >f",
    "a > f",
    "a>>f",
    "a 2>f",
    "a &>f",
    "a &> f",
    "a >& f",
    "a >&f",
    "a *>f",
    "a >|f",
    "a 2>| f",
  ])("finds the file that %j writes", (command) => {
    expect(redirectTargets(words(command)[0] ?? [])).toEqual(["f"]);
  });

  it("does not take a file whose name begins with a digit for a stream", () => {
    expect(redirectTargets(words("a >&1f 2>&1")[0] ?? [])).toEqual(["1f"]);
  });

  it.each([
    "a 2>&1",
    "a >&2",
    "a 2>&-",
    "a 3>&1-",
    "a >/dev/null",
    "a &> NUL",
    "a 2>$null",
    "a <f",
  ])("finds none in %j", (command) => {
    expect(redirectTargets(words(command)[0] ?? [])).toEqual([]);
  });
});

describe("redirectTargets of a POSIX shell", () => {
  it("finds a file called nul, which only other shells take for the null device", () => {
    const targets = (command: string) => redirectTargets(words(command)[0] ?? [], "posix");
    expect(targets("a > nul")).toEqual(["nul"]);
    expect(targets("a > /dev/null 2> $null")).toEqual([]);
  });
});

describe("isPlainCommand", () => {
  it.each([
    "git log --format='%h (%an)' -5",
    "ls ${DIR} 2>&1 | head",
    "git show HEAD@{12} stash@{0} @{upstream}",
    "find . \\( -name a \\)",
    "cat C:\\work\\a#b.txt",
  ])("accepts %j", (command) => {
    expect(isPlainCommand(command)).toBe(true);
  });

  it.each([
    "ls $(a)",
    'ls "$(a)"',
    "ls `a`",
    "cat <(a)",
    "a >(b)",
    "gc (a)",
    "gc {a}",
    "gc @{b=a}",
    "echo \\( a )",
    'echo \\" ; a',
    "echo $'\\'' ; a ; '",
    'dir ^" & a ^"',
    "echo it's & a",
    "ls # a",
    "ls;# a",
    "dir <# a #>",
    "cat <<EOF",
    "echo \u201ca",
    "a $'\\x2d-b'",
    "a\u0085b",
    "a\u00a0b",
    "a 'b\u3000c'",
    "a\vb",
    "a\u0000b",
    "a \u202eb",
  ])("rejects %j", (command) => {
    expect(isPlainCommand(command)).toBe(false);
  });

  it("is not confused by a dollar sign at the end of a quoted piece", () => {
    expect(isPlainCommand("rg 'a$' 'b$' \"c$\"")).toBe(true);
  });
});

describe("isPlainInCmd", () => {
  it.each([
    'git log --format="%h:%an %s"',
    "cd %TEMP%",
    "date +%H:%M",
    '"C:/Program Files/Git/cmd/git.exe" status',
  ])("accepts %j", (command) => {
    expect(isPlainInCmd(command)).toBe(true);
  });

  it.each([
    '"dir" x "& evil & rem "',
    '"C:/Program Files/x & evil/git.exe" status',
    "dir %cmdcmdline%",
    "dir %PATH:~0,1%",
    "dir %ProgramFiles(x86):x=y%",
    'a "b"" --c "d"',
    'a ""--b',
  ])("rejects %j", (command) => {
    expect(isPlainInCmd(command)).toBe(false);
  });

  it("accepts an empty word", () => {
    expect(isPlainInCmd('rg "" src')).toBe(true);
  });
});

describe("isPlainInPowerShell", () => {
  it.each([
    "a 'b c' \"d\" --e='f g'",
    "a 'b','c' | d \"e\";f 'g'>h",
    'a "it\'s" \'say "b"\'',
    'a "" b',
    "a b[1] '[c]' d.e/'f g'",
  ])("accepts %j", (command) => {
    expect(isPlainInPowerShell(command)).toBe(true);
  });

  it.each([
    "a 'b'--c",
    'a "b"--c',
    "a ''--b",
    "a b'c'd",
    'a "b"" --c ""d"',
    "a 'b'' --c '",
    "a --% 'b",
    "a .'--b'",
    "a -b.'--c'",
    "a ]--b",
    "a b,]--c",
  ])("rejects %j", (command) => {
    expect(isPlainInPowerShell(command)).toBe(false);
  });
});
