import { checkExcerpt } from "@chorus/core";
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
    expect(result.durationMs).toBeGreaterThan(0);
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

  it("says why a command could not start", async () => {
    const cwd = createTempDir("chorus check ");
    const runner = createCheckCommandRunner({ env: { ...process.env } });

    const result = await runner.run(cwd, "exit 0", {
      env: { BROKEN: `a${String.fromCharCode(0)}b` },
    });

    expect(result).toMatchObject({ passed: false, exitCode: null });
    expect(result.error).toMatch(/^could not start .*ERR_INVALID_ARG_VALUE$/u);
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

  it("keeps far more than the tail to compare runs with, and says when even that was cut", async () => {
    const cwd = createTempDir("chorus check ");
    const command = `${JSON.stringify(process.execPath)} -e "for (let i = 0; i < 200; i++) console.log('line-' + i + '-' + 'x'.repeat(20))"`;
    const env = { ...process.env };

    const whole = await createCheckCommandRunner({ env, maxTailBytes: 256 }).run(cwd, command);
    const cut = await createCheckCommandRunner({
      env,
      maxTailBytes: 256,
      maxOutputBytes: 1024,
    }).run(cwd, command);

    expect(whole.tail).not.toContain("line-0-");
    expect(whole.output).toContain("line-0-");
    expect(whole.truncated).toBe(false);
    expect(cut.output).toContain("line-199-");
    expect(cut.output).not.toContain("line-0-");
    expect(Buffer.byteLength(cut.output ?? "", "utf8")).toBeLessThanOrEqual(1024);
    expect(cut.truncated).toBe(true);
  });

  it("says when the error stream was cut", async () => {
    const cwd = createTempDir("chorus check ");
    const command = `${JSON.stringify(process.execPath)} -e "for (let i = 0; i < 200; i++) console.error('line-' + i + '-' + 'x'.repeat(20))"`;

    const result = await createCheckCommandRunner({
      env: { ...process.env },
      maxTailBytes: 256,
      maxOutputBytes: 1024,
    }).run(cwd, command);

    expect(result.output).not.toContain("line-0-");
    expect(result.truncated).toBe(true);
  });

  describe("where stderr begins in the output", () => {
    const print = (stdout: number, stderr: number): string =>
      `${JSON.stringify(process.execPath)} -e "for (let i = 0; i < ${stdout}; i++) console.log('out ' + i + ' \u00e9'); for (let i = 0; i < ${stderr}; i++) console.error('err ' + i)"`;
    const run = (command: string, maxOutputBytes = 512 * 1024) =>
      createCheckCommandRunner({
        env: { ...process.env },
        maxTailBytes: 256,
        maxOutputBytes,
      }).run(createTempDir("chorus check "), command);

    it("is told beside the output, which stays joined as it was", async () => {
      const { output = "", stderrStart } = await run(print(3, 2));
      expect(output).toBe("out 0 \u00e9\nout 1 \u00e9\nout 2 \u00e9\nerr 0\nerr 1");
      expect(output.slice(stderrStart)).toBe("err 0\nerr 1");
    });

    it("moves back when the start of stdout had to go", async () => {
      const { output = "", stderrStart, truncated } = await run(print(200, 3), 1_024);
      expect(truncated).toBe(true);
      expect(output.slice(stderrStart)).toBe("err 0\nerr 1\nerr 2");
      expect(output.slice(0, stderrStart)).toContain("out 199");
    });

    it("is not told when one stream is all there is", async () => {
      for (const command of [print(3, 0), print(0, 3)]) {
        expect(await run(command)).not.toHaveProperty("stderrStart");
      }
      // Stderr alone fills what is kept.
      expect(await run(print(3, 400), 1_024)).not.toHaveProperty("stderrStart");
    });

    it("lets an excerpt show the end of both streams", async () => {
      const node = JSON.stringify(process.execPath);
      const command = `${node} -e "console.log('src/a.ts: error unused'); for (let i = 0; i < 200; i++) console.error('(node:1) DeprecationWarning: option ' + i + ' goes away'); process.exit(1)"`;
      const { output = "", stderrStart, tail } = await run(command);
      const { text } = checkExcerpt(output, 4_000, stderrStart);
      expect(tail).not.toContain("error unused");
      expect(text).toContain("error unused");
      expect(text).toContain("option 199 goes away");
    });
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
