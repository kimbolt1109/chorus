import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import type { OpenSessionOptions } from "@chorus/core";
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

describe("a project's rules on Codex", () => {
  afterEach(removeTempDirs);

  /** Opens a session and says which rule files Codex was told to fall back to. */
  async function open(
    cwd: string,
    resume?: OpenSessionOptions["resume"],
    config: Record<string, unknown> | null = {},
  ) {
    const cli = new ScriptedCodex(config);
    const { logger, entries } = recordingLogger();
    const adapter = createCodexAdapter(
      {
        id: "codex-test",
        kind: "codex",
        label: "Codex",
        binaryPath: process.execPath,
        enabled: true,
        lean: false,
        maxConcurrentSessions: 1,
      },
      depsStub({ dataDir: cwd, env: {}, logger, spawn: () => cli }),
    );
    const session = await adapter.open({
      cwd,
      model: { model: "gpt-6.2-sol", effort: "low" },
      mode: "plan",
      ...(resume === undefined ? {} : { resume }),
    });
    await session.close();
    const thread = cli.received.find(({ method }) => method.startsWith("thread/"));
    const sent = thread?.params?.config as Record<string, unknown>;
    return { method: thread?.method, fallback: sent.project_doc_fallback_filenames, entries };
  }

  it("come from CLAUDE.md in new, resumed and forked threads when there is no AGENTS.md", async () => {
    const root = repository("CLAUDE.md");
    const fallback = ["CLAUDE.md"];

    expect(await open(root)).toMatchObject({ method: "thread/start", fallback });
    expect(await open(join(root, "app"))).toMatchObject({ method: "thread/start", fallback });
    for (const fork of [false, true]) {
      expect(await open(root, { nativeSessionId: "thread-0", fork })).toMatchObject({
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

    expect((await open(root, undefined, own(["RULES.md"]))).fallback).toEqual([
      "RULES.md",
      "CLAUDE.md",
    ]);
    expect((await open(root, undefined, own(["CLAUDE.md", "RULES.md"]))).fallback).toEqual([
      "CLAUDE.md",
      "RULES.md",
    ]);
  });

  it("are left alone when Codex does not say what the owner set", async () => {
    expect((await open(repository("CLAUDE.md"), undefined, null)).fallback).toBeUndefined();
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
