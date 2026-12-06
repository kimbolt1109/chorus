import { PROTOCOL_VERSION, type ThreadEvent } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { outputKey, terminalKey } from "@/domain/streams/liveOutput.js";

import { aThread } from "@tests/support/entities.js";

import {
  expectUpgradeRejected,
  openWsClient,
  startApiTestHarness,
  type ApiTestHarness,
} from "./testHarness.js";

describe("WebSocket RPC, auth handshake, Origin/protocol checks, and live streams", () => {
  let harness: ApiTestHarness | null = null;

  afterEach(async () => {
    if (harness !== null) {
      await harness.close();
      harness = null;
    }
  });

  it("closes with 4401 on missing or bad token, rejects protocol mismatch with 426, and rejects foreign Origin with 403", async () => {
    harness = await startApiTestHarness();

    // Missing token -> 4401.
    const noToken = await openWsClient(`${harness.wsBaseUrl}/ws`);
    expect((await noToken.waitForClose()).code).toBe(4401);

    // Bad token -> 4401.
    const badToken = await openWsClient(`${harness.wsBaseUrl}/ws?token=wrong`);
    expect((await badToken.waitForClose()).code).toBe(4401);

    // Protocol version mismatch -> HTTP 426.
    const status426 = await expectUpgradeRejected(
      `${harness.wsBaseUrl}/ws?v=${PROTOCOL_VERSION + 1}&token=${harness.sessionToken}`,
    );
    expect(status426).toBe(426);

    // Foreign Origin -> HTTP 403.
    const status403 = await expectUpgradeRejected(
      `${harness.wsBaseUrl}/ws?token=${harness.sessionToken}`,
      { headers: { origin: "https://attacker.example" } },
    );
    expect(status403).toBe(403);

    // Loopback Origin + Authorization Bearer header -> allowed!
    const okClient = await openWsClient(`${harness.wsBaseUrl}/ws?v=${PROTOCOL_VERSION}`, {
      headers: {
        origin: "http://localhost:5173",
        authorization: `Bearer ${harness.sessionToken}`,
      },
    });
    okClient.send({ t: "ping" });
    expect(await okClient.nextFrame()).toEqual({ t: "pong" });
    await okClient.close();
  });

  it("dispatches valid RPC calls and formats Zod validation errors", async () => {
    harness = await startApiTestHarness();
    const client = await openWsClient(`${harness.wsBaseUrl}/ws?token=${harness.sessionToken}`);

    client.send({ t: "req", id: 1, method: "projects.add", params: { path: "C:/work/app" } });
    expect(await client.nextFrame()).toMatchObject({
      t: "res",
      id: 1,
      ok: true,
      result: { path: "C:/work/app" },
    });

    client.send({ t: "req", id: 2, method: "projects.add", params: { path: "" } });
    const validationErr = await client.nextFrame();
    expect(validationErr).toMatchObject({
      t: "err",
      id: 2,
      error: { code: "validation" },
    });

    client.send({ t: "req", id: 3, method: "unknown.method", params: {} });
    expect(await client.nextFrame()).toMatchObject({
      t: "err",
      id: 3,
      error: { code: "not_found" },
    });

    await client.close();
  });

  it("streams StreamHub snapshots and live events, and resumes cleanly from afterSeq on reconnect", async () => {
    harness = await startApiTestHarness();
    const thread = aThread({ id: "t-resume" });
    const initialEvent: ThreadEvent = { type: "thread.upserted", thread };
    harness.rig.unitOfWork.run((tx) => {
      tx.putThread(thread);
      tx.appendEvent("thread:t-resume", initialEvent);
    });

    const first = await openWsClient(`${harness.wsBaseUrl}/ws?token=${harness.sessionToken}`);
    first.send({
      t: "sub",
      id: 1,
      topic: { kind: "thread", threadId: "t-resume" },
      afterSeq: null,
    });

    const snap = await first.nextFrame();
    expect(snap).toMatchObject({ t: "snap", sub: 1, seq: 1 });
    expect(await first.nextFrame()).toEqual({ t: "sync", sub: 1, seq: 1 });

    // Live event while connected.
    const update1: ThreadEvent = {
      type: "thread.upserted",
      thread: { ...thread, title: "Updated 1" },
    };
    harness.rig.unitOfWork.run((tx) => {
      tx.appendEvent("thread:t-resume", update1);
    });
    const ev2 = await first.nextFrame();
    expect(ev2).toMatchObject({ t: "ev", sub: 1, seq: 2 });
    await first.close();

    // Commit another event while disconnected.
    const update2: ThreadEvent = {
      type: "thread.upserted",
      thread: { ...thread, title: "Updated 2" },
    };
    harness.rig.unitOfWork.run((tx) => {
      tx.appendEvent("thread:t-resume", update2);
    });

    // Reconnect and resume from afterSeq: 2.
    const second = await openWsClient(`${harness.wsBaseUrl}/ws?token=${harness.sessionToken}`);
    second.send({ t: "sub", id: 2, topic: { kind: "thread", threadId: "t-resume" }, afterSeq: 2 });

    expect(await second.nextFrame()).toMatchObject({
      t: "ev",
      sub: 2,
      seq: 3,
      event: { type: "thread.upserted", thread: { title: "Updated 2" } },
    });
    expect(await second.nextFrame()).toEqual({ t: "sync", sub: 2, seq: 3 });

    await second.close();
  });

  it("streams LiveOutputHub output and terminal topics (replace, append, removed)", async () => {
    harness = await startApiTestHarness();
    const client = await openWsClient(`${harness.wsBaseUrl}/ws?token=${harness.sessionToken}`);

    const cmdKey = outputKey("t1", "cmd-7");
    harness.liveOutput.append(cmdKey, "line 1\n");
    client.send({
      t: "sub",
      id: 1,
      topic: { kind: "output", threadId: "t1", itemId: "cmd-7" },
      afterSeq: null,
    });
    expect(await client.nextFrame()).toEqual({
      t: "out",
      sub: 1,
      mode: "replace",
      text: "line 1\n",
    });

    harness.liveOutput.append(cmdKey, "line 2\n");
    expect(await client.nextFrame()).toEqual({
      t: "out",
      sub: 1,
      mode: "append",
      text: "line 2\n",
    });

    harness.liveOutput.close(cmdKey);
    expect(await client.nextFrame()).toEqual({ t: "subend", sub: 1, reason: "removed" });

    const termKey = terminalKey("term-1");
    harness.liveOutput.replace(termKey, "$ ");
    client.send({
      t: "sub",
      id: 2,
      topic: { kind: "terminal", terminalId: "term-1" },
      afterSeq: null,
    });
    expect(await client.nextFrame()).toEqual({ t: "out", sub: 2, mode: "replace", text: "$ " });

    harness.liveOutput.append(termKey, "ls\n");
    expect(await client.nextFrame()).toEqual({ t: "out", sub: 2, mode: "append", text: "ls\n" });

    await client.close();
  });

  it("sends periodic heartbeat pong frames and closes cleanly on server shutdown", async () => {
    harness = await startApiTestHarness({ heartbeatIntervalMs: 40 });
    const client = await openWsClient(`${harness.wsBaseUrl}/ws?token=${harness.sessionToken}`);

    expect(await client.nextFrame()).toEqual({ t: "pong" });

    const closing = client.waitForClose();
    await harness.close();
    harness = null;

    expect((await closing).code).toBe(1001);
  });
});
