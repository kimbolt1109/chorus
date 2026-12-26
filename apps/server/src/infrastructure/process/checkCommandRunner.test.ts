import { afterEach, describe, expect, it } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { createCheckCommandRunner } from "./checkCommandRunner.js";

afterEach(() => {
  removeTempDirs();
});

describe("ShellCheckCommandRunner", () => {
  it("runs a passing shell command and captures stdout and stderr", async () => {
    const cwd = createTempDir("chorus check ");
    const runner = createCheckCommandRunner({ env: { ...process.env } });
    const command = `${JSON.stringify(process.execPath)} -e "console.log('ok-out'); console.error('ok-err')"`;

    const result = await runner.run(cwd, command);

    expect(result.command).toBe(command);
    expect(result.passed).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.tail).toContain("ok-out");
    expect(result.tail).toContain("ok-err");
  });

  it("reports non-zero exit code as failed", async () => {
    const cwd = createTempDir("chorus check ");
    const runner = createCheckCommandRunner({ env: { ...process.env } });
    const command = `${JSON.stringify(process.execPath)} -e "console.error('boom'); process.exit(3)"`;

    const result = await runner.run(cwd, command);

    expect(result.passed).toBe(false);
    expect(result.exitCode).toBe(3);
    expect(result.tail).toContain("boom");
  });

  it("keeps only the bounded tail of large output", async () => {
    const cwd = createTempDir("chorus check ");
    const runner = createCheckCommandRunner({ env: { ...process.env }, maxTailBytes: 256 });
    const command = `${JSON.stringify(process.execPath)} -e "for (let i = 0; i < 200; i++) console.log('line-' + i + '-' + 'x'.repeat(20))"`;

    const result = await runner.run(cwd, command);

    expect(result.passed).toBe(true);
    expect(Buffer.byteLength(result.tail, "utf8")).toBeLessThanOrEqual(256);
    expect(result.tail).toContain("line-199-");
    expect(result.tail).not.toContain("line-0-");
  });

  it("terminates the command when it exceeds timeoutMs", async () => {
    const cwd = createTempDir("chorus check ");
    const runner = createCheckCommandRunner({
      env: { ...process.env },
      timeoutMs: 250,
      terminateGraceMs: 200,
    });
    const command = `${JSON.stringify(process.execPath)} -e "setTimeout(() => {}, 30000)"`;

    const result = await runner.run(cwd, command);

    expect(result.passed).toBe(false);
    expect(result.exitCode).toBeNull();
    expect(result.tail).toContain("timed out");
    expect(result.timedOut).toBe(true);
  });

  it("terminates the command when the AbortSignal aborts", async () => {
    const cwd = createTempDir("chorus check ");
    const runner = createCheckCommandRunner({
      env: { ...process.env },
      timeoutMs: 30_000,
      terminateGraceMs: 200,
    });
    const controller = new AbortController();
    const command = `${JSON.stringify(process.execPath)} -e "console.log('started'); setTimeout(() => {}, 30000)"`;

    const pending = runner.run(cwd, command, controller.signal);
    setTimeout(() => controller.abort(), 200);

    const result = await pending;

    expect(result.passed).toBe(false);
    expect(result.exitCode).toBeNull();
    expect(result.tail).toContain("aborted");
  });

  it("short-circuits immediately when given an already-aborted signal", async () => {
    const cwd = createTempDir("chorus check ");
    const runner = createCheckCommandRunner({ env: { ...process.env } });
    const controller = new AbortController();
    controller.abort();

    const result = await runner.run(cwd, "echo should-not-run", controller.signal);

    expect(result.passed).toBe(false);
    expect(result.exitCode).toBeNull();
    expect(result.tail).toContain("aborted");
  });

  it("matches comspec case-insensitively on win32", async () => {
    if (process.platform !== "win32") return;
    const cwd = createTempDir("chorus check ");
    const realComspec =
      Object.entries(process.env).find(([k]) => k.toLowerCase() === "comspec")?.[1] ?? "cmd.exe";
    const envWithoutComspec = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => k.toLowerCase() !== "comspec"),
    );
    const runner = createCheckCommandRunner({
      env: { ...envWithoutComspec, comspec: realComspec },
      platform: "win32",
    });

    const result = await runner.run(cwd, "echo case-insensitive-comspec");
    expect(result.passed).toBe(true);
    expect(result.tail).toContain("case-insensitive-comspec");
  });
});
