import { PassThrough } from "node:stream";
import type {
  LightMode,
  Project,
  ProviderEntry,
  RequestOption,
  RequestState,
  RuntimeRequest,
  Thread,
  ThreadSnapshot,
} from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { UrielClient } from "@/client/urielClient.js";
import type { attachTui } from "@/tuiApp.js";
import { stripAnsi } from "@/ui/ansi.js";
import { createTheme } from "@/ui/theme.js";
import { createWorkbench } from "./workbench.js";

function project(id: string, path: string, name = id): Project {
  return {
    id,
    name,
    path,
    checkCommand: null,
    defaultModel: null,
    defaultMode: "ask",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  };
}

function thread(partial: Partial<Thread> & { id: string }): Thread {
  return {
    projectId: null,
    title: partial.id,
    profileId: "claude",
    model: { model: "opus-5" },
    mode: "ask",
    status: "idle",
    worktree: null,
    nativeSessionId: null,
    parent: null,
    team: null,
    archived: false,
    pinned: false,
    scratch: false,
    scratchDir: null,
    lifecycle: "active",
    snoozedUntil: null,
    autoSettle: "default",
    sortOrder: 0,
    linkedPr: null,
    queuedCount: 0,
    tokens: null,
    lastError: null,
    lastRunId: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...partial,
  };
}

function snapshot(threadValue: Thread): ThreadSnapshot {
  return { thread: threadValue, runs: [], items: [], requests: [], hasOlder: false };
}

