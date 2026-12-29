import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ConflictError,
  ProviderError,
  UnsupportedError,
  ValidationError,
  type AdapterEvent,
  type OpenSessionOptions,
  type ProviderProfile,
} from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import type { CliExit, CliProcess, SpawnCliOptions } from "@/infrastructure/process/cliProcess.js";
import {
  buildQwenArgs,
  createQwenAdapter,
  mapQwenPermissionMode,
  parseQwenModels,
} from "@/infrastructure/providers/qwen/qwenAdapter.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { collectEvents, sessionContractViolations } from "@tests/support/sessionContract.js";

class FakeCliProcess implements CliProcess {
  readonly pid: number;
  readonly written: string[] = [];
  readonly exited: Promise<CliExit>;
  stderr = "";
  terminated = false;
  stdinClosed = false;

  private readonly queue = new AsyncQueue<string>();
  private resolveExit!: (exit: CliExit) => void;
  private rejectExit!: (error: Error) => void;
  private ended = false;

  constructor(
    private readonly onWrite?: (line: string, proc: FakeCliProcess) => void,
    pid = 3100,
  ) {
    this.pid = pid;
    this.exited = new Promise<CliExit>((resolve, reject) => {
      this.resolveExit = resolve;
      this.rejectExit = reject;
    });
    this.exited.catch(() => undefined);
  }

  get lines(): AsyncIterable<string> {
    return this.queue;
  }

  write(line: string): void {
    if (this.stdinClosed) throw new Error("stdin closed");
    this.written.push(line);
    this.onWrite?.(line, this);
  }

  closeStdin(): void {
    this.stdinClosed = true;
  }

  stderrTail(): string {
    return this.stderr;
  }

  pushLine(line: string): void {
    if (!this.ended) this.queue.push(line);
  }

  finish(code: number | null = 0, signal: string | null = null): void {
    if (this.ended) return;
    this.ended = true;
    this.queue.end();
    this.resolveExit({ code, signal });
  }

  failStart(error: Error): void {
    if (this.ended) return;
    this.ended = true;
    this.queue.end();
    this.rejectExit(error);
  }

  async terminate(): Promise<CliExit> {
    this.terminated = true;
    this.finish(0, null);
    return this.exited;
  }
}

function makeProfile(overrides: Partial<ProviderProfile> = {}): ProviderProfile {
  return {
    id: "qwen",
    kind: "qwen",
    label: "Qwen Code",
    binaryPath: process.execPath,
    enabled: true,
    lean: false,
    maxConcurrentSessions: 2,
    ...overrides,
  };
}

function makeOptions(overrides: Partial<OpenSessionOptions> = {}): OpenSessionOptions {
  return {
    cwd: process.cwd(),
    model: { model: "qwen3-coder-plus" },
    mode: "ask",
    ...overrides,
  };
}

