import { describe, expect, it } from "vitest";

import { unwrapShellCommand, wrappingShell } from "./shellCommand.js";

const WINDOWS_POWERSHELL =
  '"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe"';

describe("unwrapShellCommand", () => {
  it.each([
    ["bash -lc 'rg -l TODO | xargs rm'", "rg -l TODO | xargs rm"],
    ["/bin/bash -c 'ls -la'", "ls -la"],
    ["zsh -lc ls", "ls"],
    ["sh -c 'a\nb'", "a\nb"],
    ["\"C:\\\\Program Files\\\\Git\\\\bin\\\\bash.exe\" -lc 'git push'", "git push"],
    ["powershell.exe -Command 'echo yes'", "echo yes"],
    ["pwsh -NoLogo -NoProfile -Command 'Get-Date'", "Get-Date"],
    ["C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -c 'Get-Date'", "Get-Date"],
    ["\"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe\" -Command 'Get-Date'", "Get-Date"],
    [WINDOWS_POWERSHELL + " -Command 'echo hello > approved.txt'", "echo hello > approved.txt"],
    [
      '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Content \\"a b.txt\\""',
      'Get-Content "a b.txt"',
    ],
  ])("removes the wrapper from %s", (wrapped, script) => {
    expect(unwrapShellCommand(wrapped)).toBe(script);
  });

  it.each([
    "git status",
    "bash script.sh",
    "bash -lc 'echo a' 'b'",
    "bash -lc 'echo a' && rm -rf ~",
    "bash -lc 'echo a'; rm -rf ~",
    "bash -lc 'unfinished",
    'bash -lc "echo $HOME"',
    "bash -lc ''",
    "bash -x -c 'ls'",
    "bash --rcfile evil.sh -c 'ls'",
    "powershell.exe -ExecutionPolicy Bypass -Command 'Get-Date'",
    "powershell.exe -Command 'echo ''hi'''",
    "powershell.exe -EncodedCommand ZQBjAGgAbwA=",
    "PATH=evil bash -lc 'ls'",
    "sudo bash -lc 'ls'",
    "",
    // A program that only has a shell's name can be one the agent wrote.
    "./bash -lc 'git status'",
    "bin/bash -lc 'git status'",
    "/work/project/bash -lc 'git status'",
    "/usr/bin/../../work/bash -lc 'git status'",
    "C:/w/.cache/pwsh.exe -Command 'git status'",
    ".\\powershell.exe -Command 'git status'",
    "\"C:/Program Files/Git/../../w/bash.exe\" -lc 'git status'",
    "D:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -Command 'git status'",
    "//server/bin/bash -lc 'git status'",
  ])("shows %s as it is", (command) => {
    expect(unwrapShellCommand(command)).toBe(command);
  });

  it("gives back every script that Codex quotes for display", () => {
    const random = seeded(7);
    const alphabet = [..."ab c'\"\\$`^!|&;<>(){}*?~\n\r\té-./:@]_+0"];
    for (let round = 0; round < 500; round += 1) {
      const script =
        "x" +
        Array.from(
          { length: Math.floor(random() * 24) },
          () => alphabet[Math.floor(random() * alphabet.length)],
        ).join("");
      expect(unwrapShellCommand(`/bin/bash -lc ${shlexQuote(script)}`)).toBe(script);
      expect(unwrapShellCommand(`${WINDOWS_POWERSHELL} -Command ${shlexQuote(script)}`)).toBe(
        script,
      );
    }
  });
});

/** The quoting rules of the Rust crate `shlex` 1.3, which Codex joins its command lines with. */
function shlexQuote(word: string): string {
  let out = "";
  let rest = word;
  while (rest !== "") {
    const [bare = ""] = /^[\w+\-./:@\]]*/.exec(rest) ?? [];
    const [single = ""] = /^\^?[^'^\\]*/.exec(rest) ?? [];
    const [double = ""] = /^[^`$!^]*/.exec(rest) ?? [];
    const length = Math.max(bare.length, single.length, double.length);
    const chunk = rest.slice(0, length);
    rest = rest.slice(length);
    if (bare.length === length) out += chunk;
    else if (single.length === length) out += `'${chunk}'`;
    else out += `"${chunk.replace(/["\\]/g, "\\$&")}"`;
  }
  return out;
}

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

describe("wrappingShell", () => {
  it.each([
    ["bash -lc 'git status'", "posix"],
    ["/bin/zsh -lc 'git status'", "posix"],
    ["powershell.exe -Command 'git status'", "powershell"],
    ["pwsh -NoProfile -c 'git status'", "powershell"],
    ["git status", undefined],
    ["cmd.exe /c 'git status'", undefined],
    ["./bash -lc 'git status'", undefined],
    ["bash -lc 'git status' extra", undefined],
  ])("says which shell reads the script of %s", (command, shell) => {
    expect(wrappingShell(command)).toBe(shell);
  });
});
