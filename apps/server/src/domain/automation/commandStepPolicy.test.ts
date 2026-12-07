import { describe, expect, it } from "vitest";

import { commandStepProblem, placeholderNote } from "./commandStepPolicy.js";

describe("commandStepProblem", () => {
  it.each([
    ["echo %CHORUS_INPUT%"],
    ["echo %chorus_input%"],
    ["echo %CHORUS_INPUT:~0,5%"],
    ["echo %%CHORUS_INPUT%%"],
    ["node build.js --note=%CHORUS_PREV_OUTPUT%"],
    ["echo %CHORUS_STEP_BUILD_OUTPUT%"],
  ])("refuses %s on Windows because cmd.exe expands it before parsing", (command) => {
    const problem = commandStepProblem(command, "win32");

    expect(problem).toContain("cmd.exe expands %VAR% before it parses");
    expect(problem).toContain("$env:CHORUS_INPUT");
    expect(problem).toContain("env.CHORUS_INPUT");
    expect(problem).toContain('os.environ["CHORUS_INPUT"]');
  });

  it("allows reading the variables inside the program on Windows", () => {
    expect(
      commandStepProblem(`node -e "process.stdout.write(process.env.CHORUS_INPUT)"`, "win32"),
    ).toBeNull();
    expect(commandStepProblem("powershell -Command $env:CHORUS_INPUT", "win32")).toBeNull();
  });

  it("allows other percent variables on Windows", () => {
    expect(commandStepProblem("echo %PATH% %USERPROFILE%", "win32")).toBeNull();
  });

  it("does not restrict POSIX shells, which only expand $VAR", () => {
    expect(commandStepProblem("echo %CHORUS_INPUT%", "linux")).toBeNull();
    expect(commandStepProblem('echo "$CHORUS_INPUT"', "darwin")).toBeNull();
  });
});

describe("placeholderNote", () => {
  it("tells POSIX authors to read the variable quoted", () => {
    const note = placeholderNote("linux");

    expect(note).toContain('"$CHORUS_INPUT"');
    expect(note).not.toContain("$env:");
  });

  it("tells Windows authors to read the variable inside the program", () => {
    const note = placeholderNote("win32");

    expect(note).toContain("read it inside the program");
    expect(note).toContain("$env:CHORUS_INPUT");
    expect(note).not.toContain('"$CHORUS_INPUT"');
  });
});
