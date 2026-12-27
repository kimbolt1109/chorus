import { describe, expect, it } from "vitest";

import { checkExcerpt, shortenCheck } from "./checkExcerpt.js";

const BUDGET = 4_000;
const NOTE = /^\((\d+) lines? left out\)$/;
const rows = (count: number, line: (i: number) => string): string[] =>
  Array.from({ length: count }, (_, i) => line(i));

/** Small random numbers that are the same in every run. */
function randomNumbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return (state >>> 8) % below;
  };
}

/** Where each printed line stood in the output; -1 for a note. */
function linesShown(text: string, lines: readonly string[]): number[] {
  let at = 0;
  return text.split("\n").map((line) => {
    const note = NOTE.exec(line);
    if (note !== null) {
      at += Number(note[1]);
      return -1;
    }
    expect(lines[at]!.startsWith(line.length > 400 ? line.slice(0, 400) : line)).toBe(true);
    at += 1;
    return at - 1;
  });
}

describe("checkExcerpt on any output", () => {
  const random = randomNumbers(7);
  const KINDS = [
    (i: number) => `✓ passes ${i}`,
    (i: number) => `error: thing ${i} is broken`,
    (i: number) => `   Compiling part ${i}`,
    () => "",
    (i: number) => `noise ${i} ${"x".repeat(random(700))}`,
    (i: number) => `test case_${i} ... ok`,
  ];
  const outputs = Array.from({ length: 300 }, () =>
    rows(random(400) + 1, (i) => KINDS[random(KINDS.length)]!(i)),
  );

  it("never exceeds the budget, keeps the order and counts every line it leaves out", () => {
    for (const lines of outputs) {
      const budget = 600 + random(6_000);
      const stdoutLines = random(3) === 0 ? 0 : random(lines.length);
      const stderrStart = lines.slice(0, stdoutLines).join("\n").length + 1;
      const excerpt = checkExcerpt(
        lines.join("\n"),
        budget,
        stdoutLines === 0 ? undefined : stderrStart,
      );
      expect(excerpt.text.length).toBeLessThanOrEqual(budget);
      if (!excerpt.cut) continue;
      const shown = linesShown(excerpt.text, lines);
      const leftOut = excerpt.text
        .split("\n")
        .reduce((sum, line) => sum + Number(NOTE.exec(line)?.[1] ?? 0), 0);
      expect(shown.filter((at) => at >= 0).length + leftOut).toBe(lines.length);
    }
  });

  it("keeps every line of the end worth three quarters of the budget, passed tests aside", () => {
    for (const lines of outputs) {
      const { text, cut } = checkExcerpt(lines.join("\n"), BUDGET);
      if (!cut) continue;
      const shown = new Set(linesShown(text, lines));
      let left = BUDGET * 0.75 - 60;
      for (let i = lines.length - 1; i >= 0 && left > 0; i -= 1) {
        if (/^✓|\.\.\. ok$/.test(lines[i]!)) continue;
        left -= Math.min(lines[i]!.length, 403) + 29;
        if (left > 0) expect(shown.has(i)).toBe(true);
      }
    }
  });

  it("returns an output that fits as it is, without its colours", () => {
    const text = "one\n\nerror: two\n✓ three";
    expect(checkExcerpt(text, BUDGET)).toEqual({ text, cut: false });
    expect(checkExcerpt("\u001b[31merror\u001b[0m: red\r\nnext", BUDGET).text).toBe(
      "error: red\nnext",
    );
  });
});

