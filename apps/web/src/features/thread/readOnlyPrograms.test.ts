import { describe, expect, it } from "vitest";

import { splitCommand } from "./commandLine";
import { isReadOnlyProgram } from "./readOnlyPrograms";

const ROOT = "C:\\work\\ledger";

function isReadOnly(line: string, root: string | null = ROOT, shell?: "posix"): boolean {
  const [program = "", ...args] = splitCommand(line)[0]?.tokens ?? [];
  return isReadOnlyProgram(program.toLowerCase(), args, root, shell);
}

describe("isReadOnlyProgram", () => {
  it.each([
    "git status --short --branch",
    "git status -sb",
    "git --no-pager diff --cached --stat -U10 HEAD~2 -- src",
    "git diff --name-only main...HEAD",
    "git log --oneline --graph --all -20",
    "git log -n 5 --since='2 weeks ago' --author=me --pretty=format:'%h %s'",
    "git log -p -S'old name' -- src/a.ts",
    "git show --stat HEAD~1",
    "git show HEAD:src/a.ts",
    "git rev-parse --abbrev-ref HEAD",
    "git rev-parse --show-toplevel --git-dir",
    "git ls-files --others --exclude-standard",
    "git blame -L 10,20 src/a.ts",
    "git grep -n -i -A3 TODO -- src",
    "git describe --tags --always --dirty",
    "git shortlog -sne",
    "git -C C:/work/ledger/ status",
    "grep -rn --include='*.ts' -A2 -B2 TODO src",
    "grep -vE '^#|^$' notes.txt",
    "rg -n -i -C3 -g '*.ts' TODO src",
    "rg -tts -l --hidden --no-ignore TODO",
    "rg --files -g'!node_modules'",
    "ag -il --hidden TODO",
    "sort -t, -k2,2nr names.csv",
    "sort -Property Length -Descending",
    "uniq -c",
    "find . -type f -name '*.log' -size +100k -mtime -7 -not -path './node_modules/*'",
    "tree -L 2 -aI node_modules",
    "less -RN notes.txt",
    "file -b --mime-type logo.png",
    "date +%F",
    "date /T",
    "printf '%s' done",
    "ls -la --time-style=long-iso",
    "Get-ChildItem -Recurse -Filter *.ts",
  ])("knows that %s only reads", (line) => {
    expect(isReadOnly(line)).toBe(true);
  });

  it.each([
    // Starts a program.
    "git grep -nO./evil TODO",
    "git grep -GO./evil TODO",
    "git grep --open-files TODO",
    "git diff --ext-diff",
    "git log --textconv",
    "rg --pre ./evil TODO",
    "rg --hostname-bin=./evil TODO",
    "rg -nz TODO",
    "grep --filter='*:./evil' TODO src",
    "ag --pager ./evil TODO",
    "ag --pag=./evil TODO",
    "sort --compress-program=./evil big.txt",
    "find . -name a -exec ./evil {} +",
    "find . -okdir ./evil",
    "less '+!./evil' notes.txt",
    "less -k keys notes.txt",
    "less \\+!./evil notes.txt",
    "more '+!./evil' notes.txt",
    // Reads another configuration.
    "git --git-dir=./x status",
    "git --work-tree=./x status",
    "git -c diff.external=./evil diff",
    "git --exec-path=./x status",
    "git --config-env=core.pager=X log",
    "git --paginate log",
    "git -C ./x status",
    "git -C C:/work/ledger/x status",
    "file -m ./magic a.bin",
    // Writes or deletes.
    "git diff --output=x.patch",
    "git log --outp=x.txt",
    "sort -o out.txt in.txt",
    "sort -ro out.txt in.txt",
    "sort in.txt /O out.txt",
    "uniq in.txt out.txt",
    "uniq in*",
    "uniq '{in,out}.txt'",
    "sort in.txt //O out.txt",
    "find . -delete",
    "find . -fls out.txt",
    "tree -o out.txt",
    "tree -Lo 2 out.txt",
    "less -oout.txt",
    "file -C -m magic",
    "date -s 2020-01-01",
    "date 01-01-2020",
    "printf -v PATH .",
    // Is not in the list at all.
    "git fetch",
    "git Status",
    "git",
    "git --version status",
    "npm --version",
    "rg --brand-new-option TODO",
  ])("does not know that %s only reads", (line) => {
    expect(isReadOnly(line)).toBe(false);
  });

  it("takes a value that begins like an option for an option, and so does `--` not end them", () => {
    expect(isReadOnly("rg -e -- --pre ./evil TODO")).toBe(false);
    expect(isReadOnly("git log -S --output=x")).toBe(false);
  });

  it("does not trust a variable, or a quote inside a word, to hold no option", () => {
    expect(isReadOnly("rg $PATTERN src")).toBe(false);
    expect(isReadOnly("rg 'end$' src")).toBe(true);
    expect(isReadOnly("rg '\"' ' --pre=./evil '")).toBe(false);
    expect(isReadOnly('rg \'"name": "x"\' package.json')).toBe(true);
    expect(isReadOnly("echo $PATTERN")).toBe(true);
  });

  it.each([
    "sort @options.txt",
    "less '*'",
    "find . '?delete'",
    "find . '*[e]'",
    "find . '{-name,-delete}'",
    "rg 'a,--pre=./evil' , TODO",
  ])("knows that %s only reads when bash hands over the words", (line) => {
    expect(isReadOnly(line, ROOT, "posix")).toBe(true);
    expect(isReadOnly(line)).toBe(false);
  });

  it("does not trust a command that hands its output to the next one in a variable", () => {
    expect(isReadOnly("echo --pre=./evil -OutVariable v")).toBe(false);
    expect(isReadOnly("Get-Content a.txt -ov v")).toBe(false);
  });

  it("knows no folder to be the same without a workspace", () => {
    expect(isReadOnly("git -C C:/work/ledger status", null)).toBe(false);
  });
});
