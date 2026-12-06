import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  GitError,
  GitOutputTooLargeError,
  MAX_STDERR_CHARS,
} from "@/infrastructure/git-core/gitError.js";
import { createToolRunners } from "@/infrastructure/git-core/gitTools.js";
import {
  childEnvironment,
  createToolRunner,
  type ToolRunner,
} from "@/infrastructure/git-core/gitRunner.js";

import {
  createTempDir,
  gitPathForTests,
  hermeticEnv,
  removeTempDirs,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

/** A runner whose "git" is the current Node binary, so scripts can stand in for git's behaviour. */
function nodeRunner(extra: { env?: Record<string, string | undefined>; baseArgs?: string[] } = {}) {
  return createToolRunner("git", {
    env: { PATH: process.env.PATH, ...extra.env },
    path: process.execPath,
    extraEnv: { FROM_RUNNER: "yes" },
    baseArgs: extra.baseArgs,
  });
}

function script(
  runner: ToolRunner,
  source: string,
  options: Partial<Parameters<ToolRunner["run"]>[1]> = {},
) {
  return runner.run(["-e", source], { cwd: process.cwd(), ...options });
}

afterEach(removeTempDirs);

describe("createToolRunner", () => {
  it("returns stdout and stderr of a successful command", async () => {
    const result = await script(nodeRunner(), "console.log('out'); console.error('err')");
    expect(result).toEqual({ stdout: "out\n", stderr: "err\n", code: 0 });
  });

  it("runs in the given directory", async () => {
    const dir = createTempDir();
    const result = await script(nodeRunner(), "console.log(process.cwd())", { cwd: dir });
    expect(result.stdout.trim()).toBe(dir);
  });

  it("prepends base arguments to every call", async () => {
    const result = await nodeRunner({ baseArgs: ["--no-warnings"] }).run(
      ["-p", "process.execArgv[0]"],
      { cwd: process.cwd() },
    );
    expect(result.stdout.trim()).toBe("--no-warnings");
  });

  it("throws a GitError with the exit code and trimmed stderr when the command fails", async () => {
    const failure = await script(
      nodeRunner(),
      "console.error('  fatal: nope  '); process.exit(3)",
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GitError);
    expect(failure).toMatchObject({ code: "internal", exitCode: 3, stderr: "fatal: nope" });
    expect((failure as GitError).message).toContain("fatal: nope");
  });

  it("falls back to stdout when stderr is empty", async () => {
    const failure = await script(
      nodeRunner(),
      "console.log('CONFLICT in a.txt'); process.exit(1)",
    ).catch((error: unknown) => error);
    expect((failure as GitError).stderr).toBe("CONFLICT in a.txt");
  });

  it("keeps only the last 2000 characters of a long stderr", async () => {
    const failure = await script(
      nodeRunner(),
      "console.error('x'.repeat(5000) + 'THE END'); process.exit(1)",
    ).catch((error: unknown) => error);
    const stderr = (failure as GitError).stderr;
    expect(stderr.length).toBeLessThanOrEqual(MAX_STDERR_CHARS);
    expect(stderr.endsWith("THE END")).toBe(true);
  });

  it("treats listed exit codes as results", async () => {
    const runner = nodeRunner();
    const listed = await script(runner, "process.exit(1)", { okCodes: [0, 1] });
    const any = await script(runner, "process.exit(42)", { okCodes: "any" });
    expect(listed.code).toBe(1);
    expect(any.code).toBe(42);
    await expect(script(runner, "process.exit(2)", { okCodes: [0, 1] })).rejects.toBeInstanceOf(
      GitError,
    );
  });

  it("gives the command its stdin and closes it", async () => {
    const result = await script(
      nodeRunner(),
      "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>console.log(d.toUpperCase()))",
      { input: "line one\nline two\n" },
    );
    expect(result.stdout).toBe("LINE ONE\nLINE TWO\n\n");
  });

  it("closes stdin when there is no input so the command cannot wait on it", async () => {
    const result = await script(
      nodeRunner(),
      "process.stdin.on('data',()=>{}).on('end',()=>console.log('eof'))",
    );
    expect(result.stdout).toBe("eof\n");
  });

  it("stops a command that runs past its timeout", async () => {
    const failure = await script(nodeRunner(), "setInterval(()=>{},1000)", {
      timeoutMs: 400,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GitError);
    expect((failure as GitError).message).toContain("timed out after 400 ms");
  });

  it("ends the processes a timed-out git started, not only git itself", async () => {
    const dir = createTempDir();
    const pidFile = join(dir, "hook.pid");
    const hook = join(dir, "hook.js");
    writeFileSync(
      hook,
      "require('node:fs').writeFileSync(process.env.CHORUS_PID_FILE, String(process.pid));" +
        "setInterval(() => {}, 1000);",
    );
    const runner = createToolRunner("git", {
      env: {
        ...hermeticEnv(),
        CHORUS_NODE: process.execPath,
        CHORUS_SCRIPT: hook,
        CHORUS_PID_FILE: pidFile,
      },
      path: gitPathForTests(),
    });

    const failure = await runner
      .run(["-c", 'alias.hang=!"$CHORUS_NODE" "$CHORUS_SCRIPT"', "hang"], {
        cwd: dir,
        timeoutMs: 3000,
      })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(GitError);
    expect((failure as GitError).message).toContain("timed out after 3000 ms");
    const child = Number(readFileSync(pidFile, "utf8"));
    await waitUntil(() => !isRunning(child));
    expect(isRunning(child)).toBe(false);
  });

  it("reports output beyond the 64 MiB buffer as GitOutputTooLargeError", async () => {
    const failure = await script(
      nodeRunner(),
      "const c='x'.repeat(1<<20);for(let i=0;i<70;i++)process.stdout.write(c)",
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GitOutputTooLargeError);
  }, 120_000);

  it("fails clearly when the working directory does not exist", async () => {
    const failure = await script(nodeRunner(), "1", { cwd: `${createTempDir()}/missing` }).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(GitError);
    expect(failure).toMatchObject({ code: "not_found" });
    expect((failure as GitError).message).toContain("Working directory does not exist");
  });

  it("fails clearly when the executable is not on PATH", async () => {
    const runner = createToolRunner("gh", { env: { PATH: "" } });
    expect(runner.resolve()).toBeNull();
    const failure = await runner
      .run(["--version"], { cwd: process.cwd() })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "not_found" });
    expect((failure as GitError).message).toContain("gh was not found on PATH");
  });

  it("fails with a GitError when the given path cannot be executed", async () => {
    const runner = createToolRunner("git", { env: {}, path: `${createTempDir()}/no-such-git.exe` });
    await expect(runner.run(["status"], { cwd: process.cwd() })).rejects.toBeInstanceOf(GitError);
  });

  it("passes the base environment, the runner's extras and per-call values, in that precedence", async () => {
    const runner = nodeRunner({ env: { BASE_ONLY: "base", OVERRIDDEN: "base" } });
    const result = await script(
      runner,
      "console.log(JSON.stringify([process.env.BASE_ONLY, process.env.FROM_RUNNER, process.env.OVERRIDDEN]))",
      { env: { OVERRIDDEN: "call" } },
    );
    expect(JSON.parse(result.stdout)).toEqual(["base", "yes", "call"]);
  });
});