describe("checkExcerpt on what real tools print", () => {
  const cases: Record<string, { lines: string[]; first: string }> = {
    "cargo with a warning for each file": {
      lines: [
        "error[E0308]: mismatched types",
        "  --> src/lib.rs:4:5",
        ...rows(200, (i) => `warning: unused variable: \`v${i}\`\n  --> src/part_${i}.rs:3:9\n`),
        "error: could not compile `app` (lib) due to 1 previous error; 200 warnings emitted",
      ],
      first: "mismatched types",
    },
    "tsc with errors that follow from the first": {
      lines: [
        "src/model.ts(3,10): error TS2304: Cannot find name 'strin'.",
        ...rows(
          150,
          (i) =>
            `src/use${i}.ts(${i},7): error TS2345: Argument of type 'A${i}' is not assignable.`,
        ),
        "Found 151 errors in 151 files.",
      ],
      first: "'strin'",
    },
    "eslint with many warnings": {
      lines: [
        "src/a.ts",
        "  4:7  error  'unused' is defined but never used  no-unused-vars",
        ...rows(180, (i) => `  ${i}:1  warning  Unexpected console statement  no-console`),
        "✖ 181 problems (1 error, 180 warnings)",
      ],
      first: "'unused' is defined",
    },
    "vitest with twelve failures": {
      lines: [
        ...rows(300, (i) => ` ✓ src/part${i}.test.ts (4 tests) 3ms`),
        ...rows(12, (i) =>
          [
            ` FAIL  src/f${i}.test.ts > adds ${i}`,
            `AssertionError: expected ${i} to be ${i + 1}`,
            ...rows(16, (j) => `     ${j}| const line${j} = ${i};`),
          ].join("\n"),
        ),
        " Test Files  12 failed | 300 passed (312)",
      ],
      first: "expected 0 to be 1",
    },
    "a long service log": {
      lines: [
        ...rows(200, (i) => `INFO request ${i} served`),
        "panic: nil map in handler",
        ...rows(900, (i) => `INFO request ${i + 200} served in ${i} ms`),
        "exit status 1",
      ],
      first: "panic: nil map",
    },
  };

  it.each(Object.entries(cases))("shows where it began: %s", (_name, { lines, first }) => {
    const output = lines.join("\n");
    expect(output.slice(-BUDGET)).not.toContain(first);
    const { text, cut } = checkExcerpt(output, BUDGET);
    expect(cut).toBe(true);
    expect(text).toContain(first);
    expect(text).toContain(lines.at(-1));
  });

  it("does not hide the last test that began, though it reads like one that passed", () => {
    const lines = rows(400, (i) => `=== RUN   TestPart${i}`);
    expect(checkExcerpt(lines.join("\n"), 1_000).text).toContain("=== RUN   TestPart399");
  });

  it("does not take a test's name behind a package prefix for a failure", () => {
    const passed = rows(300, (i) => `packages/core test: ✓ handles error ${i}`);
    const { text } = checkExcerpt(["error: first", ...passed].join("\n"), 1_000);
    expect(text.startsWith("error: first\n")).toBe(true);
  });

  it("shows both ends of a very long line, never half of a character", () => {
    const long = `${"e".repeat(399)}\u{1F600}${"z".repeat(50_000)}${"\u{1F600}".repeat(400)}`;
    for (const budget of [1_000, 1_001]) {
      const { text } = checkExcerpt(`${long}\nend`, budget);
      expect(text).toMatch(/^e{399}\.\.\.(?:\u{1F600})+\nend$/u);
      expect(text.length).toBeGreaterThan(budget - 40);
      expect(text.length).toBeLessThanOrEqual(budget);
    }
  });

  describe("a report on one line", () => {
    /** What `eslint -f json` prints: every fourth file has an error. */
    const report = (files: number) =>
      JSON.stringify(
        rows(files, (i) => `src/file${i}.ts`).map((filePath, i) => ({
          filePath,
          messages: i % 4 === 3 ? [{ ruleId: "no-undef", message: `'unused${i}' is wrong` }] : [],
          errorCount: i % 4 === 3 ? 1 : 0,
        })),
      );
    const failuresShown = (text: string) => new Set(text.match(/'unused\d+' is wrong/g)).size;
    const before = rows(300, (i) => `building module ${i}\n`).join("");
    const cases = [40, 60, 1_000].flatMap((files) =>
      ["", before].flatMap((start) =>
        ["", "\n ELIFECYCLE  Command failed with exit code 1."].map(
          (end) => `${start}${report(files)}${end}`,
        ),
      ),
    );

    it("shows as many failures as the plain end of the output did", () => {
      for (const output of cases) {
        const { text } = checkExcerpt(output, BUDGET);
        expect(text.length).toBeLessThanOrEqual(BUDGET);
        expect(text.length).toBeGreaterThan(Math.min(output.length - 1, BUDGET * 0.9));
        const plain = failuresShown(output.slice(-BUDGET));
        expect(plain).toBeGreaterThan(5);
        expect(failuresShown(text)).toBeGreaterThanOrEqual(plain);
      }
    });

    it("does so beside a talkative stderr too, and in a second, smaller cut", () => {
      const stdout = `${report(1_000)}\n`;
      const stderr = rows(200, (i) => `(node:12) DeprecationWarning: option ${i} goes`).join("\n");
      const first = checkExcerpt(stdout + stderr, BUDGET, stdout.length);
      expect(failuresShown(first.text)).toBeGreaterThan(3);
      const second = checkExcerpt(checkExcerpt(report(1_000), BUDGET).text, 1_500);
      expect(failuresShown(second.text)).toBeGreaterThan(3);
      expect(second.text.length).toBeLessThanOrEqual(1_500);
    });
  });
});

