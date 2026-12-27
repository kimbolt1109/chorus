import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import type { OpenSessionOptions, ProviderProfile } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";
import { createCodexAdapter } from "@/infrastructure/providers/codex/codexAdapter.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { recordingLogger } from "@tests/support/loggers.js";

interface Request {
  id?: number;
  method: string;
  params?: Record<string, unknown>;
}

/** An app-server that opens any thread. It answers `config/read` with `config`, or refuses it. */
class ScriptedCodex implements CliProcess {
  readonly pid = -1;
  readonly received: Request[] = [];
  private readonly queue = new AsyncQueue<string>();
  readonly lines: AsyncIterable<string> = this.queue;
  private markExited: (exit: CliExit) => void = () => undefined;
  readonly exited = new Promise<CliExit>((resolve) => {
    this.markExited = resolve;
  });

  constructor(private readonly config: Record<string, unknown> | null) {}

  write(line: string): void {
    const request = JSON.parse(line) as Request;
    this.received.push(request);
    if (request.id === undefined) return;
    this.queue.push(JSON.stringify({ id: request.id, ...this.reply(request) }));
  }

  private reply({ method }: Request): Record<string, unknown> {
    if (method === "initialize") return { result: { userAgent: "chorus/0.180.0 (test)" } };
    if (method !== "config/read") {
      return { result: { thread: { id: "thread-1" }, instructionSources: ["C:\\repo\\RULES.md"] } };
    }
    return this.config === null
      ? { error: { code: -32601, message: "unknown method" } }
      : { result: { config: this.config } };
  }

  closeStdin(): void {}

  stderrTail(): string {
    return "";
  }

  terminate(): Promise<CliExit> {
    this.queue.end();
    this.markExited({ code: 0, signal: null });
    return this.exited;
  }
}

function repository(...files: string[]): string {
  const root = createTempDir("chorus-codex-");
  mkdirSync(join(root, ".git"));
  mkdirSync(join(root, "app"));
  for (const file of files) writeFileSync(join(root, file), "Use pnpm.\n");
  return root;
}

afterEach(removeTempDirs);

const profile: ProviderProfile = {
  id: "codex-test",
  kind: "codex",
  label: "Codex",
  binaryPath: process.execPath,
  enabled: true,
  lean: false,
  maxConcurrentSessions: 1,
};

/** Opens a session and says which rule files Codex was told to fall back to. */
async function open(
  cwd: string,
  options: Pick<OpenSessionOptions, "resume" | "disableMemory" | "disableHooks"> = {},
  config: Record<string, unknown> | null = {},
) {
  const cli = new ScriptedCodex(config);
  const { logger, entries } = recordingLogger();
  const adapter = createCodexAdapter(
    profile,
    depsStub({ dataDir: cwd, env: {}, logger, spawn: () => cli }),
  );
  const session = await adapter.open({
    cwd,
    model: { model: "gpt-6.2-sol", effort: "low" },
    mode: "plan",
    ...options,
  });
  await session.close();
  const thread = cli.received.find(({ method }) => method.startsWith("thread/"));
  const sent = thread?.params?.config as Record<string, unknown>;
  const fallback = sent.project_doc_fallback_filenames;
  return { method: thread?.method, fallback, sent, entries };
}