describe("createToolRunners", () => {
  it("runs git without prompts, in the C locale, with the caller's environment underneath", async () => {
    const { git } = createToolRunners({
      env: {
        ...hermeticEnv(),
        LC_ALL: "de_DE.UTF-8",
        GIT_TERMINAL_PROMPT: "1",
        FROM_CALLER: "yes",
      },
      gitPath: gitPathForTests(),
    });
    const result = await git.run(
      ["-c", "alias.dump=!echo $GIT_TERMINAL_PROMPT-$GCM_INTERACTIVE-$LC_ALL-$FROM_CALLER", "dump"],
      { cwd: createTempDir() },
    );
    expect(result.stdout.trim()).toBe("0-never-C-yes");
  });

  it("never lets gh wait on a prompt and fixes its locale too", async () => {
    const { gh } = createToolRunners({
      env: { PATH: process.env.PATH, LC_ALL: "de_DE.UTF-8", GIT_TERMINAL_PROMPT: "1" },
      gitPath: process.execPath,
      ghPath: process.execPath,
    });
    const result = await gh.run(
      [
        "-p",
        "JSON.stringify([process.env.GIT_TERMINAL_PROMPT, process.env.GCM_INTERACTIVE, process.env.LC_ALL])",
      ],
      { cwd: process.cwd() },
    );
    expect(JSON.parse(result.stdout)).toEqual(["0", "never", "C"]);
  });
});

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe("childEnvironment", () => {
  it("drops undefined values and repository-location variables a wrapper may have set", () => {
    const env = childEnvironment(
      {
        PATH: "/bin",
        KEEP: "1",
        MISSING: undefined,
        GIT_DIR: "/elsewhere/.git",
        git_index_file: "/tmp/index",
        GIT_WORK_TREE: "/elsewhere",
      },
      { LC_ALL: "C" },
    );
    expect(env).toEqual({ PATH: "/bin", KEEP: "1", LC_ALL: "C" });
  });

  it("lets overrides win, including over repository-location variables", () => {
    expect(childEnvironment({ A: "1" }, { A: "2", GIT_INDEX_FILE: "/tmp/own" })).toEqual({
      A: "2",
      GIT_INDEX_FILE: "/tmp/own",
    });
  });
});
