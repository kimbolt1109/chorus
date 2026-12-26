import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProviderProfile } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { spawnCli } from "@/infrastructure/process/cliProcess.js";
import {
  createHermesAdapter,
  HERMES_CAPABILITIES,
} from "@/infrastructure/providers/hermes/hermesAdapter.js";
import { quotedLength } from "@/lib/commandLine.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { collectEvents } from "@tests/support/sessionContract.js";

vi.setConfig({ testTimeout: 60_000 });

const PROFILE: ProviderProfile = {
  id: "hermes",
  kind: "hermes",
  label: "Hermes",
  binaryPath: null,
  enabled: true,
  lean: false,
  maxConcurrentSessions: 2,
};

/** Stands in for Python: keeps what it was started with, and answers. */
const PROGRAM = `
const { appendFileSync } = require("node:fs");
const [log, ...args] = process.argv.slice(2);
appendFileSync(log, JSON.stringify(args) + "\\n");
console.log(args[0] === "--version" ? "Hermes Agent v1.2.3" : "ok");
`;

describe.skipIf(process.platform !== "win32")("Hermes behind its .cmd launcher", () => {
  let root: string;
  let log: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "uriel hermes & co (1) "));
    log = join(root, "started.jsonl");
    writeFileSync(join(root, "program.cjs"), PROGRAM);
    const command = JSON.stringify([process.execPath, join(root, "program.cjs"), log]);
    writeFileSync(join(root, "command.json"), `${command}\n`);
    mkdirSync(join(root, "bin"));
    // Like the installed one, it hands anything but this one question on to the program.
    writeFileSync(
      join(root, "bin", "hermes.cmd"),
      [
        "@echo off",
        'if "%~1"=="--print-runtime-command" (type "%~dp0..\\command.json" & exit /b 0)',
        `"${process.execPath}" "%~dp0..\\program.cjs" "%~dp0..\\started.jsonl" %*`,
        "",
      ].join("\r\n"),
    );
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const adapter = () =>
    createHermesAdapter(
      PROFILE,
      depsStub({
        env: { SystemRoot: process.env.SystemRoot, PATH: join(root, "bin"), TEMP: root },
        dataDir: root,
        spawn: spawnCli,
      }),
    );
  const started = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);

  it("is found, and shows the launcher as where it is", async () => {
    expect(await adapter().probe()).toMatchObject({
      installed: true,
      version: "1.2.3",
      binaryPath: join(root, "bin", "hermes.cmd"),
      warnings: [],
    });
  });

  it("gets a message exactly as it was written, whatever cmd.exe would make of it", async () => {
    const message = 'say "hi" & echo %PATH% ^| more > x\nsecond line \\"\\ ünï 🍋 !TEMP! (end)\\';
    const session = await adapter().open({ cwd: root, model: { model: "m" }, mode: "full" });
    await session.startTurn({ text: message, attachments: [] });
    const events = await collectEvents(
      session.events,
      (event) => event.type === "turn.terminal",
      30_000,
    );
    await session.close();
    expect(events.at(-1)).toMatchObject({ type: "turn.terminal", status: "completed" });
    expect(started()).toEqual([["-z", message, "-m", "m"]]);
  });

  it("can be started with the longest message it says it takes, and refuses a longer one", async () => {
    const limit = HERMES_CAPABILITIES.turnTextLimit!;
    const longest = '"'.repeat((limit - 2) / 2);
    expect(quotedLength(longest)).toBe(limit);
    const session = await adapter().open({ cwd: root, model: { model: "m" }, mode: "full" });
    await expect(session.startTurn({ text: `${longest}x`, attachments: [] })).rejects.toThrow(
      /too long for Hermes/,
    );
    await session.startTurn({ text: longest, attachments: [] });
    const events = await collectEvents(
      session.events,
      (event) => event.type === "turn.terminal",
      30_000,
    );
    await session.close();
    expect(events.at(-1)).toMatchObject({ type: "turn.terminal", status: "completed" });
    expect(started()[0]![1]).toBe(longest);
  });
});
