import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { commandStart } from "@/infrastructure/process/commandStart.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "uriel command start-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(path: string, text = ""): string {
  const file = join(root, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
  return file;
}

describe.runIf(process.platform === "win32")("commandStart on Windows", () => {
  const env = () => ({ Path: [join(root, "first"), join(root, "second")].join(delimiter) });

  it("takes the first folder of PATH that has the program with any extension", () => {
    put("first/tool.cmd");
    put("second/tool.exe");
    expect(commandStart("tool", [], env()).args.join(" ")).toMatch(/first\\tool\.cmd/i);

    put("second/other.exe");
    expect(commandStart("other", ["a"], env())).toEqual({
      command: expect.stringMatching(/second\\other\.exe$/i) as string,
      args: ["a"],
    });
  });

  it("never finds a program in the working folder or by a relative path", () => {
    put("here/tool.exe");
    const before = process.cwd();
    process.chdir(join(root, "here"));
    try {
      for (const command of ["tool", "tool.exe", ".\\tool.exe", "./tool"]) {
        expect(() => commandStart(command, [], { PATH: `.${delimiter}` })).toThrow("was not found");
      }
    } finally {
      process.chdir(before);
    }
  });

  it.each(["plain", "node_modules/.bin"])(
    "hands a batch file in %s its arguments as they are",
    (folder) => {
      const script = put("echo args.mjs", "console.log(JSON.stringify(process.argv.slice(2)))");
      const file = put(
        `${folder}/tool & co.cmd`,
        `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`,
      );
      const args = ["two words", 'a "quote"', "%PATH%", "a&b|c", "^", "ends\\", "", "!x!", "(y)"];
      const start = commandStart(file, args, env());
      const { stdout } = spawnSync(start.command, start.args, {
        windowsVerbatimArguments: start.windowsVerbatimArguments,
        encoding: "utf8",
      });
      expect(JSON.parse(stdout)).toEqual(args);
    },
  );
});

describe("commandStart elsewhere", () => {
  it("leaves the search to the system", () => {
    expect(commandStart("npx", ["-y", "tool"], {}, "linux")).toEqual({
      command: "npx",
      args: ["-y", "tool"],
    });
  });
});