const claudeEntry: ProviderEntry = {
  profile: {
    id: "claude",
    kind: "claude",
    label: "Claude Code",
    binaryPath: null,
    enabled: true,
    lean: false,
    maxConcurrentSessions: 2,
  },
  capabilities: {
    permissionModes: ["ask", "plan"],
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
    supportsImages: false,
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

const approval: RequestState = {
  threadId: "t1",
  runId: "r1",
  status: "open",
  decision: null,
  resolvedAt: null,
  request: {
    kind: "approval",
    id: "req-1",
    subject: "command",
    title: "Run the test suite",
    detail: "pnpm test",
    options: [
      { id: "once", label: "Allow once", kind: "allow_once" },
      { id: "always", label: "Always allow", kind: "allow_always" },
      { id: "no", label: "Deny", kind: "reject_once" },
    ],
    openedAt: "2026-12-01T10:00:00.000Z",
  },
};

/** A workbench with one open conversation and a clock the test moves. */
async function open(
  options: {
    items?: unknown[];
    requests?: RequestState[];
    messages?: number;
    motion?: string;
    env?: NodeJS.ProcessEnv;
    attachFn?: typeof attachTui;
    /** The method the server answers with an error. */
    refuse?: string;
    /** What the server answers to a method. */
    answers?: Readonly<Record<string, unknown>>;
    thread?: Partial<Thread>;
    /** How the provider's threads can be light; by default they cannot. */
    lightThreads?: LightMode;
    hasBackgroundWork?: boolean;
  } = {},
) {
  const clock = { now: Date.parse("2026-12-01T10:05:00.000Z") };
  const shown = thread({ id: "t1", projectId: "p1", title: "Queue work", ...options.thread });
  const calls: { method: string; params: unknown }[] = [];
  let sendThread: (snap: ThreadSnapshot) => void = () => {};
  const snap = (requests: RequestState[]): ThreadSnapshot => ({
    ...snapshot(shown),
    requests,
    items: (options.items ??
      Array.from({ length: options.messages ?? 0 }, (_, index) => ({
        threadId: "t1",
        runId: "r1",
        seq: index + 1,
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
        item: {
          id: `m${index}`,
          type: "assistant_message",
          streaming: false,
          text: `answer number ${index}`,
          status: "completed",
        },
      }))) as unknown as ThreadSnapshot["items"],
  });
  const client = {
    state: "open",
    onStateChange: () => () => {},
    connect: async () => {},
    close: vi.fn(),
    health: vi.fn(async () => ({ ok: true })),
    listOpenAiModels: vi.fn(async () => []),
    runFuguCompletion: vi.fn(),
    uploadAttachment: vi.fn(),
    request: vi.fn(async (method: string, params: unknown) => {
      calls.push({ method, params });
      if (method === options.refuse) throw new Error("The database is locked");
      if (options.answers?.[method] !== undefined) return options.answers[method];
      return method === "preferences.get" ? { defaultProfileId: null, defaultMode: "ask" } : {};
    }),
    subscribe: vi.fn(
      (
        topic: { kind: string },
        handlers: { onSnapshot?: (value: unknown, seq: number) => void },
      ) => {
        if (topic.kind === "shell") {
          handlers.onSnapshot?.(
            {
              projects: [project("p1", "C:/work/queue", "queue")],
              threads: [shown],
              teamRuns: [],
              providers: [
                {
                  ...claudeEntry,
                  capabilities: {
                    ...claudeEntry.capabilities,
                    lightThreads: options.lightThreads,
                    hasBackgroundWork: options.hasBackgroundWork ?? false,
                  },
                },
              ],
            },
            0,
          );
        }
        if (topic.kind === "thread") {
          sendThread = (value) => handlers.onSnapshot?.(value, 0);
          sendThread(snap(options.requests ?? []));
        }
        return () => {};
      },
    ),
  } as unknown as UrielClient;
  const stdin = new PassThrough() as unknown as NodeJS.ReadStream;
  const stdout = new PassThrough() as unknown as NodeJS.WriteStream;
  Object.assign(stdout, { columns: 100, rows: 30 });
  const written: string[] = [];
  stdout.on("data", (chunk: Buffer) => written.push(chunk.toString("utf8")));
  const workbench = createWorkbench({
    client,
    config: {
      serverUrl: "http://127.0.0.1:9",
      sessionToken: null,
      noColor: true,
      env: options.env ?? {},
      explicitUrl: true,
      autoStart: false,
      serverEntry: null,
    },
    stdin,
    stdout,
    theme: createTheme({ noColor: true, env: { APP_TUI_MOTION: options.motion ?? "0" } }),
    now: () => clock.now,
    ...(options.attachFn === undefined ? {} : { attachFn: options.attachFn }),
  });
  await workbench.actions.start();
  const press = (name: string, extra: object = {}) => workbench.handleKey({ name, ...extra });
  const type = async (text: string): Promise<void> => {
    for (const char of text) {
      await workbench.handleKey({ name: char === " " ? "space" : char, sequence: char });
    }
  };
  const screen = (): string =>
    workbench.render({ width: 100, height: 30 }).rows.map(stripAnsi).join("\n");
  return {
    workbench,
    clock,
    calls,
    press,
    type,
    screen,
    written,
    stdin,
    ask: (requests: RequestState[]) => sendThread(snap(requests)),
    openThread: () => workbench.actions.openThread("t1"),
  };
}

const decisions = (calls: { method: string; params: unknown }[]) =>
  calls.filter((call) => call.method === "requests.respond" || /decide|respond/.test(call.method));

describe("answering an approval", () => {
  it("never decides from a letter inside a message", async () => {
    const app = await open({ requests: [approval] });
    await app.openThread();
    app.clock.now += 5_000;
    await app.type("why any of this");
    expect(app.workbench.state().draft.text).toBe("why any of this");
    expect(decisions(app.calls)).toEqual([]);
  });

  it("ignores a decision key pressed as the request appears", async () => {
    const app = await open();
    await app.openThread();
    app.ask([approval]);
    await app.press("y", { sequence: "y" });
    expect(decisions(app.calls)).toEqual([]);
  });

  it("confirms the option the arrows chose", async () => {
    const app = await open({ requests: [approval] });
    await app.openThread();
    app.clock.now += 5_000;
    await app.press("right");
    await app.press("return");
    expect(JSON.stringify(decisions(app.calls))).toContain('"always"');
  });
});

describe("answering an approval that leaves the project or the sandbox", () => {
  const asks = (extra: object, options?: RequestOption[]): RequestState => {
    const request = approval.request as Extract<RuntimeRequest, { kind: "approval" }>;
    return { ...approval, request: { ...request, ...extra, options: options ?? request.options } };
  };
  const answers = async (request: RequestState, keys: string[]): Promise<string> => {
    const app = await open({ requests: [request] });
    await app.openThread();
    app.clock.now += 5_000;
    for (const key of keys) await app.press(key);
    return JSON.stringify(decisions(app.calls).map((call) => call.params));
  };

  it.each([{ cwd: "D:/other" }, { leavesSandbox: true }])(
    "does not allow it with a single key: %j",
    async (extra) => {
      expect(await answers(asks(extra), ["y"])).toBe("[]");
      expect(await answers(asks(extra), ["a"])).toBe("[]");
      expect(await answers(asks(extra), ["return"])).toContain('"optionId":"no"');
      expect(await answers(asks(extra), ["right", "return"])).toContain('"optionId":"once"');
      expect(await answers(asks(extra), ["n"])).toContain('"optionId":"no"');
    },
  );

  it("starts on a refusal of its own when the agent offers none", async () => {
    const once: RequestOption[] = [{ id: "once", label: "Allow", kind: "allow_once" }];
    const request = asks({ leavesSandbox: true }, once);
    expect(await answers(request, ["return"])).toContain('"decline"');
    expect(await answers(request, ["right", "return"])).toContain('"optionId":"once"');
  });

  it("still takes one key for a command in a folder of the project", async () => {
    expect(await answers(asks({ cwd: "C:\\work\\queue\\apps" }), ["y"])).toContain('"once"');
  });
});

describe("attaching another tool", () => {
  it("hands it the environment the config cleaned", async () => {
    const env = { PATH: "C:/bin" };
    const attachFn = vi.fn(async () => ({ exitCode: 0, signal: null }));
    const app = await open({ env, attachFn: attachFn as unknown as typeof attachTui });
    await app.openThread();
    await app.workbench.actions.attachProvider();
    expect(attachFn).toHaveBeenCalledWith(expect.any(String), [], { env });
  });

  it("says that the tool is not installed", async () => {
    const attachFn = vi.fn(async () => {
      throw new Error("claude was not found on PATH.");
    });
    const app = await open({ attachFn });
    await app.openThread();
    await app.workbench.actions.attachProvider();
    expect(app.workbench.state().toast).toMatchObject({
      kind: "danger",
      text: "claude was not found on PATH.",
    });
  });
});

describe("opening a pull request", () => {
  it("says so when its address is not one for a browser", async () => {
    const pullRequest = {
      number: 7,
      title: "Add ledger",
      state: "OPEN",
      draft: false,
      url: "file:///C:/Windows/System32/calc.exe",
      author: "kim",
      headRefName: "feat/ledger",
      baseRefName: "main",
      updatedAt: "2026-12-01T10:00:00.000Z",
    };
    const app = await open({
      answers: {
        "git.listPullRequests": { available: true, reason: null, items: [pullRequest] },
        "git.getPullRequest": {
          ...pullRequest,
          additions: 1,
          deletions: 0,
          changedFiles: 1,
          mergeable: null,
          checks: [],
          comments: [],
        },
      },
    });
    await app.openThread();
    await app.type("/pr");
    await app.press("return");
    expect(app.screen()).toContain("#7 Add ledger");
    await app.press("return");
    await app.type("o");
    expect(app.workbench.state().toast).toMatchObject({
      kind: "danger",
      text: "That is not a web address, so it was not opened.",
    });
  });
});

describe("slash menu", () => {
  it("moves with the arrows and completes with Tab", async () => {
    const app = await open();
    await app.type("/mod");
    expect(app.screen()).toContain("/model");
    await app.press("tab");
    expect(app.workbench.state().draft.text).toBe("/model ");
    await app.press("escape");
    await app.type("/");
    await app.press("down");
    expect(app.workbench.state().slashIndex).toBe(1);
    await app.press("up");
    await app.press("up");
    expect(app.workbench.state().slashIndex).toBeGreaterThan(5);
  });

  it("runs the highlighted command from a partial name", async () => {
    const app = await open();
    await app.type("/hel");
    await app.press("return");
    expect(app.workbench.state().modal?.kind).toBe("help");
    expect(app.workbench.state().draft.text).toBe("");
  });
});

describe("dialogs", () => {
  it("searches with every letter and deletes with Backspace", async () => {
    const app = await open();
    await app.press("k", { ctrl: true });
    await app.type("fork j x");
    await app.press("backspace");
    const modal = app.workbench.state().modal;
    expect(modal?.kind === "palette" ? modal.query.text : null).toBe("fork j ");
  });

  it("moves between wizard fields with up and down and changes them with left and right", async () => {
    const app = await open();
    const draft = () => {
      const modal = app.workbench.state().modal;
      return modal?.kind === "newThread" ? modal.draft : null;
    };
    await app.press("n", { ctrl: true });
    for (let step = 0; step < 3; step++) await app.press("down");
    expect(draft()?.field).toBe(3);
    const before = draft()?.mode;
    await app.press("right");
    expect(draft()?.mode).not.toBe(before);
    await app.press("left");
    expect(draft()?.mode).toBe(before);
    await app.press("up");
    expect(draft()?.field).toBe(2);
  });
});

describe("light threads", () => {
  const updates = (calls: { method: string; params: unknown }[]) =>
    calls.filter((call) => call.method === "threads.update").map((call) => call.params);
  const flat = (screen: string) => screen.replace(/[\s│]+/g, " ");

  it("turns light on with /light and says what is left out", async () => {
    const app = await open({ lightThreads: "keepsProject" });
    await app.openThread();
    await app.type("/light");
    await app.press("return");
    expect(updates(app.calls)).toEqual([{ threadId: "t1", patch: { light: true } }]);
    expect(app.screen()).toContain("Light from the next message");
    expect(flat(app.screen())).toContain("your own hooks, plugins, skills and MCP servers");
  });

  it("turns it off again, and shows a light thread as light", async () => {
    const app = await open({ lightThreads: "keepsProject", thread: { light: true } });
    await app.openThread();
    expect(app.screen()).toContain("ask · light · opus-5");
    await app.type("/light");
    await app.press("return");
    expect(updates(app.calls)).toEqual([{ threadId: "t1", patch: { light: false } }]);
    expect(app.workbench.state().toast?.text).toBe("Full setup from the next message.");
  });

  it("says that a switch waits for work in the background", async () => {
    const waits = "from the next message, or once background work is done";
    for (const light of [true, false]) {
      const thread = { light: !light };
      const app = await open({ lightThreads: "keepsProject", hasBackgroundWork: true, thread });
      await app.openThread();
      await app.type("/light");
      await app.press("return");
      expect(flat(app.screen())).toContain(light ? `Light ${waits}` : `Full setup ${waits}.`);
    }
  });

  it("claims nothing when the server says no", async () => {
    const app = await open({ lightThreads: "keepsProject", refuse: "threads.update" });
    await app.openThread();
    await app.type("/light");
    await app.press("return");
    expect(app.workbench.state().toast?.text).toBe("The database is locked");
    expect(app.workbench.state().modal).toBeNull();
  });

  it.each([
    ["the provider has no light mode", {}],
    [
      "the thread is a team's",
      {
        lightThreads: "keepsProject",
        thread: { light: true, team: { runId: "r", taskId: null, role: "conductor" } },
      },
    ],
  ] satisfies [string, Parameters<typeof open>[0]][])(
    "changes nothing when %s, and says so",
    async (_label, options) => {
      const app = await open(options);
      await app.openThread();
      expect(app.screen()).not.toContain("· light ·");
      await app.type("/light");
      await app.press("return");
      expect(updates(app.calls)).toEqual([]);
      expect(app.workbench.state().toast?.text).toBe("This thread has no light mode.");
    },
  );

  it("can be chosen for a new thread, where its row says what is left out", async () => {
    const app = await open({ lightThreads: "leavesProjectOut" });
    await app.press("n", { ctrl: true });
    await app.press("up");
    expect(flat(app.screen())).toContain("Light ‹ no ›");
    expect(flat(app.screen())).toContain("Leaves out hooks, plugins, apps and MCP servers");
    await app.press("right");
    await app.press("return");
    expect(app.calls.find((call) => call.method === "threads.create")?.params).toMatchObject({
      light: true,
    });
  });

  it("is not sent for a provider without it", async () => {
    const app = await open();
    await app.press("n", { ctrl: true });
    await app.press("up");
    expect(flat(app.screen())).toContain("Light ‹ not with this provider ›");
    await app.press("right");
    await app.press("return");
    const created = app.calls.find((call) => call.method === "threads.create");
    expect(created).toBeDefined();
    expect(JSON.stringify(created)).not.toContain("light");
  });
});

describe("the pairing notice", () => {
  const urls = ["http://100.84.12.7:4317/pair", "http://192.168.1.20:4317/pair"];

  async function pair(size: { width: number; height: number }) {
    const app = await open({
      answers: {
        "backends.list": { clis: [] },
        "devices.list": [],
        "preferences.get": { remote: { enabled: true, host: "0.0.0.0", port: 4317 } },
        "devices.createPairingCode": {
          code: "K7Q-4XM",
          expiresAt: "2026-12-01T10:15:00.000Z",
          urls,
          permissions: { filesystemWrite: true },
        },
      },
    });
    await app.type("/settings");
    await app.press("return");
    await app.type("n");
    await app.press("return");
    const shown = () => app.workbench.render(size).rows.map(stripAnsi).join("\n");
    return { ...app, shown };
  }

  it("shows all of it at once where the screen has the room", async () => {
    const { shown } = await pair({ width: 80, height: 24 });
    expect(shown()).toContain("K7Q-4XM");
    for (const url of urls) expect(shown()).toContain(url);
    expect(shown()).toContain("use Tailscale on both");
    expect(shown()).toContain("esc close");
    expect(shown()).not.toContain("more");
  });

  it("can be read to its end in a short terminal", async () => {
    const { shown, press } = await pair({ width: 100, height: 16 });
    expect(shown()).toContain("K7Q-4XM");
    expect(shown()).toMatch(/esc close +↓ \d+ more/);
    for (let step = 0; step < 30; step++) await press("down");
    expect(shown()).toMatch(/ devices\. +\n/);
    expect(shown()).toContain("esc close");
    await press("up");
    expect(shown()).toMatch(/↓ 1 more/);
  });
});

describe("reading a long conversation", () => {
  it("stops at the oldest line, so the first key back down moves the view", async () => {
    const app = await open({ messages: 60 });
    await app.openThread();
    app.screen();
    for (let step = 0; step < 40; step++) await app.press("pageup");
    const top = app.screen();
    expect(top).toContain("answer number 0");
    await app.press("pagedown");
    expect(app.screen()).not.toBe(top);
    expect(app.screen()).toContain("more below");
  });

  it("goes to the message Find has selected", async () => {
    const app = await open({ messages: 60 });
    await app.openThread();
    expect(app.screen()).not.toContain("answer number 7 ");
    await app.press("f", { ctrl: true });
    await app.type("number 7");
    await app.press("return");
    expect(app.workbench.state().modal).toBeNull();
    expect(app.screen()).toContain("answer number 7 ");
  });
});

describe("the running screen", () => {
  it("clears a finished toast without waiting for a key, and gives the screen back", async () => {
    const app = await open();
    const running = app.workbench.run();
    app.workbench.actions.toast("info", "Copied the link");
    await vi.waitFor(() => expect(app.written.join("")).toContain("Copied the link"));
    app.clock.now += 10_000;
    await vi.waitFor(() => expect(app.workbench.state().toast).toBeNull());
    app.workbench.stop();
    await running;
    expect(app.written.at(-1)).toContain("\u001b[?1049l");
  });

  /** Uriel running with pull request #7 selected, on a server that refuses one method. */
  async function runAtPullRequest(refuse: string) {
    const app = await open({
      refuse,
      answers: {
        "git.listPullRequests": {
          available: true,
          reason: null,
          items: [{ number: 7, title: "Add ledger", state: "OPEN", draft: false, author: "kim" }],
        },
      },
    });
    const running = app.workbench.run();
    await vi.waitFor(() => expect(app.written.join("")).toContain("queue"));
    const send = async (keys: string): Promise<void> => {
      for (const key of keys) {
        app.stdin.push(key);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    await send("/pr\r");
    await vi.waitFor(() => expect(app.screen()).toContain("#7 Add ledger"));
    const stop = async (): Promise<void> => {
      app.workbench.stop();
      await running;
    };
    return { app, send, stop };
  }

  it("shows why the server refused what a key asked for, and goes on", async () => {
    const { app, send, stop } = await runAtPullRequest("git.mergePullRequest");
    await send("m\r");
    await vi.waitFor(() =>
      expect(app.workbench.state().toast?.text).toBe("The database is locked"),
    );
    await send("?");
    await vi.waitFor(() => expect(app.workbench.state().modal?.kind).toBe("help"));
    await stop();
  });

  it("shows a refused pull request comment again with the reason, and posts it on Enter", async () => {
    const { app, send, stop } = await runAtPullRequest("git.commentPullRequest");
    const comments = () => app.calls.filter(({ method }) => method === "git.commentPullRequest");
    await send("clooks good\r");
    await vi.waitFor(() => expect(app.screen()).toContain("Not posted: The database is locked"));
    expect(app.screen()).toContain("looks good");
    await send("\r");
    await vi.waitFor(() => expect(comments()).toHaveLength(2));
    expect(comments()[1]?.params).toMatchObject({ number: 7, body: "looks good" });
    await stop();
  });

  it("writes nothing while idle with motion off", async () => {
    const app = await open();
    const running = app.workbench.run();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const before = app.written.length;
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(app.written.length).toBe(before);
    app.workbench.stop();
    await running;
  });
});

describe("opening and closing long items", () => {
  const entry = (id: string, item: object) => ({
    threadId: "t1",
    runId: "r1",
    seq: 1,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    item: { id, status: "completed", ...item },
  });
  const command = (id: string, lines: number) =>
    entry(id, {
      type: "command",
      command: `run ${id}`,
      exitCode: 0,
      outputTruncated: false,
      outputPreview: Array.from({ length: lines }, (_, index) => `${id} line ${index + 1}.`).join(
        "\n",
      ),
    });
  const rowOf = (screen: string, text: string): number =>
    screen.split("\n").findIndex((row) => row.includes(text));
  type App = Awaited<ReturnType<typeof open>>;
  const clickOn = (app: App, text: string) =>
    app.workbench.handleMouse({ kind: "click", row: rowOf(app.screen(), text) + 1, col: 10 });
  const message = (id: string, text: string) =>
    entry(id, { type: "assistant_message", text, streaming: false });

  it("folds the steps between messages into one line that a click opens and closes", async () => {
    const app = await open({
      items: [
        entry("t", { type: "reasoning", text: "a private thought", streaming: false }),
        message("m1", "First finding"),
        command("one", 2),
        command("two", 2),
        message("m2", "Second finding"),
      ],
    });
    await app.openThread();
    const closed = app.screen();
    expect(closed).toContain("+ 1 thought");
    expect(closed).toContain("+ 2 commands");
    expect(closed).not.toContain("$ run one");
    await clickOn(app, "+ 2 commands");
    const opened = app.screen();
    expect(opened).toContain("$ run one");
    expect(opened).toContain("$ run two");
    expect(opened).toContain("+ 1 thought");
    expect(rowOf(opened, "− 2 commands")).toBe(rowOf(closed, "+ 2 commands"));
    await clickOn(app, "$ run one");
    expect(app.screen()).toBe(opened);
    await clickOn(app, "− 2 commands");
    expect(app.screen()).toBe(closed);
  });

  it("keeps a running step in view under the closed line", async () => {
    const app = await open({
      items: [
        command("one", 2),
        entry("two", {
          type: "command",
          command: "run two",
          status: "running",
          outputTruncated: false,
        }),
      ],
    });
    await app.openThread();
    expect(app.screen()).toContain("+ 1 command");
    expect(app.screen()).not.toContain("$ run one");
    expect(app.screen()).toContain("$ run two");
  });

  it("opens the closed line that hides what Find selected", async () => {
    const app = await open({ items: [command("one", 2), message("m", "Done")] });
    await app.openThread();
    expect(app.screen()).not.toContain("$ run one");
    await app.press("f", { ctrl: true });
    await app.type("run one");
    await app.press("return");
    expect(app.screen()).toContain("$ run one");
  });

  it("opens the clicked output in full, holds its place, and closes it again", async () => {
    const app = await open({ items: [command("one", 9), command("two", 9)] });
    await app.openThread();
    await clickOn(app, "+ 2 commands");
    const short = app.screen();
    expect(short).toContain("6 earlier lines · click to open");
    expect(short).not.toContain("one line 1.");
    const click = { kind: "click", row: rowOf(short, "$ run one") + 1, col: 10 } as const;
    await app.workbench.handleMouse(click);
    const full = app.screen();
    expect(full).toContain("one line 1.");
    expect(full).not.toContain("two line 1.");
    expect(rowOf(full, "$ run one")).toBe(rowOf(short, "$ run one"));
    await app.workbench.handleMouse(click);
    expect(app.screen()).toBe(short);
  });

  it("lands on the heading when a long item is closed from its end", async () => {
    const app = await open({
      items: [command("long", 80), ...["b", "c", "d", "e", "f"].map((id) => command(id, 9))],
    });
    await app.openThread();
    app.screen();
    await app.press("tab");
    await app.press("z", { shift: true });
    await app.press("z", { shift: true });
    for (let step = 0; step < 30; step++) await app.press("pageup");
    for (let step = 0; step < 6; step++) await app.press("pagedown");
    const end = rowOf(app.screen(), "long line 80.");
    expect(end).toBeGreaterThan(0);
    await app.workbench.handleMouse({ kind: "click", row: end + 1, col: 10 });
    expect(rowOf(app.screen(), "$ run long")).toBe(0);
  });

  it("opens and closes the last steps in view with z, and everything in stages with Z", async () => {
    const app = await open({
      items: [command("one", 5), message("m", "Halfway"), command("two", 5)],
    });
    await app.openThread();
    app.screen();
    await app.press("tab");
    const closed = app.screen();
    await app.press("z");
    expect(app.screen()).toContain("$ run two");
    expect(app.screen()).not.toContain("$ run one");
    await app.press("z");
    expect(app.screen()).toBe(closed);
    await app.press("z", { shift: true });
    expect(app.screen()).toContain("$ run one");
    expect(app.screen()).toContain("$ run two");
    expect(app.screen()).not.toMatch(/(one|two) line 1\./);
    await app.press("z", { shift: true });
    expect(app.screen()).toContain("one line 1.");
    expect(app.screen()).toContain("two line 1.");
    await app.press("z", { shift: true });
    expect(app.screen()).toBe(closed);
  });

  it("shows every line of an opened diff and the whole of a long line", async () => {
    const long = `const value = "${"x".repeat(150)}END";`;
    const diff = [
      "@@ -0,0 +1,20 @@",
      ...Array.from({ length: 19 }, (_, i) => `+row ${i + 1}.`),
      `+${long}`,
    ];
    const app = await open({
      items: [
        entry("d", {
          type: "file_change",
          changes: [{ path: "src/a.ts", kind: "edit", diff: diff.join("\n") }],
        }),
      ],
    });
    await app.openThread();
    await clickOn(app, "+ 1 edit");
    expect(app.screen()).toContain("9 more lines · click to open");
    await app.workbench.handleMouse({
      kind: "click",
      row: rowOf(app.screen(), "src/a.ts") + 1,
      col: 10,
    });
    for (let step = 0; step < 5; step++) await app.press("pagedown");
    expect(app.screen()).toContain("row 19.");
    expect(app.screen()).toContain("END");
  });

  it("scrolls with the wheel and ignores clicks on anything that does not fold", async () => {
    const app = await open({ messages: 60 });
    await app.openThread();
    app.screen();
    await app.workbench.handleMouse({ kind: "wheelUp", row: 5, col: 5 });
    expect(app.workbench.state().scrollFromBottom).toBe(3);
    const before = app.screen();
    await app.workbench.handleMouse({ kind: "click", row: 5, col: 5 });
    expect(app.screen()).toBe(before);
  });
});

describe("settling, archiving and deleting", () => {
  const cases = [
    { action: "settle", method: "threads.update", done: "Settled." },
    { action: "archive", method: "threads.update", done: "Archived." },
    { action: "delete", method: "threads.delete", done: "Deleted." },
  ];
  async function carryOut(action: string, refuse?: string) {
    const app = await open(refuse === undefined ? {} : { refuse });
    await app.openThread();
    await app.type(`/${action}`);
    await app.press("return");
    if (app.workbench.state().modal?.kind === "confirm") await app.press("return");
    return app;
  }

  it.each(cases)("says $done only after the server did it", async ({ action, method, done }) => {
    const app = await carryOut(action);
    expect(app.calls.map((call) => call.method)).toContain(method);
    expect(app.workbench.state().toast?.text).toBe(done);
    expect(app.workbench.state().thread === null).toBe(action === "delete");
  });

  it.each(cases)("keeps the thread and shows why $action failed", async ({ action, method }) => {
    const app = await carryOut(action, method);
    expect(app.calls.map((call) => call.method)).toContain(method);
    expect(app.workbench.state().toast).toMatchObject({
      kind: "danger",
      text: "The database is locked",
    });
    expect(app.workbench.state().thread?.thread.id).toBe("t1");
  });

  const worktree = { path: "D:\\data\\worktrees\\t-1", branch: "chorus/fix", baseRef: "main" };
  async function askToDelete(change: Partial<Thread>, answer: unknown = { ok: true }) {
    const app = await open({ thread: change, answers: { "threads.delete": answer } });
    await app.openThread();
    await app.type("/delete");
    await app.press("return");
    return app;
  }

  it("says before deleting that the worktree and its ignored files go too", async () => {
    const app = await askToDelete({ worktree });
    const asked = app.screen().replace(/[\s│]+/g, " ");
    expect(asked).toContain("Its worktree is deleted too, with the ignored files in it");
    expect(asked).toContain('The branch "chorus/fix" stays.');
    expect(asked).toContain("The worktree is kept if it has uncommitted changes");
    expect(asked).toContain(worktree.path);
    expect(app.calls.map((call) => call.method)).not.toContain("threads.delete");
  });

  it.each([
    ["has none", {}],
    ["shares the one of its team", { worktree, team: { runId: "r", taskId: "t", role: "worker" } }],
  ] satisfies [string, Partial<Thread>][])(
    "names no worktree when the thread %s",
    async (_label, change) => {
      const app = await askToDelete(change);
      expect(app.screen()).toContain("This cannot be undone.");
      expect(app.screen()).not.toContain("orktree is");
    },
  );

  it("names a worktree that was kept, and why", async () => {
    const keptWorktree = { path: worktree.path, reason: "It has changes that are not committed." };
    const app = await askToDelete({ worktree }, { ok: true, keptWorktree });
    await app.press("return");
    expect(app.workbench.state().thread).toBeNull();
    expect(app.screen()).toContain("Thread deleted, but its worktree was kept");
    expect(app.screen()).toContain(keptWorktree.reason);
    expect(app.screen()).toContain(worktree.path);
  });
});

describe("remembering a fact", () => {
  it("runs from the message box, and Esc leaves the words there to edit", async () => {
    const line = "- The dev port is 4173. (2026-12-27)";
    const app = await open({
      answers: {
        "projectFacts.propose": {
          file: "CLAUDE.md",
          fileExists: true,
          firstLine: 7,
          lines: [{ kind: "added", text: line }],
          note: null,
          revision: "revision-1",
        },
        "projectFacts.apply": { status: "written", file: "CLAUDE.md" },
      },
    });
    await app.openThread();
    const applied = () => app.calls.filter((call) => call.method === "projectFacts.apply");

    await app.type("/remember");
    await app.press("return");
    expect(app.workbench.state().draft.text).toBe("/remember ");
    await app.type("The dev port is 4173.");
    await app.press("return");
    expect(app.screen()).toContain(line);

    await app.press("escape");
    expect(app.workbench.state().modal).toBeNull();
    expect(app.workbench.state().draft.text).toBe("/remember The dev port is 4173.");
    expect(applied()).toEqual([]);

    await app.press("return");
    app.clock.now += 1_000;
    await app.press("return");
    expect(applied()).toHaveLength(1);
    expect(app.workbench.state().draft.text).toBe("");
    expect(app.calls.some((call) => call.method === "threads.send")).toBe(false);
  });
});
