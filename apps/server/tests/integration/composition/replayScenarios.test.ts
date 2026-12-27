import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createChorusApp, type ChorusApp } from "@/index.js";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";

const SESSION_TOKEN = "replay-scenarios-session-token-0000";

let project: string;
let app: ChorusApp;
let rpc: RpcSocket;

beforeEach(async () => {
  const dir = createTempDir("uriel replay scenarios ");
  project = join(dir, "project");
  const homeDir = join(dir, "home");
  mkdirSync(project);
  mkdirSync(homeDir);
  app = createChorusApp({
    config: {
      port: 0,
      host: "127.0.0.1",
      dataDir: join(dir, "data"),
      logLevel: "error",
      sessionToken: SESSION_TOKEN,
      webDir: null,
      publicUrl: "http://127.0.0.1",
      env: {},
    },
    homeDir,
    startBackgroundWork: false,
    replayScenarios: [
      {
        id: "write",
        title: "Write a file",
        match: "write it",
        steps: [{ type: "file_change", path: "answer.txt", content: "42\n" }],
      },
    ],
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const { port } = app.server.address() as AddressInfo;
  rpc = new RpcSocket(`ws://127.0.0.1:${port}/ws?token=${SESSION_TOKEN}`);
  await rpc.ready();
});

afterEach(async () => {
  rpc.close();
  await app.close();
  removeTempDirs();
});

describe("createChorusApp with replay scenarios", () => {
  it("plays every account with the replay provider, so no agent CLI can start", async () => {
    for (const profileId of ["claude", "codex", "opencode"]) {
      const entry = await rpc.call("providers.probe", { profileId });
      expect(entry.status).toMatchObject({ version: "replay-1", binaryPath: null });
    }
    // The account keeps its own kind: a team takes a reviewer only from another provider.
    const codex = await rpc.call("providers.probe", { profileId: "codex" });
    expect(codex.profile.kind).toBe("codex");
  });

  it("tries the given scenarios before the built-in ones", async () => {
    const { id: projectId } = await rpc.call("projects.add", { path: project });
    await rpc.call("threads.create", {
      projectId,
      profileId: "claude",
      model: { model: "replay-fast" },
      mode: "full",
      worktree: null,
      message: { text: "Please write it", attachments: [] },
    });
    const answer = join(project, "answer.txt");
    await vi.waitFor(() => expect(existsSync(answer)).toBe(true), { timeout: 10_000 });
    await vi.waitFor(() => expect(readFileSync(answer, "utf8")).toBe("42\n"));
  });
});
