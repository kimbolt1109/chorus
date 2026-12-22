import { PassThrough } from "node:stream";
import type { Project, ProviderEntry, ShellSnapshot, Thread, ThreadSnapshot } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { UrielClient } from "@/client/urielClient.js";
import type { TuiConfig } from "@/config.js";
import { createTheme } from "@/ui/theme.js";
import { createWorkbench } from "./workbench.js";

function config(): TuiConfig {
  return {
    serverUrl: "http://127.0.0.1:9",
    sessionToken: null,
    noColor: true,
    env: {},
    explicitUrl: true,
    autoStart: false,
    serverEntry: null,
  };
}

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

/** A scripted server: shell state, projects.add, threads.create, and thread snapshots. */
function fakeServer(options: {
  projects?: Project[];
  threads?: Thread[];
  providers?: ProviderEntry[];
}) {
  const projects = [...(options.projects ?? [])];
  const threads = [...(options.threads ?? [])];
  const shell: ShellSnapshot = {
    projects,
    threads,
    teamRuns: [],
    providers: options.providers ?? [claudeEntry],
  };
  let nextId = 1;
  const requests: Array<{ method: string; params: unknown }> = [];
  const shellHandlers: Array<(snapshot: ShellSnapshot) => void> = [];
  const threadHandlers = new Map<string, (snap: ThreadSnapshot) => void>();

  function emitShell(): void {
    shell.projects.length = 0;
    shell.projects.push(...projects);
    shell.threads.length = 0;
    shell.threads.push(...threads);
    for (const handler of shellHandlers) handler({ ...shell });
  }

  const request = async (method: string, params: unknown): Promise<unknown> => {
    requests.push({ method, params });
    switch (method) {
      case "preferences.get":
        return { ...({} as object), defaultProfileId: null, defaultMode: "ask" };
      case "projects.add": {
        const input = params as { path: string; name?: string };
        const added = project(
          `p${projects.length + 1}`,
          input.path,
          input.name ?? input.path.split(/[\\/]/).pop() ?? "p",
        );
        projects.push(added);
        emitShell();
        return added;
      }
      case "threads.create": {
        const input = params as {
          projectId: string | null;
          profileId: string;
          model: { model: string };
          mode: "ask";
        };
        const created = thread({
          id: `t${nextId++}`,
          projectId: input.projectId,
          profileId: input.profileId,
          model: input.model,
          mode: input.mode,
          scratch: input.projectId === null,
        });
        threads.push(created);
        emitShell();
        return created;
      }
      case "threads.send":
        return { runId: "r1" };
      case "threads.history":
        return { runs: [], items: [], requests: [], hasOlder: false };
      default:
        throw new Error(`unexpected ${method}`);
    }
  };

  const client = {
    state: "open",
    onStateChange: () => () => {},
    connect: vi.fn(async () => {}),
    close: vi.fn(),
    request: request as unknown as UrielClient["request"],
    subscribe: (
      topic: { kind: string; threadId?: string },
      handlers: { onSnapshot: (snapshot: unknown) => void },
    ) => {
      if (topic.kind === "shell") {
        shellHandlers.push(handlers.onSnapshot as (snapshot: ShellSnapshot) => void);
        handlers.onSnapshot({ ...shell });
      }
      if (topic.kind === "thread" && topic.threadId !== undefined) {
        threadHandlers.set(topic.threadId, handlers.onSnapshot as (snap: ThreadSnapshot) => void);
        const found = threads.find((item) => item.id === topic.threadId);
        if (found !== undefined) handlers.onSnapshot(snapshot(found));
      }
      return () => {};
    },
    health: vi.fn(async () => ({ ok: true })),
    listOpenAiModels: vi.fn(async () => []),
    runFuguCompletion: vi.fn(),
    uploadAttachment: vi.fn(),
  } as unknown as UrielClient;

  return { client, requests, projects, threads, emitShell };
}

function start(
  server: ReturnType<typeof fakeServer>,
  launch: { cwd?: string; launchMode?: "new" | "continue" | "resume"; launchThreadId?: string },
) {
  const stdin = new PassThrough() as unknown as NodeJS.ReadStream;
  (stdin as unknown as { isTTY: boolean }).isTTY = false;
  const stdout = new PassThrough() as unknown as NodeJS.WriteStream;
  (stdout as unknown as { columns: number }).columns = 120;
  (stdout as unknown as { rows: number }).rows = 34;
  const workbench = createWorkbench({
    client: server.client,
    config: config(),
    stdin,
    stdout,
    theme: createTheme({ noColor: true }),
    ...launch,
  });
  void workbench.run();
  return workbench;
}

async function settle(ms = 250): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function plain(workbench: ReturnType<typeof createWorkbench>): string {
  return (
    workbench
      .render({ width: 120, height: 34 })
      .rows.join("\n")
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
  );
}

