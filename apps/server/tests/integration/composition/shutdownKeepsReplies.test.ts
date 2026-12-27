import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";
import { createChorusApp } from "@/index.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { createTempDir, hermeticEnv, removeTempDirs } from "@tests/support/gitRepo.js";
import { createOpenReply, OPEN_TURN, REPLY_ID } from "@tests/support/openReply.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT = { timeout: 30_000, interval: 20 };
const FIRST = "The importer reads one file at a time.\n\n";
const BOTH = `${FIRST}It skips blank lines.\n\n`;

describe("stopping the server while a reply is being written", () => {
  afterEach(() => removeTempDirs());

  it("saves the reply before it waits for anything", async () => {
    const dataDir = createTempDir("uriel shutdown ");
    const reply = createOpenReply();
    const sessionToken = randomBytes(24).toString("base64url");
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
      adapterFactory: (profile) =>
        reply.wrap(
          createReplayAdapter(
            { ...profile, kind: "replay" },
            depsStub({ newId: () => randomBytes(8).toString("hex") }),
            { stepDelayMs: 0, scenarios: [OPEN_TURN] },
          ),
        ),
    });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const { port } = app.server.address() as AddressInfo;
    const client = new RpcSocket(
      `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(sessionToken)}`,
    );
    const db = new DatabaseSync(join(dataDir, "chorus.sqlite"), { readOnly: true });
    const stored = (itemId: string): { text: string; status: string } | null => {
      const row = db.prepare("SELECT payload_json FROM items WHERE item_id = ?").get(itemId);
      return row === undefined ? null : JSON.parse(String(row["payload_json"]));
    };
    try {
      await client.ready();
      const project = await client.call("projects.add", { path: createTempDir("uriel project ") });
      await client.call("threads.create", {
        projectId: project.id,
        profileId: "replay",
        model: { model: "replay-fast" },
        mode: "full",
        worktree: null,
        message: { text: "build the importer", attachments: [] },
      });
      reply.write(FIRST);
      reply.write(BOTH);
      reply.mark("written");
      await expect.poll(() => stored("written"), WAIT).not.toBeNull();
      expect(stored(REPLY_ID)?.text).toBe(FIRST);

      const closing = app.close();
      expect(stored(REPLY_ID)?.text).toBe(BOTH);
      await closing;
      expect(stored(REPLY_ID)).toMatchObject({ text: BOTH, status: "interrupted" });
    } finally {
      client.close();
      await app.close();
      db.close();
    }
  });
});
