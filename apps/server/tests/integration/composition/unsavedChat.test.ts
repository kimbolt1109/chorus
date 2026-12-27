import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import type { ThreadSnapshot } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";
import { createChorusApp } from "@/index.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { createTempDir, hermeticEnv, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";
import { SCRIPTED_CLI_CAPABILITIES, ScriptedCli } from "@tests/support/scriptedCli.js";
import { onSmallDisk } from "@tests/support/smallDisk.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT = { timeout: 30_000, interval: 20 };
const LONG = "all work and no play. ".repeat(500);

describe("a chat that the server cannot save", () => {
  afterEach(() => {
    vi.useRealTimers();
    removeTempDirs();
  });

  it("says so after a minute to a client that has it open", async () => {
    const dataDir = createTempDir("uriel full disk ");
    const cli = new ScriptedCli();
    const sessionToken = randomBytes(24).toString("base64url");
    const { opened: app, ...disk } = onSmallDisk(() =>
      createChorusApp({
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
        homeDir: join(dataDir, "home"),
        startBackgroundWork: false,
        adapterFactory: (profile) => ({
          ...createReplayAdapter({ ...profile, kind: "replay" }, depsStub({}), {}),
          profile,
          capabilities: () => SCRIPTED_CLI_CAPABILITIES,
          open: async () => cli.session(),
        }),
      }),
    );
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const { port } = app.server.address() as AddressInfo;
    const client = new RpcSocket(
      `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(sessionToken)}`,
    );
    const snapshots = () =>
      client.streamed.flatMap((frame) =>
        frame.t === "snap" ? [frame.data as ThreadSnapshot] : [],
      );
    try {
      await client.ready();
      const project = await client.call("projects.add", { path: createTempDir("uriel project ") });
      const thread = await client.call("threads.create", {
        projectId: project.id,
        profileId: "replay",
        model: { model: "replay-fast" },
        mode: "full",
        worktree: null,
        message: { text: "go", attachments: [] },
      });
      await expect.poll(() => cli.sent.length, WAIT).toBe(1);
      client.subscribe({ kind: "thread", threadId: thread.id });
      await expect.poll(() => snapshots().length, WAIT).toBe(1);

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      disk.fill();
      cli.emit({
        type: "item.updated",
        item: {
          id: "reply",
          type: "assistant_message",
          status: "completed",
          text: LONG,
          streaming: false,
        },
      });
      await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(65_000);
      vi.useRealTimers();
      await expect.poll(() => snapshots().length, WAIT).toBe(2);

      expect(snapshots()[1]?.items.at(-1)?.item).toMatchObject({
        type: "notice",
        level: "warning",
        text: expect.stringContaining("Uriel cannot save this chat, because the disk is full."),
      });
    } finally {
      vi.useRealTimers();
      disk.makeRoom();
      client.close();
      await app.close();
    }
  });
});
