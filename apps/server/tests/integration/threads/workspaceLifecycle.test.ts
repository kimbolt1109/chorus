import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  applyShellEvent,
  ShellEventSchema,
  ShellSnapshotSchema,
  type RpcMethod,
  type RpcParams,
  type RpcResult,
  type ServerFrame,
  type ShellSnapshot,
  type Thread,
} from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";

import type { AdapterFactory } from "@/domain/providers/providerPorts.js";
import { createChorusApp, type ChorusApp } from "@/index.js";
import {
  createReplayAdapter,
  type ReplayAdapterOptions,
} from "@/infrastructure/providers/replay/replayAdapter.js";

import { depsStub } from "@tests/support/adapterDepsStub.js";
import {
  createRepo,
  createWorkspaceForTests,
  hermeticEnv,
  removeTempDirs,
  type TempRepo,
} from "@tests/support/gitRepo.js";

const POLL_INTERVAL_MS = 20;
const TIMEOUT_MS = 20_000;

/** One real WebSocket client mirroring the shell stream, exactly as the web store does. */
class LifecycleClient {
  private readonly socket: WebSocket;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private readonly opened: Promise<void>;
  private state: ShellSnapshot | null = null;
  private nextId = 0;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.socket.once("open", () => resolve());
      this.socket.once("error", (error) => reject(error));
    });
    this.socket.on("message", (raw) => this.handle(raw.toString()));
  }

  async ready(): Promise<void> {
    await this.opened;
    this.socket.send(
      JSON.stringify({ t: "sub", id: this.nextId++, topic: { kind: "shell" }, afterSeq: null }),
    );
    await this.waitFor(() => this.state, "the shell snapshot");
  }

  call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as RpcResult<M>),
        reject,
      });
      this.socket.send(JSON.stringify({ t: "req", id, method, params }));
    });
  }

  thread(threadId: string): Thread | null {
    return this.state?.threads.find((thread) => thread.id === threadId) ?? null;
  }

  projectIds(): string[] {
    return this.state?.projects.map((project) => project.id) ?? [];
  }

  waitFor<T>(
    check: () => T | null | Promise<T | null>,
    describe: string,
    timeoutMs = TIMEOUT_MS,
  ): Promise<T> {
    return poll(check, describe, timeoutMs);
  }

  close(): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.close();
  }

  private handle(raw: string): void {
    const frame = JSON.parse(raw) as ServerFrame;
    switch (frame.t) {
      case "res":
        this.pending.get(frame.id)?.resolve(frame.result);
        this.pending.delete(frame.id);
        return;
      case "err":
        this.pending
          .get(frame.id)
          ?.reject(new Error(`${frame.error.code}: ${frame.error.message}`));
        this.pending.delete(frame.id);
        return;
      case "snap": {
        const parsed = ShellSnapshotSchema.safeParse(frame.data);
        if (parsed.success) this.state = parsed.data;
        return;
      }
      case "ev": {
        if (this.state === null) return;
        const parsed = ShellEventSchema.safeParse(frame.event);
        if (!parsed.success) return;
        this.state = applyShellEvent(this.state, parsed.data);
        return;
      }
      default:
        return;
    }
  }
}