describe("qwenAdapter", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects profiles whose kind is not qwen", () => {
    expect(() => createQwenAdapter(makeProfile({ kind: "claude" }), depsStub())).toThrow(
      ValidationError,
    );
  });

  it("probes qwen on PATH via --version and --list-models without spawning real processes", async () => {
    const binDir = mkdtempSync(join(tmpdir(), "chorus-qwen-path-"));
    tempDirs.push(binDir);
    const exeName = process.platform === "win32" ? "qwen.exe" : "qwen";
    const fakeBinPath = join(binDir, exeName);
    writeFileSync(fakeBinPath, "");

    const spawned: SpawnCliOptions[] = [];
    const deps = depsStub({
      env: { PATH: binDir },
      spawn: (opts) => {
        spawned.push(opts);
        const proc = new FakeCliProcess();
        if (opts.args[0] === "--version") {
          proc.pushLine("qwen-code 0.5.12");
          proc.finish(0);
        } else if (opts.args[0] === "--list-models") {
          proc.pushLine("Available models:");
          proc.pushLine("  \x1b[36m- qwen3-coder-plus\x1b[0m");
          proc.pushLine("  - qwen3-coder-flash");
          proc.pushLine("  - qwen3-coder-plus");
          proc.finish(0);
        }
        return proc;
      },
    });

    const adapter = createQwenAdapter(makeProfile({ binaryPath: null }), deps);
    const status = await adapter.probe();

    expect(status).toEqual({
      profileId: "qwen",
      installed: true,
      version: "0.5.12",
      signedIn: "unknown",
      binaryPath: fakeBinPath,
      models: [
        { id: "qwen3-coder-plus", label: "qwen3-coder-plus", efforts: [], quotaPool: null },
        { id: "qwen3-coder-flash", label: "qwen3-coder-flash", efforts: [], quotaPool: null },
      ],
      warnings: [],
      checkedAt: "2026-12-05T20:00:00.000Z",
    });
    expect(spawned.map((call) => [call.command, ...call.args])).toEqual([
      [fakeBinPath, "--version"],
      [fakeBinPath, "--list-models"],
    ]);
    await expect(adapter.readQuota()).resolves.toBeNull();
  });

  it("parses JSON model catalogs from --list-models and reports missing binaries without spawning", async () => {
    expect(
      parseQwenModels([
        JSON.stringify({
          models: [
            { id: "qwen-max", displayName: "Qwen Max", contextWindow: 131072 },
            "qwen-turbo",
          ],
        }),
      ]),
    ).toEqual([
      { id: "qwen-max", label: "Qwen Max", efforts: [], quotaPool: null, contextWindow: 131072 },
      { id: "qwen-turbo", label: "qwen-turbo", efforts: [], quotaPool: null },
    ]);

    const spawned: SpawnCliOptions[] = [];
    const adapter = createQwenAdapter(
      makeProfile({ binaryPath: null }),
      depsStub({
        env: { PATH: "" },
        spawn: (opts) => {
          spawned.push(opts);
          return new FakeCliProcess();
        },
      }),
    );
    const status = await adapter.probe();
    expect(status.installed).toBe(false);
    expect(status.binaryPath).toBeNull();
    expect(status.warnings.length).toBeGreaterThan(0);
    expect(spawned).toHaveLength(0);
  });

  it("retains version and adds a redacted warning when --list-models fails", async () => {
    const adapter = createQwenAdapter(
      makeProfile(),
      depsStub({
        spawn: (opts) => {
          const proc = new FakeCliProcess();
          if (opts.args[0] === "--version") {
            proc.pushLine("0.5.12");
            proc.finish(0);
          } else {
            proc.stderr = "API_KEY=sk-secret-value-1234567890 failed";
            proc.finish(2);
          }
          return proc;
        },
      }),
    );

    const status = await adapter.probe();
    expect(status.installed).toBe(true);
    expect(status.version).toBe("0.5.12");
    expect(status.models).toEqual([]);
    expect(status.warnings[0]).toContain("--list-models failed (exit 2)");
    expect(status.warnings[0]).not.toContain("sk-secret-value");
  });

  it("maps permission modes plan/ask/auto and rejects unsupported modes", () => {
    expect(mapQwenPermissionMode("plan", "qwen")).toBe("plan");
    expect(mapQwenPermissionMode("ask", "qwen")).toBe("default");
    expect(mapQwenPermissionMode("auto", "qwen")).toBe("auto");
    expect(() => mapQwenPermissionMode("edits", "qwen")).toThrow(ValidationError);
    expect(() => mapQwenPermissionMode("full", "qwen")).toThrow(ValidationError);

    expect(
      buildQwenArgs(
        makeOptions({
          mode: "plan",
          model: { model: "qwen3-coder-plus" },
          resume: { nativeSessionId: "sess-9", fork: false },
        }),
        "qwen",
      ),
    ).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--input-format",
      "stream-json",
      "--model",
      "qwen3-coder-plus",
      "--permission-mode",
      "plan",
      "--resume",
      "sess-9",
    ]);
  });

  it("titles a file read with its path inside the session's folder", async () => {
    const cwd = process.cwd();
    const input = { file_path: join(cwd, "docs", "notes.md") };
    const read = { type: "tool_use", id: "read", name: "Read", input };
    const adapter = createQwenAdapter(
      makeProfile({ binaryPath: "/fake/qwen" }),
      depsStub({
        spawn: () =>
          new FakeCliProcess((_line, proc) => {
            proc.pushLine(
              JSON.stringify({ type: "assistant", message: { id: "msg", content: [read] } }),
            );
            proc.pushLine(JSON.stringify({ type: "result", subtype: "success", is_error: false }));
          }),
      }),
    );
    const session = await adapter.open(makeOptions({ cwd }));
    await session.startTurn({ text: "Read the notes", attachments: [] });
    const events = await collectEvents(
      session.events,
      ({ type }) => type === "turn.terminal",
      5_000,
    );
    await session.close();
    expect(events).toContainEqual({
      type: "item.updated",
      item: expect.objectContaining({ id: "read", title: join("docs", "notes.md") }),
    });
  });

  it("streams stream-json messages, tool calls, tokens, and multi-turn completions cleanly", async () => {
    const spawned: SpawnCliOptions[] = [];
    let activeProc: FakeCliProcess | null = null;
    let turnNumber = 0;

    const adapter = createQwenAdapter(
      makeProfile({ binaryPath: "/fake/qwen" }),
      depsStub({
        spawn: (opts) => {
          spawned.push(opts);
          activeProc = new FakeCliProcess((line, proc) => {
            const parsed = JSON.parse(line) as { type: string };
            if (parsed.type !== "user") return;
            turnNumber += 1;
            if (turnNumber === 1) {
              proc.pushLine("not-json debug trace");
              proc.pushLine(
                JSON.stringify({
                  type: "system",
                  subtype: "init",
                  session_id: "qwen-sess-1",
                  model: "qwen3-coder-plus",
                  version: "0.5.12",
                }),
              );
              proc.pushLine(
                JSON.stringify({
                  type: "stream_event",
                  api_message_id: "msg-1",
                  event: { type: "message_start" },
                }),
              );
              proc.pushLine(
                JSON.stringify({
                  type: "stream_event",
                  api_message_id: "msg-1",
                  event: {
                    type: "content_block_start",
                    index: 0,
                    content_block: { type: "text", text: "" },
                  },
                }),
              );
              proc.pushLine(
                JSON.stringify({
                  type: "stream_event",
                  api_message_id: "msg-1",
                  event: {
                    type: "content_block_delta",
                    index: 0,
                    delta: { type: "text_delta", text: "Hello " },
                  },
                }),
              );
              proc.pushLine(
                JSON.stringify({
                  type: "stream_event",
                  api_message_id: "msg-1",
                  event: {
                    type: "content_block_delta",
                    index: 0,
                    delta: { type: "text_delta", text: "world" },
                  },
                }),
              );
              proc.pushLine(
                JSON.stringify({
                  type: "assistant",
                  message: {
                    id: "msg-1",
                    content: [
                      { type: "text", text: "Hello world" },
                      {
                        type: "tool_use",
                        id: "tool-1",
                        name: "Bash",
                        input: { command: "echo ok" },
                      },
                    ],
                  },
                }),
              );
              proc.pushLine(
                JSON.stringify({
                  type: "user",
                  message: {
                    content: [{ type: "tool_result", tool_use_id: "tool-1", content: "ok" }],
                  },
                }),
              );
              proc.pushLine(
                JSON.stringify({
                  type: "result",
                  subtype: "success",
                  is_error: false,
                  usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 10 },
                }),
              );
            } else {
              proc.pushLine(
                JSON.stringify({
                  type: "assistant",
                  message: {
                    id: "msg-2",
                    content: [{ type: "text", text: "Second reply" }],
                  },
                }),
              );
              proc.pushLine(
                JSON.stringify({
                  type: "result",
                  subtype: "success",
                  is_error: false,
                }),
              );
            }
          });
          return activeProc;
        },
      }),
    );

    const session = await adapter.open(makeOptions({ mode: "auto" }));
    expect(spawned[0]).toMatchObject({
      command: "/fake/qwen",
      args: [
        "-p",
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--model",
        "qwen3-coder-plus",
        "--permission-mode",
        "auto",
      ],
    });

    const events: AdapterEvent[] = [];
    const draining = (async () => {
      for await (const event of session.events) events.push(event);
    })();

    await session.startTurn({ text: "Hi", attachments: [] });
    await expect(session.startTurn({ text: "Overlap", attachments: [] })).rejects.toThrow(
      ConflictError,
    );
    await expect(
      session.startTurn({
        text: "Image",
        attachments: [
          { id: "a1", kind: "image", name: "a.png", mime: "image/png", path: "/a.png", bytes: 1 },
        ],
      }),
    ).rejects.toThrow(ConflictError);
    await expect(session.steer({ text: "steer", attachments: [] })).rejects.toThrow(
      UnsupportedError,
    );

    await collectWait(
      events,
      (seen) => seen.filter((e) => e.type === "turn.terminal").length === 1,
    );
    expect(session.nativeSessionId()).toBe("qwen-sess-1");

    await session.startTurn({ text: "Again", attachments: [] });
    await collectWait(
      events,
      (seen) => seen.filter((e) => e.type === "turn.terminal").length === 2,
    );

    await session.close();
    await draining;

    expect(sessionContractViolations(events, { turns: 2 })).toEqual([]);
    const messages = events.filter(
      (e): e is Extract<AdapterEvent, { type: "item.updated" }> =>
        e.type === "item.updated" && e.item.type === "assistant_message",
    );
    expect(messages.at(-1)?.item).toMatchObject({
      type: "assistant_message",
      text: "Second reply",
      status: "completed",
      streaming: false,
    });
    const tokens = events.find(
      (e): e is Extract<AdapterEvent, { type: "tokens.updated" }> => e.type === "tokens.updated",
    );
    expect(tokens?.tokens).toEqual({ inputTokens: 110, outputTokens: 20, cachedInputTokens: 10 });
  });

  it("supports interrupt with CLI ack and with timeout fallback", async () => {
    let procRef: FakeCliProcess | null = null;
    const adapter = createQwenAdapter(
      makeProfile({ binaryPath: "/fake/qwen" }),
      depsStub({
        spawn: () => {
          procRef = new FakeCliProcess((line, proc) => {
            const parsed = JSON.parse(line) as { type: string; request?: { subtype?: string } };
            if (parsed.type === "control_request" && parsed.request?.subtype === "interrupt") {
              proc.pushLine(
                JSON.stringify({ type: "result", subtype: "success", is_error: false }),
              );
            }
          });
          return procRef;
        },
      }),
    );

    const session = await adapter.open(makeOptions());
    const events: AdapterEvent[] = [];
    const draining = (async () => {
      for await (const event of session.events) events.push(event);
    })();

    await session.startTurn({ text: "long task", attachments: [] });
    await session.interrupt();
    await collectWait(events, (seen) => seen.some((e) => e.type === "turn.terminal"));
    expect(events.find((e) => e.type === "turn.terminal")).toMatchObject({
      status: "interrupted",
      sessionReusable: true,
    });
    await session.close();
    await draining;
    expect(sessionContractViolations(events, { turns: 1 })).toEqual([]);

    // Timeout fallback when CLI ignores interrupt control_request.
    const hungProcs: FakeCliProcess[] = [];
    const hungAdapter = createQwenAdapter(
      makeProfile({ binaryPath: "/fake/qwen" }),
      depsStub({
        spawn: () => {
          const proc = new FakeCliProcess();
          hungProcs.push(proc);
          return proc;
        },
      }),
      { timeouts: { interruptMs: 25 } },
    );
    const hungSession = await hungAdapter.open(makeOptions());
    await hungSession.startTurn({ text: "hang", attachments: [] });
    await hungSession.interrupt();
    const hungEvents = await collectEvents(
      hungSession.events,
      (e) => e.type === "turn.terminal",
      2_000,
    );
    expect(hungEvents.find((e) => e.type === "turn.terminal")).toMatchObject({
      status: "interrupted",
      sessionReusable: false,
    });
    expect(hungProcs[0]?.terminated).toBe(true);
    await hungSession.close();
  });

  it("handles startup abort and unexpected process crash cleanly", async () => {
    const controller = new AbortController();
    controller.abort();
    const adapter = createQwenAdapter(makeProfile({ binaryPath: "/fake/qwen" }), depsStub());
    await expect(adapter.open(makeOptions({ signal: controller.signal }))).rejects.toThrow(
      ProviderError,
    );

    let crashProc: FakeCliProcess | null = null;
    const crashAdapter = createQwenAdapter(
      makeProfile({ binaryPath: "/fake/qwen" }),
      depsStub({
        spawn: () => {
          crashProc = new FakeCliProcess((line, proc) => {
            const parsed = JSON.parse(line) as { type: string };
            if (parsed.type === "user") {
              proc.pushLine(
                JSON.stringify({
                  type: "stream_event",
                  api_message_id: "m1",
                  event: {
                    type: "content_block_start",
                    index: 0,
                    content_block: { type: "text", text: "partial" },
                  },
                }),
              );
              proc.stderr = "segfault token=secret12345";
              proc.finish(139, null);
            }
          });
          return crashProc;
        },
      }),
    );

    const session = await crashAdapter.open(makeOptions());
    await session.startTurn({ text: "boom", attachments: [] });
    const events = await collectEvents(session.events, () => false, 2_000);
    expect(sessionContractViolations(events, { turns: 1 })).toEqual([]);
    const terminal = events.find((e) => e.type === "turn.terminal");
    expect(terminal).toMatchObject({
      type: "turn.terminal",
      status: "failed",
      sessionReusable: false,
    });
    expect(events.some((e) => e.type === "session.updated" && e.status === "error")).toBe(true);
    expect(JSON.stringify(events)).not.toContain("secret12345");
    await session.close();
  });

  describe("when Qwen no longer has the session", () => {
    const NOT_FOUND =
      'Error resuming session: Invalid session identifier "s1".\n  Use --list-sessions to see available sessions.';

    async function openEnding(
      end: { stderr: string; code: number },
      when: "at the first message" | "before it",
    ) {
      const proc = new FakeCliProcess(() => leave());
      const leave = () => {
        proc.stderr = end.stderr;
        proc.stdinClosed = true;
        proc.finish(end.code);
      };
      const adapter = createQwenAdapter(
        makeProfile({ binaryPath: "/fake/qwen" }),
        depsStub({ spawn: () => proc }),
      );
      const session = await adapter.open(
        makeOptions({ resume: { nativeSessionId: "s1", fork: false } }),
      );
      if (when === "before it") leave();
      return session;
    }

    it("ends the first turn as a lost session", async () => {
      const session = await openEnding({ stderr: NOT_FOUND, code: 42 }, "at the first message");
      await session.startTurn({ text: "hello", attachments: [] });
      const events = await collectEvents(session.events, () => false, 2_000);

      expect(sessionContractViolations(events, { turns: 1 })).toEqual([]);
      expect(events.find((event) => event.type === "turn.terminal")).toMatchObject({
        status: "failed",
        sessionReusable: false,
        failure: { class: "validation_error", code: "resume_target_not_found" },
      });
    });

    it.each(["at once", "after its output was read"])(
      "refuses the first message as a lost session when the program had left, sent %s",
      async (sent) => {
        const session = await openEnding({ stderr: NOT_FOUND, code: 42 }, "before it");
        if (sent !== "at once") await new Promise((resolve) => setTimeout(resolve, 20));
        await expect(session.startTurn({ text: "hello", attachments: [] })).rejects.toMatchObject({
          failure: { code: "resume_target_not_found" },
        });
        await session.close();
        const events = await collectEvents(session.events, () => false, 2_000);
        expect(events.some((event) => event.type === "turn.terminal")).toBe(false);
      },
    );

    it.each([
      ["another input error", { stderr: "Unknown model: m", code: 42 }],
      ["a crash", { stderr: "segfault", code: 139 }],
    ])("keeps %s as it is", async (_name, end) => {
      const session = await openEnding(end, "at the first message");
      await session.startTurn({ text: "hello", attachments: [] });
      const events = await collectEvents(session.events, () => false, 2_000);
      const terminal = events.find((event) => event.type === "turn.terminal");
      expect(terminal).toMatchObject({ failure: { class: "transport_error" } });
      expect(terminal).not.toMatchObject({ failure: { code: "resume_target_not_found" } });
    });

    it("never calls a session lost that has already finished a turn", async () => {
      const proc = new FakeCliProcess((line) => {
        if (line.includes("first")) {
          proc.pushLine(JSON.stringify({ type: "result", subtype: "success", session_id: "s1" }));
          return;
        }
        proc.stderr = NOT_FOUND;
        proc.finish(42);
      });
      const adapter = createQwenAdapter(
        makeProfile({ binaryPath: "/fake/qwen" }),
        depsStub({ spawn: () => proc }),
      );
      const session = await adapter.open(
        makeOptions({ resume: { nativeSessionId: "s1", fork: false } }),
      );
      const seen: AdapterEvent[] = [];
      const reading = (async () => {
        for await (const event of session.events) seen.push(event);
      })();
      const ends = () => seen.filter((event) => event.type === "turn.terminal");
      await session.startTurn({ text: "first", attachments: [] });
      await collectWait(seen, () => ends().length === 1);
      await session.startTurn({ text: "second", attachments: [] });
      await reading;

      expect(ends()).toMatchObject([
        { status: "completed" },
        { status: "failed", failure: { class: "transport_error" } },
      ]);
    });

    it("never calls a session lost that was not resumed", async () => {
      const proc = new FakeCliProcess(() => {
        proc.stderr = NOT_FOUND;
        proc.finish(42);
      });
      const adapter = createQwenAdapter(
        makeProfile({ binaryPath: "/fake/qwen" }),
        depsStub({ spawn: () => proc }),
      );
      const session = await adapter.open(makeOptions());
      await session.startTurn({ text: "hello", attachments: [] });
      const events = await collectEvents(session.events, () => false, 2_000);
      expect(events.find((event) => event.type === "turn.terminal")).toMatchObject({
        failure: { class: "transport_error" },
      });
    });
  });
});

async function collectWait(
  seen: AdapterEvent[],
  done: (events: readonly AdapterEvent[]) => boolean,
): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!done(seen)) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for events; saw ${seen.map((e) => e.type).join(", ")}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
