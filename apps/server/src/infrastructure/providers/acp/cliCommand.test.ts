import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { spawnCli, type CliProcess } from "@/infrastructure/process/cliProcess.js";
import {
  readCliVersion,
  runCli,
  shortCommand,
  type CliContext,
} from "@/infrastructure/providers/acp/cliCommand.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { nodeScript } from "@tests/support/nodeScript.js";

let root: string;
let started: CliProcess[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "chorus-cli-"));
  started = [];
});
afterEach(async () => {
  for (const proc of started) await proc.terminate(0).catch(() => undefined);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** Deps whose spawn runs `source` as a Node script instead of the requested command. */
function scripted(source: string): AdapterDeps {
  return depsStub({
    dataDir: join(root, "data"),
    spawn: (spec) => {
      const proc = spawnCli({ ...nodeScript(source), cwd: root, env: spec.env });
      started.push(proc);
      return proc;
    },
  });
}

function context(source: string, timeoutMs = 10_000): CliContext {
  return { deps: scripted(source), binary: "agy", profileId: "p", timeoutMs };
}

describe("runCli", () => {
  it("collects stdout lines and the exit status of a short command", async () => {
    const deps = scripted(`console.log("one"); console.log("two"); console.error("warn")`);
    const run = await runCli(deps, shortCommand({ ...context(""), deps }, ["x"]), 10_000);
    expect(run.lines).toEqual(["one", "two"]);
    expect(run.exit?.code).toBe(0);
    expect(run.timedOut).toBe(false);
    expect(run.stderr).toContain("warn");
  });

  it("kills a command that outlives the timeout and says it timed out", async () => {
    const deps = scripted(`setInterval(() => {}, 1000)`);
    const run = await runCli(deps, shortCommand({ ...context(""), deps }, ["x"]), 300);
    expect(run.timedOut).toBe(true);
    expect(run.exit).toBeNull();
    const exit = await started[0]?.exited;
    expect(exit?.code).not.toBe(0);
  });

  it("closes stdin so a command waiting for input does not hang", async () => {
    const deps = scripted(
      `process.stdin.on("end", () => console.log("eof")); process.stdin.resume()`,
    );
    const run = await runCli(deps, shortCommand({ ...context(""), deps }, ["x"]), 10_000);
    expect(run.lines).toEqual(["eof"]);
  });
});

describe("shortCommand", () => {
  it("runs from Chorus's data directory, which it creates, with the caller's environment", () => {
    const deps = depsStub({ dataDir: join(root, "made"), env: { PATH: "p" } });
    const spec = shortCommand({ deps, binary: "C:\\agy.exe", profileId: "p", timeoutMs: 1 }, [
      "usage",
      "--json",
    ]);
    expect(spec).toMatchObject({
      command: "C:\\agy.exe",
      args: ["usage", "--json"],
      cwd: join(root, "made"),
      env: { PATH: "p" },
    });
    expect(existsSync(join(root, "made"))).toBe(true);
  });

  it("prefers the context's own environment", () => {
    const deps = depsStub({ dataDir: root, env: { PATH: "p" } });
    const spec = shortCommand(
      { deps, binary: "x", profileId: "p", timeoutMs: 1, env: { ONLY: "1" } },
      [],
    );
    expect(spec.env).toEqual({ ONLY: "1" });
  });
});

describe("readCliVersion", () => {
  it("finds the version number in the first line", async () => {
    expect(await readCliVersion(context(`console.log("agy version 1.5.25 (build 7)")`))).toEqual({
      version: "1.5.25",
      warnings: [],
    });
  });

  it("returns the whole first line when it has no dotted number", async () => {
    expect((await readCliVersion(context(`console.log("nightly")`))).version).toBe("nightly");
  });

  it("warns, with a redacted stderr tail, when the command fails", async () => {
    const result = await readCliVersion(
      context(`console.error("boom token=abc123"); process.exit(4)`),
    );
    expect(result.version).toBeNull();
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("exit 4");
    expect(result.warnings[0]).not.toContain("abc123");
  });

  it("warns when it prints nothing", async () => {
    const result = await readCliVersion(context(`process.exit(0)`));
    expect(result.version).toBeNull();
    expect(result.warnings[0]).toContain("--version failed");
  });

  it("warns and kills the command when it hangs", async () => {
    const result = await readCliVersion(context(`setInterval(() => {}, 1000)`, 300));
    expect(result).toEqual({
      version: null,
      warnings: ["--version did not finish within 300 ms"],
    });
  });
});
