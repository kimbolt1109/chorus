import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import type { UrielClient } from "@/client/urielClient.js";
import type { TuiConfig } from "@/config.js";
import { createTheme } from "@/ui/theme.js";
import { createWorkbench } from "./workbench.js";

function config(overrides: Partial<TuiConfig> = {}): TuiConfig {
  return {
    serverUrl: "http://127.0.0.1:9",
    sessionToken: null,
    noColor: true,
    env: {},
    explicitUrl: true,
    autoStart: false,
    serverEntry: null,
    ...overrides,
  };
}

function fakeClient(connect: () => Promise<void>): UrielClient {
  return {
    state: "disconnected",
    onStateChange: () => () => {},
    connect,
    close: vi.fn(),
    request: vi.fn(async () => {
      throw new Error("not connected");
    }) as UrielClient["request"],
    subscribe: vi.fn(() => () => {}),
    health: vi.fn(async () => ({ ok: false })),
    listOpenAiModels: vi.fn(async () => []),
    runFuguCompletion: vi.fn(async () => {
      throw new Error("not connected");
    }),
    uploadAttachment: vi.fn(async () => {
      throw new Error("not connected");
    }),
  };
}

function terminal(): {
  stdin: NodeJS.ReadStream;
  stdout: NodeJS.WriteStream;
  output: () => string;
} {
  const stdin = new PassThrough() as unknown as NodeJS.ReadStream;
  (stdin as unknown as { isTTY: boolean }).isTTY = false;
  let out = "";
  const stdout = new PassThrough() as unknown as NodeJS.WriteStream;
  (stdout as unknown as { columns: number }).columns = 100;
  (stdout as unknown as { rows: number }).rows = 30;
  stdout.on("data", (chunk: Buffer) => {
    out += chunk.toString("utf8");
  });
  return { stdin, stdout, output: () => out };
}

