import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readdirSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import type { Attachment } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";
import { createChorusApp, type ChorusApp } from "@/index.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { createRepo, createTempDir, hermeticEnv, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";

vi.setConfig({ testTimeout: 60_000 });

const TOKEN = "attachments-session-token-0123456789";
const DAY_MS = 24 * 60 * 60 * 1000;

describe("the files of deleted chats, against the real app", () => {
  let app: ChorusApp;
  let baseUrl: string;
  let host: RpcSocket;
  let folder: string;
  let projectId: string;

  beforeEach(async () => {
    const dataDir = createTempDir("chorus attachments ");
    folder = join(dataDir, "attachments");
    app = createChorusApp({
      config: {
        port: 0,
        host: "127.0.0.1",
        dataDir,
        logLevel: "error",
        sessionToken: TOKEN,
        webDir: null,
        publicUrl: "http://127.0.0.1",
        env: hermeticEnv(),
      },
      adapterFactory: (profile) =>
        createReplayAdapter({ ...profile, kind: "replay" }, depsStub(), { stepDelayMs: 0 }),
      startBackgroundWork: false,
    });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const { port } = app.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
    host = new RpcSocket(`ws://127.0.0.1:${port}/ws?token=${TOKEN}`);
    await host.ready();
    projectId = (await host.call("projects.add", { path: createRepo().dir })).id;
  });

  afterEach(async () => {
    host.close();
    await app.close();
    removeTempDirs();
  });

  function post(body: string, token = TOKEN): Promise<Response> {
    return fetch(`${baseUrl}/api/attachments`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "text/plain" },
      body,
    });
  }

  async function upload(body: string): Promise<Attachment> {
    return (await (await post(body)).json()) as Attachment;
  }

  async function served(file: Attachment): Promise<number> {
    const response = await fetch(`${baseUrl}/api/attachments/${file.id}?token=${TOKEN}`);
    await response.arrayBuffer();
    return response.status;
  }

  async function chatWith(attachments: Attachment[]): Promise<string> {
    const thread = await host.call("threads.create", {
      projectId,
      profileId: "claude",
      model: { model: "replay-fast" },
      mode: "ask",
      worktree: null,
      message: { text: "read the file", attachments },
    });
    return thread.id;
  }

  it("deletes a chat's file with the last chat that uses it", async () => {
    const [own, shared] = [await upload("own"), await upload("shared")];
    const first = await chatWith([own, shared]);
    const second = await chatWith([shared]);
    const fork = await host.call("threads.fork", { threadId: first });

    await host.call("threads.delete", { threadId: first });
    expect([await served(own), await served(shared)]).toEqual([200, 200]);
    await host.call("threads.delete", { threadId: fork.id });
    expect([await served(own), await served(shared)]).toEqual([404, 200]);
    await host.call("threads.delete", { threadId: second });
    expect(readdirSync(folder)).toEqual([]);
  });

  it("deletes the files of a removed project's chats", async () => {
    const file = await upload("notes");
    const threadId = await chatWith([file]);
    await vi.waitFor(async () => {
      const { runs } = await host.call("threads.history", {
        threadId,
        beforeOrdinal: 10,
        maxRuns: 5,
      });
      expect(runs[0]?.endedAt ?? null).not.toBeNull();
    }, 20_000);

    await host.call("projects.remove", { projectId });
    expect(existsSync(file.path)).toBe(false);
  });

  it("reclaims an upload that was never sent, after a day, and says what it took", async () => {
    const [old, young] = [await upload("never sent"), await upload("being written")];
    const dayAgo = new Date(Date.now() - DAY_MS - 60_000);
    for (const path of [old.path, `${old.path}.meta.json`]) utimesSync(path, dayAgo, dayAgo);

    const counted = await host.call("maintenance.reclaim", {
      dryRun: true,
      pruneEventsOlderThanDays: 30,
    });
    expect(counted.unusedAttachments).toBe(1);
    expect(counted.unusedAttachmentBytes).toBeGreaterThanOrEqual(old.bytes);
    expect(await served(old)).toBe(200);

    const reclaimed = await host.call("maintenance.reclaim", {
      dryRun: false,
      pruneEventsOlderThanDays: 30,
    });
    expect(reclaimed.unusedAttachmentBytes).toBe(counted.unusedAttachmentBytes);
    expect([await served(old), await served(young)]).toEqual([404, 200]);
  });

  it("lets a device without write access store 200 MB in all", async () => {
    const { code } = await host.call("devices.createPairingCode", {});
    const response = await fetch(`${baseUrl}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, deviceName: "Phone" }),
    });
    const paired = (await response.json()) as { device: { id: string }; token: string };
    const deviceId = paired.device.id;
    const setWrite = (filesystemWrite: boolean) =>
      host.call("devices.updatePermissions", { deviceId, permissions: { filesystemWrite } });
    await setWrite(false);

    expect((await post("small", paired.token)).status).toBe(201);
    const id = randomUUID();
    writeFileSync(join(folder, id), "");
    truncateSync(join(folder, id), 200 * 1024 * 1024 - 1_000);
    const meta = { name: "video.mp4", mimeType: "video/mp4", deviceId };
    writeFileSync(join(folder, `${id}.meta.json`), JSON.stringify(meta));

    const refused = await post("x".repeat(2_000), paired.token);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("up to 200 MB");
    expect((await post("x".repeat(2_000))).status).toBe(201);
    await setWrite(true);
    expect((await post("x".repeat(2_000), paired.token)).status).toBe(201);
  });
});
