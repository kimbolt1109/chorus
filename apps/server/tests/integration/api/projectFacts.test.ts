import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import type { ProjectFactChange } from "@chorus/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createChorusApp, type ChorusApp } from "@/index.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";

const TOKEN = "facts-session-token-0123456789abcdef";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe("project facts, against the real app", () => {
  let app: ChorusApp;
  let baseUrl: string;
  let host: RpcSocket;
  const sockets: RpcSocket[] = [];

  async function connect(token: string): Promise<RpcSocket> {
    const socket = new RpcSocket(`${baseUrl.replace("http", "ws")}/ws?token=${token}`);
    sockets.push(socket);
    await socket.ready();
    return socket;
  }

  async function pair(filesystemWrite: boolean): Promise<RpcSocket> {
    const { code } = await host.call("devices.createPairingCode", {
      permissions: { filesystemWrite },
    });
    const response = await fetch(`${baseUrl}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, deviceName: "Phone" }),
    });
    return connect(((await response.json()) as { token: string }).token);
  }

  async function addProject(rules: string): Promise<{ projectId: string; folder: string }> {
    const folder = createTempDir("uriel-facts-project-");
    writeFileSync(join(folder, "CLAUDE.md"), rules);
    return { projectId: (await host.call("projects.add", { path: folder })).id, folder };
  }

  beforeAll(async () => {
    app = createChorusApp({
      config: {
        port: 0,
        host: "127.0.0.1",
        dataDir: createTempDir("uriel-facts-data-"),
        logLevel: "error",
        sessionToken: TOKEN,
        webDir: null,
        publicUrl: "http://127.0.0.1:4317",
        env: process.env,
      },
      startBackgroundWork: false,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    host = await connect(TOKEN);
  });

  afterAll(async () => {
    for (const socket of sockets) socket.close();
    await app.close();
    removeTempDirs();
  });

  it("writes a fact only after the change that was shown is confirmed, and removes it again", async () => {
    const rules = "# Rules\r\n\r\nUse pnpm.\r\n";
    const { projectId, folder } = await addProject(rules);
    const text = (): string => readFileSync(join(folder, "CLAUDE.md"), "utf8");
    const change: ProjectFactChange = { type: "add", text: "The dev port is 4173." };

    const shown = await host.call("projectFacts.propose", { projectId, change });
    expect(text()).toBe(rules);
    writeFileSync(join(folder, "CLAUDE.md"), `${rules}\r\nAnd Node 24.\r\n`);
    const refused = await host.call("projectFacts.apply", {
      projectId,
      change,
      revision: shown.revision,
    });
    if (refused.status !== "changed") throw new Error("an outdated change was written");
    expect(text()).toBe(`${rules}\r\nAnd Node 24.\r\n`);

    const { revision } = refused.proposal;
    await expect(host.call("projectFacts.apply", { projectId, change, revision })).resolves.toEqual(
      { status: "written", file: "CLAUDE.md" },
    );
    const { facts } = await host.call("projectFacts.list", { projectId });
    expect(facts).toMatchObject([
      { file: "CLAUDE.md", text: "The dev port is 4173.", isOld: false },
    ]);
    expect(text()).toBe(
      `${rules}\r\nAnd Node 24.\r\n\r\n## Project facts\r\n\r\n${facts[0]?.source ?? ""}\r\n`,
    );
    expect(readdirSync(folder)).toEqual(["CLAUDE.md"]);

    const removal: ProjectFactChange = {
      type: "remove",
      file: "CLAUDE.md",
      source: facts[0]?.source ?? "",
    };
    const again = await host.call("projectFacts.propose", { projectId, change: removal });
    await host.call("projectFacts.apply", {
      projectId,
      change: removal,
      revision: again.revision,
    });
    await expect(host.call("projectFacts.list", { projectId })).resolves.toEqual({ facts: [] });
  });

  it("tells a device what it may do, and lets a read-only one only read", async () => {
    const rules = "## Project facts\n\n- The dev port is 4173. (2026-01-02)\n";
    const { projectId, folder } = await addProject(rules);
    const [viewer, writer] = [await pair(false), await pair(true)];
    const change: ProjectFactChange = { type: "add", text: "Tests need Node 24 or newer." };

    await expect(host.call("devices.access", {})).resolves.toEqual({ filesystemWrite: true });
    await expect(writer.call("devices.access", {})).resolves.toEqual({ filesystemWrite: true });
    await expect(viewer.call("devices.access", {})).resolves.toEqual({ filesystemWrite: false });

    await expect(viewer.call("projectFacts.list", { projectId })).resolves.toMatchObject({
      facts: [{ text: "The dev port is 4173.", isOld: true }],
    });
    await expect(viewer.call("projectFacts.propose", { projectId, change })).rejects.toThrow(
      /filesystem:write/,
    );
    const { revision } = await writer.call("projectFacts.propose", { projectId, change });
    await expect(
      viewer.call("projectFacts.apply", { projectId, change, revision }),
    ).rejects.toThrow(/filesystem:write/);
    expect(readFileSync(join(folder, "CLAUDE.md"), "utf8")).toBe(rules);
    await expect(
      writer.call("projectFacts.apply", { projectId, change, revision }),
    ).resolves.toMatchObject({ status: "written" });
  });
});