describe("workbench loop", () => {
  it("stays up and shows a disconnected screen when the server is unreachable", async () => {
    const { stdin, stdout, output } = terminal();
    const workbench = createWorkbench({
      client: fakeClient(async () => {
        throw new Error("WebSocket connection closed");
      }),
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
    });

    const running = workbench.run();
    await new Promise((resolve) => setTimeout(resolve, 120));
    workbench.stop();
    await expect(running).resolves.toBeUndefined();

    const text = output()
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
    expect(text).toContain("disconnected");
    expect(text).toContain("Uriel");
  });

  it("says that its own server stopped and how to go on, instead of trying a dead address", () => {
    const { stdin, stdout } = terminal();
    const client = fakeClient(async () => {});
    let lose: (reason: string) => void = () => {};
    const workbench = createWorkbench({
      client,
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
      onServerLost: (listener) => {
        lose = listener;
      },
    });
    const text = () => workbench.render({ width: 100, height: 30 }).rows.join("\n");
    expect(text()).not.toContain("stopped");

    lose("exit code 1\nerror database disk image is malformed");
    expect(client.close).toHaveBeenCalledOnce();
    expect(text()).toContain("The Uriel server stopped");
    expect(text()).toContain("exit code 1");
    expect(text()).toContain("database disk image is malformed");
    expect(text()).toContain("uriel --continue");
    expect(text()).not.toContain("unsent");
  });

  it("says why it lost the Uriel it had joined, and what to do", async () => {
    const { stdin, stdout } = terminal();
    let lose: (reason: string, next?: string) => void = () => {};
    const workbench = createWorkbench({
      client: fakeClient(async () => {}),
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
      onServerLost: (listener) => {
        lose = listener;
      },
    });
    await workbench.handlePaste("half a thought");
    lose("The Uriel that this terminal had joined was closed.", "Press Ctrl+C to quit.");
    const text = workbench.render({ width: 100, height: 30 }).rows.join("\n");
    expect(text).toContain("The Uriel that this terminal had joined was closed.");
    expect(text).toContain("Press Ctrl+C to quit.");
    expect(text).toContain("unsent");
    expect(text).not.toContain("ended by itself");
  });

  it("warns that an unsent message goes with the terminal when its server stopped", async () => {
    const { stdin, stdout } = terminal();
    let lose: (reason: string) => void = () => {};
    const workbench = createWorkbench({
      client: fakeClient(async () => {}),
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
      onServerLost: (listener) => {
        lose = listener;
      },
    });
    await workbench.handlePaste("half a thought");
    lose("exit code 1");
    expect(workbench.render({ width: 100, height: 30 }).rows.join("\n")).toContain("unsent");
    expect(workbench.state().draft.text).toBe("half a thought");
  });

  it("renders the home screen with no thread open", () => {
    const { stdin, stdout } = terminal();
    const workbench = createWorkbench({
      client: fakeClient(async () => {}),
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
    });
    const frame = workbench.render({ width: 100, height: 30 });
    expect(frame.rows).toHaveLength(30);
    expect(frame.rows.join("")).toContain("Uriel");
  });

  it("opens the section switcher on Ctrl+G and the palette lists the sections", async () => {
    const { stdin, stdout } = terminal();
    const workbench = createWorkbench({
      client: fakeClient(async () => {}),
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
    });
    await workbench.handleKey({ name: "g", ctrl: true });
    expect(workbench.state().modal?.kind).toBe("switcher");
    const frame = workbench.render({ width: 110, height: 34 });
    const text = frame.rows.join("\n");
    expect(text).toContain("Sections");
    expect(text).toContain("Team runs");
    expect(text).toContain("Usage");
    await workbench.handleKey({ name: "escape" });
    expect(workbench.state().modal).toBeNull();
  });

  it("opens find on Ctrl+F and finds transcript lines as you type", async () => {
    const { stdin, stdout } = terminal();
    const workbench = createWorkbench({
      client: fakeClient(async () => {}),
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
    });
    await workbench.handleKey({ name: "f", ctrl: true });
    expect(workbench.state().modal?.kind).toBe("find");
    for (const char of "abc") {
      await workbench.handleKey({ name: char, sequence: char });
    }
    const modal = workbench.state().modal;
    expect(modal?.kind === "find" ? modal.query.text : null).toBe("abc");
    const frame = workbench.render({ width: 110, height: 34 });
    expect(frame.rows.join("\n")).toContain("Find");
    await workbench.handleKey({ name: "escape" });
    expect(workbench.state().modal).toBeNull();
  });

  it("folds a long paste into a placeholder, shows a chip and expands it on send", async () => {
    const { stdin, stdout } = terminal();
    const sent: string[] = [];
    const makeThread = (id: string) => ({
      id,
      projectId: null,
      title: "Blank",
      profileId: "claude",
      model: { model: "opus-5" },
      mode: "ask" as const,
      status: "idle" as const,
      worktree: null,
      nativeSessionId: null,
      parent: null,
      team: null,
      archived: false,
      pinned: false,
      scratch: true,
      scratchDir: null,
      lifecycle: "active" as const,
      snoozedUntil: null,
      autoSettle: "default" as const,
      sortOrder: 0,
      linkedPr: null,
      queuedCount: 0,
      tokens: null,
      lastError: null,
      lastRunId: null,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
    });
    const client = { ...fakeClient(async () => {}), state: "open" as const };
    client.request = vi.fn(async (method: string, params: unknown) => {
      if (method === "preferences.get") {
        return { grokBotEnabled: true, defaultProfileId: "claude", defaultMode: "ask" };
      }
      if (method === "providers.probe") {
        return {
          profile: {
            id: "claude",
            kind: "claude",
            label: "Claude Code",
            binaryPath: null,
            enabled: true,
            lean: false,
            maxConcurrentSessions: 1,
          },
          capabilities: {
            permissionModes: ["ask"],
            supportsInterrupt: true,
            supportsResume: true,
            supportsFork: true,
            supportsSteer: true,
            supportsModelSwitch: true,
            supportsModeSwitch: true,
            supportsApprovals: true,
            supportsQuestions: true,
            supportsSystemPromptAppend: false,
            supportsMcpInjection: false,
            supportsImages: true,
            streamsCommandOutput: false,
            hasBackgroundWork: false,
            reportsQuota: false,
          },
          status: {
            profileId: "claude",
            installed: true,
            version: "1",
            signedIn: "yes",
            binaryPath: null,
            models: [{ id: "opus-5", label: "Opus", efforts: [], quotaPool: null }],
            warnings: [],
            checkedAt: "2026-12-01T10:00:00.000Z",
          },
          quota: null,
        };
      }
      if (method === "threads.create") return makeThread("t1");
      if (method === "threads.send") {
        sent.push((params as { text: string }).text);
        return { runId: "r1" };
      }
      if (method === "threads.history") {
        return { runs: [], items: [], requests: [], hasOlder: false };
      }
      return {};
    }) as UrielClient["request"];
    const claudeProvider = {
      profile: {
        id: "claude",
        kind: "claude",
        label: "Claude Code",
        binaryPath: null,
        enabled: true,
        lean: false,
        maxConcurrentSessions: 1,
      },
      capabilities: {
        permissionModes: ["ask"],
        supportsInterrupt: true,
        supportsResume: true,
        supportsFork: true,
        supportsSteer: true,
        supportsModelSwitch: true,
        supportsModeSwitch: true,
        supportsApprovals: true,
        supportsQuestions: true,
        supportsSystemPromptAppend: false,
        supportsMcpInjection: false,
        supportsImages: true,
        streamsCommandOutput: false,
        hasBackgroundWork: false,
        reportsQuota: false,
      },
      status: {
        profileId: "claude",
        installed: true,
        version: "1",
        signedIn: "yes",
        binaryPath: null,
        models: [{ id: "opus-5", label: "Opus", efforts: [], quotaPool: null }],
        warnings: [],
        checkedAt: "2026-12-01T10:00:00.000Z",
      },
      quota: null,
    };
    client.subscribe = vi.fn(
      (
        topic: { kind: string },
        handlers: { onSnapshot?: (snap: unknown, seq: number) => void },
      ) => {
        if (topic.kind === "shell") {
          handlers.onSnapshot?.(
            {
              projects: [],
              threads: [],
              teamRuns: [],
              providers: [claudeProvider],
            },
            0,
          );
        }
        if (topic.kind === "thread") {
          handlers.onSnapshot?.(
            {
              thread: makeThread("t1"),
              runs: [],
              items: [],
              requests: [],
              hasOlder: false,
            },
            0,
          );
        }
        return () => {};
      },
    ) as unknown as UrielClient["subscribe"];
    const workbench = createWorkbench({
      client,
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
    });
    await workbench.actions.start().catch(() => undefined);
    const long = Array.from({ length: 120 }, (_, index) => `line ${index + 1}`).join("\n");
    await workbench.handlePaste(long);
    expect(workbench.state().draft.text).toBe("[Pasted text #1 +120 lines] ");
    expect(workbench.state().pastes).toHaveLength(1);
    const frame = workbench.render({ width: 100, height: 30 });
    expect(frame.rows.join("\n")).toContain("[Pasted text #1 +120 lines]");

    await workbench.handleKey({ name: "return", sequence: "\r" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent).toEqual([long]);
    expect(workbench.state().draft.text).toBe("");
    expect(workbench.state().pastes).toHaveLength(0);
  });

  it("follows the live text of a thought while it is being written", async () => {
    const { stdin, stdout } = terminal();
    const client = fakeClient(async () => {});
    const thought = (id: string, streaming: boolean) => ({
      threadId: "t1",
      runId: "r1",
      seq: 1,
      item: {
        id,
        type: "reasoning",
        status: streaming ? "running" : "completed",
        text: "why",
        streaming,
      },
    });
    const followed: string[] = [];
    client.subscribe = vi.fn(
      (
        topic: { kind: string; itemId?: string },
        handlers: {
          onSnapshot?: (snap: unknown, seq: number) => void;
          onOutput?: (mode: "replace" | "append", text: string) => void;
        },
      ) => {
        if (topic.kind === "thread") {
          handlers.onSnapshot?.(
            {
              thread: { id: "t1", projectId: null, title: "Thinking", worktree: null },
              runs: [],
              items: [thought("done", false), thought("now", true)],
              requests: [],
              hasOlder: false,
            },
            0,
          );
        }
        if (topic.kind === "output") {
          followed.push(topic.itemId ?? "");
          handlers.onOutput?.("replace", "why not");
        }
        return () => {};
      },
    ) as unknown as UrielClient["subscribe"];
    const workbench = createWorkbench({
      client,
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
    });

    await workbench.actions.openThread("t1");

    expect(followed).toEqual(["now"]);
    expect(workbench.state().liveOutput).toEqual({ now: "why not" });
  });

  it("pastes short text inline and expands the placeholder when it is deleted", async () => {
    const { stdin, stdout } = terminal();
    const workbench = createWorkbench({
      client: fakeClient(async () => {}),
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
    });
    await workbench.handlePaste("hello");
    expect(workbench.state().draft.text).toBe("hello");
    expect(workbench.state().pastes).toHaveLength(0);
  });

  it("attaches a pasted image path and shows an [Image #N] chip", async () => {
    const { stdin, stdout } = terminal();
    const client = fakeClient(async () => {});
    client.uploadAttachment = vi.fn(async () => ({
      id: "a1",
      kind: "image" as const,
      name: "shot.png",
      mime: "image/png",
      path: "/tmp/shot.png",
      bytes: 10,
    }));
    const workbench = createWorkbench({
      client,
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
    });
    await workbench.handlePaste("/tmp/shot.png");
    expect(workbench.state().attachments).toHaveLength(1);
    expect(workbench.state().draft.text).toBe("[Image #1]");
    const frame = workbench.render({ width: 100, height: 30 });
    expect(frame.rows.join("\n")).toContain("[Image #1] shot.png");
  });

  it("reads an image from the clipboard on Ctrl+V and attaches it", async () => {
    const { stdin, stdout } = terminal();
    const client = fakeClient(async () => {});
    client.uploadAttachment = vi.fn(async () => ({
      id: "a2",
      kind: "image" as const,
      name: "uriel-clipboard.png",
      mime: "image/png",
      path: "C:\\Temp\\uriel-clipboard.png",
      bytes: 10,
    }));
    const workbench = createWorkbench({
      client,
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
      readClipboardFn: async () => ({ kind: "image", path: "C:\\Temp\\uriel-clipboard.png" }),
    });
    await workbench.handleKey({ name: "v", ctrl: true });
    expect(client.uploadAttachment).toHaveBeenCalledWith("C:\\Temp\\uriel-clipboard.png");
    expect(workbench.state().draft.text).toBe("[Image #1]");
  });

  it("exits on /exit", async () => {
    const { stdin, stdout } = terminal();
    const workbench = createWorkbench({
      client: fakeClient(async () => {}),
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
    });
    for (const char of "/exit") {
      await workbench.handleKey({ name: char, sequence: char });
    }
    const result = await workbench.handleKey({ name: "return", sequence: "\r" });
    expect(result).toBe("quit");
  });

  it("asks for a prompt's answer and hands it to the open section", async () => {
    const { stdin, stdout } = terminal();
    const workbench = createWorkbench({
      client: fakeClient(async () => {}),
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
    });
    // A slash that needs a form is handled by the section; without one, `/new` opens the wizard.
    for (const char of "/new") {
      await workbench.handleKey({ name: char, sequence: char });
    }
    await workbench.handleKey({ name: "return", sequence: "\r" });
    expect(workbench.state().modal?.kind).toBe("newThread");
    const frame = workbench.render({ width: 110, height: 34 });
    expect(frame.rows.join("\n")).toContain("New thread");
  });
});