async function poll<T>(
  check: () => T | null | Promise<T | null>,
  describe: string,
  timeoutMs: number,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== null) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${describe}`);
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

interface LifecycleHarness {
  client: LifecycleClient;
  dataDir: string;
  repoA: TempRepo;
  repoB: TempRepo;
  projectA: string;
  projectB: string;
  close(): Promise<void>;
}

describe("workspace lifecycle (integration)", () => {
  const apps: ChorusApp[] = [];
  const clients: LifecycleClient[] = [];
  const roots: string[] = [];

  afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    for (const app of apps.splice(0)) await app.close();
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
    removeTempDirs();
  }, 30_000);

  async function startHarness(options: ReplayAdapterOptions = {}): Promise<LifecycleHarness> {
    const root = mkdtempSync(join(tmpdir(), "chorus-lifecycle-it-"));
    roots.push(root);
    const dataDir = join(root, "data");
    const repoA = createRepo();
    const repoB = createRepo();
    const sessionToken = randomBytes(24).toString("base64url");

    const adapterFactory: AdapterFactory = (profile) =>
      createReplayAdapter(
        { ...profile, kind: "replay" },
        depsStub({ clock: () => new Date().toISOString() }),
        { stepDelayMs: 0, ...options },
      );

    const app = createChorusApp({
      config: {
        port: 0,
        host: "127.0.0.1",
        dataDir,
        logLevel: "error",
        sessionToken,
        webDir: null,
        publicUrl: "http://127.0.0.1",
        env: hermeticEnv(),
      },
      adapterFactory,
      homeDir: join(root, "home"),
      lifecycleSweepMs: 25,
    });
    apps.push(app);
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    const { port } = app.server.address() as AddressInfo;

    const client = new LifecycleClient(
      `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(sessionToken)}`,
    );
    clients.push(client);
    await client.ready();

    const projectA = await client.call("projects.add", { path: repoA.dir, name: "Project A" });
    const projectB = await client.call("projects.add", { path: repoB.dir, name: "Project B" });

    return {
      client,
      dataDir,
      repoA,
      repoB,
      projectA: projectA.id,
      projectB: projectB.id,
      async close() {
        client.close();
        await app.close();
      },
    };
  }

  it("runs a scratch thread in its own directory and promotes it to a project in place", async () => {
    const harness = await startHarness();
    const { client, dataDir } = harness;

    const scratch = await client.call("threads.create", {
      projectId: null,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Scratch notes",
      worktree: null,
    });
    expect(scratch.scratch).toBe(true);
    expect(scratch.projectId).toBeNull();
    const scratchDir = join(dataDir, "scratch", scratch.id);
    expect(scratch.scratchDir).toBe(scratchDir);
    expect(existsSync(scratchDir)).toBe(true);

    writeFileSync(join(scratchDir, "notes.md"), "# notes\n", "utf8");
    const read = await client.call("files.read", {
      projectId: null,
      threadId: scratch.id,
      path: "notes.md",
    });
    expect(read.text).toBe("# notes\n");
    const found = await client.call("files.search", {
      projectId: null,
      threadId: scratch.id,
      query: "notes",
      limit: 10,
    });
    expect(found).toContainEqual({ path: "notes.md", kind: "file" });

    const sent = await client.call("threads.send", {
      threadId: scratch.id,
      text: "keep the notes",
      attachments: [],
      delivery: "queue",
    });
    await client.waitFor(
      () => (client.thread(scratch.id)?.status === "idle" ? true : null),
      "the scratch turn to finish",
    );

    const promoted = await client.call("threads.promoteScratch", {
      threadId: scratch.id,
      name: "Promoted scratch",
      initGit: true,
    });
    expect(promoted.thread.id).toBe(scratch.id);
    expect(promoted.thread.createdAt).toBe(scratch.createdAt);
    expect(promoted.thread.scratch).toBe(false);
    expect(promoted.thread.scratchDir).toBeNull();
    expect(promoted.thread.projectId).toBe(promoted.project.id);
    expect(promoted.project.path).toBe(scratchDir);
    expect(client.projectIds()).toContain(promoted.project.id);

    const history = await client.call("threads.history", {
      threadId: scratch.id,
      beforeOrdinal: 1000,
      maxRuns: 10,
    });
    expect(history.runs.map((run) => run.id)).toContain(sent.runId);
    expect(
      history.items.some(
        (entry) =>
          entry.item.type === "assistant_message" && entry.item.text.includes("keep the notes"),
      ),
    ).toBe(true);

    const git = createWorkspaceForTests();
    expect(await git.isRepository(scratchDir)).toBe(true);
    expect(existsSync(join(scratchDir, "notes.md"))).toBe(true);
    await harness.close();
  }, 30_000);

  it("wakes a snoozed thread when a question opens and when its snooze time has passed", async () => {
    const harness = await startHarness({
      stepDelayMs: 5,
      scenarios: [
        {
          id: "wake-on-question",
          title: "Wake on question",
          match: "wake on question",
          steps: [
            { type: "delay", ms: 300 },
            {
              type: "question",
              title: "Where should it go?",
              questions: [
                {
                  id: "where",
                  prompt: "Pick a target",
                  choices: ["docs", "src"],
                  multiSelect: false,
                  allowFreeText: false,
                },
              ],
            },
            { type: "text", text: "Answered and finished." },
          ],
        },
      ],
    });
    const { client, projectA } = harness;

    const thread = await client.call("threads.create", {
      projectId: projectA,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "ask",
      title: "Snoozed until asked",
      worktree: null,
    });

    await client.call("threads.send", {
      threadId: thread.id,
      text: "wake on question",
      attachments: [],
      delivery: "queue",
    });
    await client.waitFor(
      () => (client.thread(thread.id)?.status === "running" ? true : null),
      "the turn to start",
    );

    const snoozed = await client.call("threads.update", {
      threadId: thread.id,
      patch: { lifecycle: "snoozed", snoozedUntil: null },
    });
    expect(snoozed.lifecycle).toBe("snoozed");
    expect(snoozed.snoozedUntil).toBeNull();

    const question = await client.waitFor(async () => {
      const history = await client.call("threads.history", {
        threadId: thread.id,
        beforeOrdinal: 1000,
        maxRuns: 10,
      });
      return (
        history.requests.find(
          (entry) => entry.status === "open" && entry.request.kind === "question",
        ) ?? null
      );
    }, "the question request to open");

    const woken = await client.waitFor(() => {
      const current = client.thread(thread.id);
      return current?.lifecycle === "active" ? current : null;
    }, "the thread to wake when the question opens");
    expect(woken.snoozedUntil).toBeNull();

    await client.call("threads.respond", {
      threadId: thread.id,
      requestId: question.request.id,
      decision: { type: "answers", answers: { where: "docs" } },
    });
    await client.waitFor(
      () => (client.thread(thread.id)?.status === "idle" ? true : null),
      "the answered turn to finish",
    );

    // A snooze whose wake time is already in the past is woken by the periodic sweep.
    const timerThread = await client.call("threads.create", {
      projectId: projectA,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "ask",
      title: "Timer wake",
      worktree: null,
    });
    const pastSnooze = new Date(Date.now() - 60_000).toISOString();
    await client.call("threads.update", {
      threadId: timerThread.id,
      patch: { lifecycle: "snoozed", snoozedUntil: pastSnooze },
    });
    const timerWoken = await client.waitFor(() => {
      const current = client.thread(timerThread.id);
      return current?.lifecycle === "active" ? current : null;
    }, "the periodic sweep to wake the thread");
    expect(timerWoken.snoozedUntil).toBeNull();
    await harness.close();
  }, 30_000);

  it("closes a thread's terminal when it settles and reopens it on the next message", async () => {
    const harness = await startHarness();
    const { client, projectA } = harness;

    const thread = await client.call("threads.create", {
      projectId: projectA,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Terminal cleanup",
      worktree: null,
    });

    const { terminalId } = await client.call("terminals.open", {
      projectId: projectA,
      threadId: thread.id,
      cols: 80,
      rows: 24,
    });
    await client.call("terminals.input", { terminalId, data: "echo hi\r" });

    await client.call("threads.update", {
      threadId: thread.id,
      patch: { lifecycle: "settled" },
    });
    const settled = await client.waitFor(() => {
      const current = client.thread(thread.id);
      return current?.lifecycle === "settled" ? current : null;
    }, "the thread to settle");
    expect(settled.snoozedUntil).toBeNull();
    await expect(
      client.call("terminals.input", { terminalId, data: "echo after settle\r" }),
    ).rejects.toThrow(/not_found/);

    await client.call("threads.send", {
      threadId: thread.id,
      text: "reopen the thread",
      attachments: [],
      delivery: "queue",
    });
    const reopened = await client.waitFor(() => {
      const current = client.thread(thread.id);
      return current?.lifecycle === "active" ? current : null;
    }, "the message to reopen the thread");
    expect(reopened.lifecycle).toBe("active");
    await client.waitFor(
      () => (client.thread(thread.id)?.status === "idle" ? true : null),
      "the reopening turn to finish",
    );
    await harness.close();
  }, 30_000);

  it("moves an idle worktree thread to another project and recreates its missing worktree", async () => {
    const harness = await startHarness();
    const { client, projectA, projectB } = harness;

    const thread = await client.call("threads.create", {
      projectId: projectA,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Move me",
      worktree: {},
    });
    const worktree = thread.worktree;
    expect(worktree).not.toBeNull();
    const worktreePath = worktree?.path ?? "";
    const branch = worktree?.branch ?? "";
    expect(existsSync(worktreePath)).toBe(true);

    const run = await client.call("threads.send", {
      threadId: thread.id,
      text: "first turn",
      attachments: [],
      delivery: "queue",
    });
    await client.waitFor(
      () => (client.thread(thread.id)?.status === "idle" ? true : null),
      "the first turn to finish",
    );

    const health = await client.call("threads.worktreeHealth", { threadId: thread.id });
    expect(health).toEqual({ status: "ok", path: worktreePath, branch });

    const moved = await client.call("threads.move", {
      threadId: thread.id,
      targetProjectId: projectB,
      keepWorktreeBranch: true,
    });
    expect(moved.id).toBe(thread.id);
    expect(moved.projectId).toBe(projectB);
    expect(moved.worktree?.branch).toBe(branch);
    expect(moved.nativeSessionId).toBeNull();
    const movedPath = moved.worktree?.path ?? "";
    expect(movedPath).not.toBe("");
    expect(existsSync(movedPath)).toBe(true);
    expect(existsSync(worktreePath)).toBe(false);

    const history = await client.call("threads.history", {
      threadId: thread.id,
      beforeOrdinal: 1000,
      maxRuns: 10,
    });
    expect(history.runs.map((entry) => entry.id)).toContain(run.runId);

    rmSync(movedPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    const missing = await client.waitFor(async () => {
      const healthAfterDelete = await client.call("threads.worktreeHealth", {
        threadId: thread.id,
      });
      return healthAfterDelete.status === "missing_dir" ? healthAfterDelete : null;
    }, "the missing worktree directory");
    expect(missing.path).toBe(movedPath);

    const recovered = await client.call("threads.recoverWorktree", {
      threadId: thread.id,
      strategy: "recreate",
    });
    expect(recovered.worktree?.path).toBe(movedPath);
    expect(recovered.worktree?.branch).toBe(branch);
    expect(existsSync(movedPath)).toBe(true);

    const git = createWorkspaceForTests();
    expect(await git.isRepository(movedPath)).toBe(true);
    expect((await git.branches(movedPath)).current).toBe(branch);
    const restored = await client.call("threads.worktreeHealth", { threadId: thread.id });
    expect(restored.status).toBe("ok");
    await harness.close();
  }, 30_000);

  it("preserves a shared source worktree when moving one sibling thread to another project", async () => {
    const harness = await startHarness();
    const { client, projectA, projectB } = harness;

    const first = await client.call("threads.create", {
      projectId: projectA,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Shared owner",
      worktree: {},
    });
    const sharedPath = first.worktree?.path ?? "";
    expect(existsSync(sharedPath)).toBe(true);

    const sibling = await client.call("threads.create", {
      projectId: projectA,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Shared sibling",
      worktree: { reuseFromThreadId: first.id },
    });
    expect(sibling.worktree?.path).toBe(sharedPath);

    const moved = await client.call("threads.move", {
      threadId: sibling.id,
      targetProjectId: projectB,
      keepWorktreeBranch: true,
    });
    expect(moved.projectId).toBe(projectB);
    expect(moved.worktree?.path).not.toBe(sharedPath);
    expect(existsSync(sharedPath)).toBe(true);
    expect(existsSync(moved.worktree?.path ?? "")).toBe(true);

    const ownerHealth = await client.call("threads.worktreeHealth", { threadId: first.id });
    expect(ownerHealth.status).toBe("ok");

    const detached = await client.call("threads.recoverWorktree", {
      threadId: moved.id,
      strategy: "detach_to_project",
    });
    expect(detached.worktree).toBeNull();
    expect(detached.nativeSessionId).toBeNull();
    await harness.close();
  }, 30_000);
});
