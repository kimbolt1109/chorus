import { describe, expect, it } from "vitest";

import { SystemCommandRunner } from "./systemCommandRunner.js";

describe("SystemCommandRunner.run", () => {
  it("runs a command that exists and returns its output", async () => {
    const result = await new SystemCommandRunner().run("node", ["--version"]);

    expect(result.found).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^v\d+\.\d+\.\d+/);
  });

  it("reports a command that does not exist as not found, without throwing", async () => {
    const result = await new SystemCommandRunner().run("uriel-no-such-command-9f3a", ["--version"]);

    expect(result.found).toBe(false);
    expect(result.exitCode).not.toBe(0);
  });

  it("reports a command that exists and fails as found, with its exit code", async () => {
    const result = await new SystemCommandRunner().run("node", ["-e", "process.exit(3)"]);

    expect(result.found).toBe(true);
    expect(result.exitCode).toBe(3);
  });
});

describe("SystemCommandRunner.launchInteractiveAuth", () => {
  it("opens a terminal window named Uriel on Windows", async () => {
    const started: Array<{ command: string; args: readonly string[] }> = [];
    const runner = new SystemCommandRunner({
      platform: "win32",
      startDetached: (command, args) => started.push({ command, args }),
    });

    const result = await runner.launchInteractiveAuth("Codex CLI Login", "codex login");

    expect(result.launched).toBe(true);
    expect(result.command).toBe("codex login");
    expect(result.message).toContain('"codex login"');
    expect(started).toHaveLength(1);
    expect(started[0]?.command).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(started[0]?.args).toContain(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(started[0]?.args).toContain("Uriel - Codex CLI Login");
    const script = started[0]?.args.at(-1) ?? "";
    expect(script).toContain("=== Uriel: Codex CLI Login ===");
    expect(script).toContain("Return to Uriel and click Refresh");
    expect(script).toContain("codex login");
    expect(script).not.toContain("Switchboard");
  });

  it("escapes a single quote in the banner text", async () => {
    const started: Array<readonly string[]> = [];
    const runner = new SystemCommandRunner({
      platform: "win32",
      startDetached: (_command, args) => started.push(args),
    });

    await runner.launchInteractiveAuth("Bob's Login", "tool login");

    expect(started[0]?.at(-1)).toContain("=== Uriel: Bob''s Login ===");
  });

  it("tells the person to run the command themselves where no window can be opened", async () => {
    let opened = 0;
    const runner = new SystemCommandRunner({
      platform: "linux",
      startDetached: () => {
        opened += 1;
      },
    });

    const result = await runner.launchInteractiveAuth("Claude Code Login", "claude auth login");

    expect(result).toEqual({
      command: "claude auth login",
      launched: false,
      message: 'Run "claude auth login" in your terminal to complete login.',
    });
    expect(opened).toBe(0);
  });
});