describe("workbench launch from a folder", () => {
  it("registers the folder as a project and opens a new thread there on the first message", async () => {
    const server = fakeServer({ projects: [], threads: [] });
    const workbench = start(server, { cwd: "C:\\work\\app", launchMode: "new" });
    await settle(350);
    expect(server.requests.some((call) => call.method === "projects.add")).toBe(true);
    expect(workbench.state().launchProjectId).not.toBeNull();
    expect(workbench.state().thread).toBeNull();
    expect(plain(workbench)).toContain("app");

    for (const ch of "hello") await workbench.handleKey({ name: ch, sequence: ch });
    await workbench.handleKey({ name: "return", sequence: "\r" });
    await settle(350);
    const create = server.requests.find((call) => call.method === "threads.create");
    expect(create?.params).toMatchObject({ projectId: workbench.state().launchProjectId });
    expect(server.requests.some((call) => call.method === "threads.send")).toBe(true);
    workbench.stop();
  });

  it("--continue opens the newest thread of the folder", async () => {
    const projects = [project("p1", "C:\\work\\app", "app")];
    const threads = [
      thread({ id: "old1", projectId: "p1", updatedAt: "2026-12-01T10:00:00.000Z" }),
      thread({ id: "new2", projectId: "p1", updatedAt: "2026-12-09T10:00:00.000Z" }),
      thread({ id: "elsewhere", projectId: "p9", updatedAt: "2026-12-10T10:00:00.000Z" }),
    ];
    const server = fakeServer({ projects, threads });
    const workbench = start(server, { cwd: "C:\\work\\app", launchMode: "continue" });
    await settle(350);
    expect(workbench.state().thread?.thread.id).toBe("new2");
    expect(serversProjectsUnchanged(server)).toBe(true);
    workbench.stop();
  });

  it("--continue in a folder without threads leaves the conversation empty", async () => {
    const server = fakeServer({ projects: [], threads: [] });
    const workbench = start(server, { cwd: "C:\\work\\empty", launchMode: "continue" });
    await settle(350);
    expect(workbench.state().thread).toBeNull();
    expect(workbench.state().toast?.kind).toBe("info");
    workbench.stop();
  });

  it("--resume opens a picker of the folder's threads and Enter opens the chosen one", async () => {
    const projects = [project("p1", "C:\\work\\app", "app")];
    const threads = [
      thread({
        id: "t-old",
        projectId: "p1",
        title: "Older task",
        updatedAt: "2026-12-01T10:00:00.000Z",
      }),
      thread({
        id: "t-new",
        projectId: "p1",
        title: "Newer task",
        updatedAt: "2026-12-09T10:00:00.000Z",
      }),
    ];
    const server = fakeServer({ projects, threads });
    const workbench = start(server, { cwd: "C:\\work\\app", launchMode: "resume" });
    await settle(350);
    expect(workbench.state().modal?.kind).toBe("resume");
    expect(plain(workbench)).toContain("Newer task");
    await workbench.handleKey({ name: "return", sequence: "\r" });
    await settle(300);
    expect(workbench.state().thread?.thread.id).toBe("t-new");
    expect(workbench.state().modal).toBeNull();
    workbench.stop();
  });

  it("--resume <id> opens that thread directly", async () => {
    const projects = [project("p1", "C:\\work\\app", "app")];
    const threads = [thread({ id: "abc12345", projectId: "p1", title: "Picked" })];
    const server = fakeServer({ projects, threads });
    const workbench = start(server, {
      cwd: "C:\\work\\app",
      launchMode: "resume",
      launchThreadId: "abc1",
    });
    await settle(350);
    expect(workbench.state().thread?.thread.id).toBe("abc12345");
    expect(workbench.state().modal).toBeNull();
    workbench.stop();
  });

  it("--resume with an unknown id opens the picker and says so", async () => {
    const projects = [project("p1", "C:\\work\\app", "app")];
    const threads = [thread({ id: "abc12345", projectId: "p1", title: "Picked" })];
    const server = fakeServer({ projects, threads });
    const workbench = start(server, {
      cwd: "C:\\work\\app",
      launchMode: "resume",
      launchThreadId: "zzz",
    });
    await settle(350);
    expect(workbench.state().modal?.kind).toBe("resume");
    expect(workbench.state().toast?.kind).toBe("danger");
    workbench.stop();
  });

  it("a folder inside a project uses that project without registering another", async () => {
    const projects = [project("p1", "C:\\work\\app", "app")];
    const server = fakeServer({ projects, threads: [] });
    const workbench = start(server, { cwd: "C:\\work\\app\\packages\\ui", launchMode: "new" });
    await settle(350);
    expect(workbench.state().launchProjectId).toBe("p1");
    expect(server.requests.some((call) => call.method === "projects.add")).toBe(false);
    workbench.stop();
  });
});

function serversProjectsUnchanged(server: ReturnType<typeof fakeServer>): boolean {
  return !server.requests.some((call) => call.method === "projects.add");
}