describe("a project's rules on Codex", () => {
  it("come from CLAUDE.md in new, resumed and forked threads when there is no AGENTS.md", async () => {
    const root = repository("CLAUDE.md");
    const fallback = ["CLAUDE.md"];

    expect(await open(root)).toMatchObject({ method: "thread/start", fallback });
    expect(await open(join(root, "app"))).toMatchObject({ method: "thread/start", fallback });
    for (const fork of [false, true]) {
      expect(await open(root, { resume: { nativeSessionId: "thread-0", fork } })).toMatchObject({
        method: fork ? "thread/fork" : "thread/resume",
        fallback,
      });
    }
  });

  it("are left to Codex when the project has an AGENTS.md, or no rules at all", async () => {
    for (const files of [
      [],
      ["CLAUDE.md", "AGENTS.md"],
      ["CLAUDE.md", join("app", "AGENTS.override.md")],
    ]) {
      const { fallback } = await open(join(repository(...files), "app"));
      expect(fallback).toBeUndefined();
    }
  });

  it("keep the owner's own fallback files first", async () => {
    const root = repository("CLAUDE.md");
    const own = (names: string[]) => ({ project_doc_fallback_filenames: names });

    expect((await open(root, {}, own(["RULES.md"]))).fallback).toEqual(["RULES.md", "CLAUDE.md"]);
    expect((await open(root, {}, own(["CLAUDE.md", "RULES.md"]))).fallback).toEqual([
      "CLAUDE.md",
      "RULES.md",
    ]);
  });

  it("are left alone when Codex does not say what the owner set", async () => {
    expect((await open(repository("CLAUDE.md"), {}, null)).fallback).toBeUndefined();
  });

  it("are named in the log as Codex reports them", async () => {
    const root = repository("CLAUDE.md");

    expect((await open(root)).entries).toContainEqual({
      level: "info",
      message: "Codex opened a thread",
      fields: { cwd: root, instructionSources: ["C:\\repo\\RULES.md"] },
    });
  });
});

it.each([
  [
    "Codex's own notes",
    { disableMemory: true },
    { "memories.use_memories": false, "memories.generate_memories": false },
  ],
  [
    "hooks, also in a session that is not lean,",
    { disableHooks: true },
    { "features.hooks": false },
  ],
])("turns %s off for new, resumed and forked threads that ask for it", async (_what, ask, off) => {
  const cwd = repository();
  const resume = { nativeSessionId: "thread-0", fork: false };

  expect((await open(cwd)).sent).toEqual({ model_reasoning_effort: "low" });
  for (const options of [{}, { resume }, { resume: { ...resume, fork: true } }]) {
    expect((await open(cwd, { ...options, ...ask })).sent).toMatchObject(off);
  }
});

describe("the hooks of a lean session", () => {
  const LEAN = { lean: true, keepUserSettings: true };
  const GUARD = "[[hooks.PreToolUse]]\n";

  /** Whether Codex started a session with its hooks on. */
  async function runsHooks(options: Partial<OpenSessionOptions>, config: string): Promise<boolean> {
    const home = createTempDir("chorus-codex-");
    writeFileSync(join(home, "config.toml"), config);
    const starts: string[][] = [];
    const adapter = createCodexAdapter(
      profile,
      depsStub({
        env: { CODEX_HOME: home },
        spawn: ({ args }) => {
          starts.push(args);
          return new ScriptedCodex({});
        },
      }),
    );
    const session = await adapter.open({
      cwd: repository(),
      model: { model: "gpt-6.2-sol" },
      mode: "plan",
      ...options,
    });
    await session.close();
    const args = starts.at(-1) ?? [];
    expect(args).toContain("plugins");
    return !args.includes("hooks");
  }

  // The owner's exec rules let a command out of the sandbox, and Codex cannot leave them out.
  it.each([
    ["a council seat", { ...LEAN, keepGuardHooks: true }],
    ["a team's worker", LEAN],
  ])("stay on for %s when one can stop a tool, and only then", async (_who, options) => {
    expect(await runsHooks(options, GUARD)).toBe(true);
    expect(await runsHooks(options, "[[hooks.Stop]]\n")).toBe(false);
  });

  it.each([
    ["a light thread, as the owner chose", { ...LEAN, keepProjectServers: true }],
    ["a reviewer, whose folder another agent wrote to", { ...LEAN, disableHooks: true }],
  ])("are off for %s", async (_who, options) => {
    expect(await runsHooks(options, GUARD)).toBe(false);
  });
});
