import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RpcMethod, RpcParams, RpcResult, ServerFrame, Topic } from "@chorus/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";

import { createChorusApp, type ChorusApp } from "@/index.js";

/** One real client connection speaking the same JSON frames as apps/web. */
class TestClient {
  private readonly socket: WebSocket;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private readonly frames: ServerFrame[] = [];
  private nextId = 0;
  private readonly opened: Promise<void>;

  constructor(url: string, token: string) {
    this.socket = new WebSocket(`${url}?token=${encodeURIComponent(token)}`);
    this.opened = new Promise((resolve, reject) => {
      this.socket.once("open", resolve);
      this.socket.once("error", reject);
    });
    this.socket.on("message", (raw) => {
      const frame = JSON.parse(String(raw)) as ServerFrame;
      this.frames.push(frame);
      if (frame.t === "res") this.pending.get(frame.id)?.resolve(frame.result);
      if (frame.t === "err")
        this.pending
          .get(frame.id)
          ?.reject(new Error(`${frame.error.code}: ${frame.error.message}`));
    });
  }

  async ready(): Promise<void> {
    await this.opened;
  }

  call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: (v) => resolve(v as RpcResult<M>), reject });
      this.socket.send(JSON.stringify({ t: "req", id, method, params }));
    });
  }

  subscribe(topic: Topic, afterSeq: number | null = null): number {
    const id = this.nextId++;
    this.socket.send(JSON.stringify({ t: "sub", id, topic, afterSeq }));
    return id;
  }

  /** Resolves once a frame matching `pick` arrives for `sub`; `null` means "any frame of this sub". */
  waitFor(
    sub: number,
    pick: (frame: ServerFrame) => boolean,
    timeoutMs = 5000,
  ): Promise<ServerFrame> {
    const existing = this.frames.find((f) => frameSub(f) === sub && pick(f));
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for a frame on sub ${sub}`)),
        timeoutMs,
      );
      const listener = (raw: WebSocket.RawData): void => {
        const frame = JSON.parse(String(raw)) as ServerFrame;
        if (frameSub(frame) === sub && pick(frame)) {
          clearTimeout(timer);
          this.socket.off("message", listener);
          resolve(frame);
        }
      };
      this.socket.on("message", listener);
    });
  }

  close(): void {
    this.socket.close();
  }
}

function frameSub(frame: ServerFrame): number | null {
  return "sub" in frame ? frame.sub : null;
}

/** True when `frame` is the stream event that reports run `runId` as completed. */
function isCompletedRun(frame: ServerFrame, runId: string): boolean {
  if (frame.t !== "ev") return false;
  const event = frame.event as { type?: string; run?: { id?: string; status?: string } };
  return (
    event.type === "run.upserted" && event.run?.id === runId && event.run.status === "completed"
  );
}

const TOKEN = "integration-test-session-token-000000";

describe("Chorus app (composition root)", () => {
  let app: ChorusApp;
  let baseUrl: string;
  let wsUrl: string;
  let tempRoot: string;

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), "chorus-app-it-"));
    const webDir = join(tempRoot, "web");
    mkdirSync(webDir, { recursive: true });
    writeFileSync(join(webDir, "index.html"), "<!doctype html><title>Chorus</title>", "utf8");

    app = createChorusApp({
      config: {
        port: 0,
        host: "127.0.0.1",
        dataDir: join(tempRoot, "data"),
        logLevel: "error",
        sessionToken: TOKEN,
        webDir,
        publicUrl: "http://127.0.0.1:4317",
        env: process.env,
      },
      startBackgroundWork: false,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    const address = app.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    wsUrl = `ws://127.0.0.1:${address.port}/ws`;
  });

  afterAll(async () => {
    await app.close();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("rejects a WebSocket client that presents no token", async () => {
    const socket = new WebSocket(wsUrl);
    const closed = new Promise<number>((resolve) => socket.once("close", (code) => resolve(code)));
    await new Promise<void>((resolve) => socket.once("open", resolve));
    expect(await closed).toBe(4401);
  });

  it("serves the web app and reports health", async () => {
    expect(await (await fetch(`${baseUrl}/api/health`)).json()).toEqual({ ok: true, protocol: 1 });
    const page = await fetch(`${baseUrl}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Chorus");
  });

  it("runs a replay turn end to end over the real socket", async () => {
    const client = new TestClient(wsUrl, TOKEN);
    await client.ready();
    try {
      const project = await client.call("projects.add", {
        path: tempRoot,
        name: "Composition root test",
      });
      const thread = await client.call("threads.create", {
        projectId: project.id,
        profileId: "replay",
        model: { model: "replay-fast" },
        mode: "full",
        title: "Hello",
        worktree: null,
      });

      const sub = client.subscribe({ kind: "thread", threadId: thread.id });
      await client.waitFor(sub, (f) => f.t === "snap");

      const run = await client.call("threads.send", {
        threadId: thread.id,
        text: "say hello",
        attachments: [],
        delivery: "queue",
      });
      expect(run.runId).toBeTruthy();

      await client.waitFor(sub, (f) => isCompletedRun(f, run.runId), 15_000);

      // The finished turn is readable back through the history RPC with real items.
      // `beforeOrdinal` is an exclusive upper bound, so the first page uses a large one.
      const history = await client.call("threads.history", {
        threadId: thread.id,
        beforeOrdinal: 1000,
        maxRuns: 10,
      });
      expect(history.runs.map((r) => r.id)).toContain(run.runId);
      expect(history.items.length).toBeGreaterThan(0);
    } finally {
      client.close();
    }
  });
});