describe("checkExcerpt with two streams", () => {
  const stdout = `${rows(6, (i) => `src/m${i}.ts: error 'unused${i}'`).join("\n")}\n6 problems\n`;
  const stderr = rows(200, (i) => `(node:12) DeprecationWarning: option ${i} goes away`).join("\n");

  it("shows the end of both, however much stderr says", () => {
    const { text, stderrStart } = checkExcerpt(stdout + stderr, BUDGET, stdout.length);
    expect(text).toContain("6 problems");
    expect(text).toContain("option 199 goes away");
    expect(text.slice(stderrStart)).not.toContain("6 problems");
    expect(text.slice(0, stderrStart)).not.toContain("option 199");
  });

  it("splits a second cut the same way, and adds up what both left out", () => {
    const first = checkExcerpt(stdout + stderr, BUDGET, stdout.length);
    const second = checkExcerpt(first.text, 1_200, first.stderrStart);
    expect(second.text.length).toBeLessThanOrEqual(1_200);
    expect(second.text).toContain("6 problems");
    expect(second.text).toContain("option 199 goes away");
    const all = `${stdout}${stderr}`.split("\n");
    expect(
      linesShown(second.text, all).filter((at) => at >= 0).length +
        [...second.text.matchAll(/\((\d+) lines? left out\)/g)].reduce(
          (n, m) => n + Number(m[1]),
          0,
        ),
    ).toBe(all.length);
  });

  it("says where stderr begins in an output that fits", () => {
    expect(checkExcerpt("out\nerr", BUDGET, 4)).toEqual({
      text: "out\nerr",
      cut: false,
      stderrStart: 4,
    });
  });
});

describe("shortenCheck", () => {
  const output = ["error: first", ...rows(200, (i) => `note ${i}`), "1 failed"].join("\n");

  it("shows where a failed check began, and says that something is left out", () => {
    const check = shortenCheck({ command: "make", passed: false, tail: output }, 600);
    expect(check).toMatchObject({ command: "make", passed: false, cut: true });
    expect(check.tail).toMatch(/^error: first\n[\s\S]*1 failed$/);
  });

  it("keeps the plain end of a passed one", () => {
    const check = { command: "make", passed: true, tail: output };
    expect(shortenCheck(check, 300)).toEqual({ ...check, tail: output.slice(-300) });
  });

  it("still says so when what was cut before now fits", () => {
    const seen = { tail: "one\n1 failed", cut: true, stderrStart: 4 };
    const check = { command: "make", passed: false, ...seen };
    expect(shortenCheck(check, 300)).toEqual(check);
    expect(shortenCheck({ ...check, cut: undefined }, 300)).not.toHaveProperty("cut");
  });
});
