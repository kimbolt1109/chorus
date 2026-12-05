import { afterEach, describe, expect, it, vi } from "vitest";

import {
  GitError,
  GitOutputTooLargeError,
  MAX_STDERR_CHARS,
} from "@/infrastructure/git/gitError.js";
import {
  childEnvironment,
  createToolRunner,
  type ToolRunner,
} from "@/infrastructure/git/gitRunner.js";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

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
