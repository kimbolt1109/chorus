import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProviderProfile } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { SpawnCliOptions } from "@/infrastructure/process/cliProcess.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";

import { findHermes, HermesPrograms, parseRuntimeCommand } from "./hermesLauncher.js";

const profile = (binaryPath: string | null): ProviderProfile => ({
  id: "hermes",
  kind: "hermes",
  label: "Hermes",
  binaryPath,
  enabled: true,
  lean: false,
  maxConcurrentSessions: 2,
});

describe("the Hermes launcher", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "uriel-hermes-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Programs whose launcher prints `line` and exits with `code`; keeps how it was started. */
  function answering(line: string, code = 0) {
    const started: SpawnCliOptions[] = [];
    const deps = depsStub({
      env: { SYSTEMROOT: "C:\\Windows" },
      spawn: (options) => {
        started.push(options);
        return {
          pid: 1,
          lines: (async function* () {
            yield line;
          })(),
          write: () => undefined,
          closeStdin: () => undefined,
          stderrTail: () => "",
          exited: Promise.resolve({ code, signal: null }),
          terminate: () => Promise.resolve({ code, signal: null }),
        };
      },
    });
    return { started, programs: new HermesPrograms(deps, 1_000) };
  }

  it("is asked once for the program it starts, until it changes", async () => {
    const launcher = join(dir, "hermes.cmd");
    writeFileSync(launcher, "");
    const { started, programs } = answering(JSON.stringify([process.execPath, "-I", "-c", "go"]));

    const program = { command: process.execPath, args: ["-I", "-c", "go"] };
    expect(await programs.resolve(launcher)).toEqual(program);
    expect(await programs.resolve(launcher)).toEqual(program);
    expect(started).toHaveLength(1);
    expect(started[0]!.args.at(-1)).toBe(`""${launcher}" --print-runtime-command"`);

    utimesSync(launcher, new Date(0), new Date(0));
    await programs.resolve(launcher);
    expect(started).toHaveLength(2);
  });

  it("gives no program when it fails, and is asked again the next time", async () => {
    const launcher = join(dir, "hermes.cmd");
    writeFileSync(launcher, "");
    const { started, programs } = answering(JSON.stringify([process.execPath]), 1);
    expect(await programs.resolve(launcher)).toBeNull();
    expect(await programs.resolve(launcher)).toBeNull();
    expect(started).toHaveLength(2);
  });

  it("is never started from a path that cmd.exe would change", async () => {
    const { started, programs } = answering("[]");
    const launcher = join(dir, "%USERNAME%.cmd");
    writeFileSync(launcher, "");
    expect(await programs.resolve(launcher)).toBeNull();
    expect(await programs.resolve(join(dir, "missing.cmd"))).toBeNull();
    expect(started).toEqual([]);
  });

  it("is not needed for a program", async () => {
    const { started, programs } = answering("[]");
    expect(await programs.resolve("/opt/hermes")).toEqual({ command: "/opt/hermes", args: [] });
    expect(started).toEqual([]);
  });

  it("must name a program that exists and needs no shell", () => {
    const script = join(dir, "other.cmd");
    writeFileSync(script, "");
    const command = JSON.stringify([process.execPath, "-c"]);
    expect(parseRuntimeCommand(["Checking...", command, ""])).toEqual({
      command: process.execPath,
      args: ["-c"],
    });
    for (const line of [
      "",
      "hermes",
      "[]",
      '{"a":1}',
      '["python"]',
      '["C:/no/python.exe"]',
      "[1]",
    ]) {
      expect(parseRuntimeCommand([line])).toBeNull();
    }
    expect(parseRuntimeCommand([JSON.stringify([script])])).toBeNull();
    expect(parseRuntimeCommand([])).toBeNull();
  });

  it.skipIf(process.platform !== "win32")("is found on PATH when there is no program", () => {
    const deps = { env: { Path: dir } };
    expect(findHermes(profile(null), deps)).toBeNull();
    writeFileSync(join(dir, "hermes.ps1"), "");
    expect(findHermes(profile(null), deps)).toBeNull();
    writeFileSync(join(dir, "hermes.cmd"), "");
    expect(findHermes(profile(null), deps)).toBe(join(dir, "hermes.cmd"));
    writeFileSync(join(dir, "hermes.exe"), "");
    expect(findHermes(profile(null), deps)).toBe(join(dir, "hermes.exe"));
    expect(findHermes(profile("D:/own/hermes.cmd"), deps)).toBe("D:/own/hermes.cmd");
    expect(findHermes(profile(""), deps)).toBeNull();
  });
});
