import { describe, expect, it } from "vitest";

import { failsTheSameWay, withoutFolders } from "./checkFailure.js";

const ESC = String.fromCharCode(27);
const TASK = "C:\\work trees\\team-1\\alpha-w1-aaaa1111";
const BASE = "C:\\work trees\\team-1\\baseline-bbbb2222";
const FOLDERS = [TASK, BASE];

const same = (task: string, base: string) => failsTheSameWay(task, base, FOLDERS);

const vitestRun = (input: { folder: string; time: string; failing: string[]; passed: number }) =>
  [
    ` RUN  v3.2.4 ${input.folder.replaceAll("\\", "/")}`,
    ` ✓ src/other.test.ts (${input.passed} tests) ${input.time}`,
    ...input.failing.map((name) => `   × ${name} ${input.time}`),
    "⎯⎯⎯⎯⎯⎯⎯ Failed Tests ⎯⎯⎯⎯⎯⎯⎯",
    ...input.failing.flatMap((name) => [
      ` FAIL  src/math.test.ts > ${name}`,
      "AssertionError: expected 3 to be 2 // Object.is equality",
      ` ❯ ${input.folder}\\src\\math.test.ts:5:21`,
    ]),
    ` Test Files  1 failed | 1 passed (2)`,
    `      Tests  ${input.failing.length} failed | ${input.passed} passed (${input.failing.length + input.passed})`,
    "   Start at  10:41:07",
    `   Duration  ${input.time} (transform 32ms, setup 0ms)`,
    " ELIFECYCLE  Test failed. See above for more details.",
  ].join("\n");

describe("failsTheSameWay", () => {
  it("tells a missing module on the base apart from a failed assertion in the task", () => {
    const base = [
      "node:internal/modules/cjs/loader:1228",
      "Error: Cannot find module 'dep'",
      `    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)`,
      " ELIFECYCLE  Command failed with exit code 1.",
    ].join("\n");
    const task = [
      "AssertionError: expected 1 to be 2",
      `    at Object.<anonymous> (${TASK}\\check.js:3:8)`,
      " ELIFECYCLE  Command failed with exit code 1.",
    ].join("\n");
    expect(same(task, base)).toBe(false);
  });

  it("sees one failure through other folders, slashes, colours, timings and clocks", () => {
    const base = vitestRun({ folder: BASE, time: "12ms", failing: ["adds"], passed: 3 });
    const task = vitestRun({ folder: TASK, time: "1.48s", failing: ["adds"], passed: 3 })
      .replace("AssertionError", `${ESC}[31m${ESC}[1mAssertionError${ESC}[22m${ESC}[39m`)
      .replace("10:41:07", "10:52:33")
      .replaceAll("\n", "\r\n");
    expect(same(task, base)).toBe(true);
  });

  it("does not excuse an extra failing test", () => {
    const base = vitestRun({ folder: BASE, time: "12ms", failing: ["adds"], passed: 3 });
    const task = vitestRun({
      folder: TASK,
      time: "12ms",
      failing: ["adds", "subtracts"],
      passed: 2,
    });
    expect(same(task, base)).toBe(false);
    // Fixing one of two leaves only failures the base already had.
    expect(same(base, task)).toBe(true);
  });

  it("does not count more passing tests against a task", () => {
    const base = vitestRun({ folder: BASE, time: "12ms", failing: ["adds"], passed: 3 });
    const task = [
      " ✓ raises an error for a missing item 3ms",
      "ok 4 - reports failures",
      "tests/test_errors.py::test_exception_is_raised PASSED [ 50%]",
      vitestRun({ folder: TASK, time: "12ms", failing: ["adds"], passed: 9 }),
    ].join("\n");
    expect(same(task, base)).toBe(true);
  });

  it("counts a failure line as often as it appears", () => {
    const line = "E   assert False";
    expect(same(`${line}\n${line}`, line)).toBe(false);
    expect(same(line, `${line}\n${line}`)).toBe(true);
  });

  it("looks past a package manager's prefix for pass and fail counts", () => {
    const run = (passed: number) =>
      [
        "apps/server test:  × adds 4ms",
        `apps/server test:       Tests  1 failed | ${passed} passed (${passed + 1})`,
      ].join("\n");
    expect(same(run(9), run(3))).toBe(true);
  });

  it("is not fooled by the wrapper lines every failing command prints", () => {
    const wrapped = (file: string) =>
      `${file} is wrong\n ELIFECYCLE  Command failed with exit code 1.`;
    expect(same(wrapped("widget.ts"), wrapped("gadget.ts"))).toBe(false);
  });

  it("compares the whole output when no line names a failure", () => {
    const listing = (folder: string, file: string, time: string) =>
      `Checking ${folder}\\${file}\nCode style issues found\nDone in ${time}`;
    expect(same(listing(TASK, "a.ts", "0.4s"), listing(BASE, "a.ts", "2.1s"))).toBe(true);
    expect(same(listing(TASK, "a.ts", "0.4s"), listing(BASE, "b.ts", "0.4s"))).toBe(false);
    expect(same("", "")).toBe(true);
    expect(same("", "Error: broken")).toBe(false);
  });

  it("knows what Windows says about a command that is not installed", () => {
    const missing = "'vitest' is not recognized as an internal or external command,";
    expect(same(missing, `${missing}\noperable program or batch file.`)).toBe(true);
    expect(same(missing, "AssertionError: expected 1 to be 2")).toBe(false);
  });

  it("excuses a cut output only when the two read the same", () => {
    // The task's new failure was printed first and cut away; only the count still shows it.
    const base = vitestRun({ folder: BASE, time: "12ms", failing: ["adds"], passed: 3 });
    const task = base.replace("Tests  1 failed", "Tests  2 failed");
    expect(same(task, base)).toBe(true);
    expect(failsTheSameWay(task, base, FOLDERS, true)).toBe(false);
    const again = vitestRun({ folder: TASK, time: "1.48s", failing: ["adds"], passed: 3 });
    expect(failsTheSameWay(again, base, FOLDERS, true)).toBe(true);
  });

  it("ignores a process id in a warning", () => {
    const warned = (pid: number) => `(node:${pid}) ExperimentalWarning: unexpected\nError: broken`;
    expect(same(warned(411), warned(9002))).toBe(true);
  });
});

describe("withoutFolders", () => {
  it("writes a folder as a dot however its slashes lean", () => {
    const text = [
      `at ${TASK}\\src\\a.ts`,
      `file:///${TASK.replaceAll("\\", "/")}/b.ts`,
      JSON.stringify(`${TASK}\\c.ts`),
      `${TASK.toLowerCase()}\\d.ts`,
    ].join("\n");
    expect(withoutFolders(text, [TASK])).toBe(
      ["at .\\src\\a.ts", "file:///./b.ts", '".\\\\c.ts"', ".\\d.ts"].join("\n"),
    );
  });

  it("handles a POSIX folder and leaves other text alone", () => {
    expect(withoutFolders("/tmp/a+b/x.js and /tmp/other", ["/tmp/a+b"])).toBe(
      "./x.js and /tmp/other",
    );
    expect(withoutFolders("unchanged", [""])).toBe("unchanged");
  });
});
