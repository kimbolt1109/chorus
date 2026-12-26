import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OrcaTerminalAdapter } from "@/infrastructure/timers/orcaTerminal.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

const ECHO_ARGS =
  "require('fs').writeFileSync(process.env.ORCA_TEST_OUT, JSON.stringify(process.argv.slice(2)));" +
  "process.stdout.write('{\"ok\":true}');";

describe.runIf(process.platform === "win32")("an Orca install that only has orca.cmd", () => {
  let dir: string;
  let adapter: OrcaTerminalAdapter;
  let received: string;

  beforeEach(() => {
    dir = join(createTempDir("chorus orca "), "R&D tools");
    mkdirSync(dir);
    received = join(dir, "args.json");
    writeFileSync(join(dir, "echo.cjs"), ECHO_ARGS);
    writeFileSync(
      join(dir, "orca.cmd"),
      `@echo off\r\nset "ORCA_TEST_OUT=%~dp0args.json"\r\n"${process.execPath}" "%~dp0echo.cjs" %*\r\n`,
    );
    adapter = new OrcaTerminalAdapter(join(dir, "orca.cmd"));
  });

  afterEach(removeTempDirs);

  function receivedText(): string | undefined {
    const args = JSON.parse(readFileSync(received, "utf8")) as string[];
    return args[args.indexOf("--text") + 1];
  }

  it.each([
    "continue",
    "x&echo.>marker.txt",
    "x | y > marker.txt < z",
    "a (b) c^d ^& e",
    "ends with a backslash\\",
    "50% done, keep going!",
    "a=b,c;d",
    "한국어 메시지 & 더",
  ])("receives %j unchanged and runs nothing in it", async (message) => {
    await adapter.sendMessage("term_1", message);

    expect(receivedText()).toBe(message);
    expect(existsSync("marker.txt")).toBe(false);
  });

  it.each([
    ["a double quote", 'say " & echo hit>marker.txt & rem '],
    ["a pair of double quotes", 'say "hi" now'],
    ["a variable", "look at %PATH% now"],
    ["a line break", "first\necho hit>marker.txt"],
  ])(
    "is not started for a message with %s, and the error says what to do",
    async (_what, message) => {
      rmSync(received, { force: true });

      await expect(adapter.sendMessage("term_1", message)).rejects.toThrow(
        /orca\.cmd cannot safely pass on .*double quotes.*APP_ORCA_CLI_PATH/s,
      );

      expect(existsSync(received)).toBe(false);
      expect(existsSync("marker.txt")).toBe(false);
    },
  );

  it("still lists its terminals", async () => {
    await expect(adapter.listTerminals()).resolves.toEqual([]);
  });
});
