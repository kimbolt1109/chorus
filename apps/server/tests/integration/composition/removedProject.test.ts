import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";
import { createChorusApp } from "@/index.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { createTempDir, hermeticEnv, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";
import { SCRIPTED_CLI_CAPABILITIES, ScriptedCli } from "@tests/support/scriptedCli.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT = { timeout: 30_000, interval: 20 };

describe("removing a project", () => {
  afterEach(() => removeTempDirs());

  it("ends the sessions of its chats and no others, also one whose agents go on", async () => {
    const dataDir = createTempDir("uriel removed ");
    const sessionToken = randomBytes(24).toString("base64url");
    const clis: ScriptedCli[] = [];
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
      homeDir: join(dataDir, "home"),
      startBackgroundWork: false,
      adapterFactory: (profile) => ({
        ...createReplayAdapter({ ...profile, kind: "replay" }, depsStub(), {}),
        profile,
        capabilities: () => SCRIPTED_CLI_CAPABILITIES,
        open: async () => {
          const cli = new ScriptedCli();
          clis.push(cli);
          return cli.session();
        },
      }),
    });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const { port } = app.server.address() as AddressInfo;
    const client = new RpcSocket(
      `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(sessionToken)}`,
    );
    const openSessions = async () =>
      (await client.call("maintenance.diagnostics", {})).activeChildren.map(({ id }) => id).sort();
    /** A chat whose turn has ended, with `agents` of it still at work. */
    const chat = async (projectId: string, agents: number) => {
      const index = clis.length;
      const { id } = await client.call("threads.create", {
        projectId,
        profileId: "replay",
        model: { model: "replay-fast" },
        mode: "ask",
        worktree: null,
        message: { text: "go", attachments: [] },
      });
      const cli = await vi.waitUntil(() => clis[index]?.sent.length === 1 && clis[index], WAIT);
      cli.emit(
        { type: "background.updated", pendingCount: agents },
        { type: "turn.terminal", status: "completed", sessionReusable: true },
      );
      const status = async () =>
        (await client.call("threads.history", { threadId: id, beforeOrdinal: 9, maxRuns: 1 }))
          .runs[0]?.status;
      await expect.poll(status, WAIT).toBe("completed");
      return { id, cli };
    };
    try {
      await client.ready();
      const add = () => client.call("projects.add", { path: createTempDir("uriel project ") });
      const removed = await add();
      const kept = await add();
      const quiet = await chat(removed.id, 0);
      const busy = await chat(removed.id, 1);
      const other = await chat(kept.id, 1);
      expect(await openSessions()).toEqual([quiet.id, busy.id, other.id].sort());

      await client.call("projects.remove", { projectId: removed.id });

      await expect.poll(openSessions, WAIT).toEqual([other.id]);
      expect([quiet, busy, other].map(({ cli }) => cli.closes)).toEqual([1, 1, 0]);
    } finally {
      client.close();
      await app.close();
    }
  });
});
