import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { connect, createServer, type AddressInfo } from "node:net";
import { join } from "node:path";

import { parseTerminalInvitation, TERMINAL_INVITATION_FILE } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import { CLOSE_GRACE_MS } from "@/api/openConnections.js";
import { createChorusApp, type ChorusApp } from "@/index.js";
import { createTempDir, hermeticEnv, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";

vi.setConfig({ testTimeout: 60_000 });

describe("letting a terminal on this computer join", () => {
  let dataDir = "";
  let sessionToken = "";
  let app: ChorusApp;
  let owner: RpcSocket;
  let address = "";

  const invitationPath = (): string => join(dataDir, TERMINAL_INVITATION_FILE);
  const invitation = () =>
    existsSync(invitationPath())
      ? parseTerminalInvitation(readFileSync(invitationPath(), "utf8"))
      : null;
  const setJoin = (terminalJoin: boolean) =>
    owner.call("preferences.update", { patch: { terminalJoin } });
  const models = async (token: string, headers: Record<string, string> = {}): Promise<number> => {
    const response = await fetch(`http://${address}/v1/models`, {
      headers: { authorization: `Bearer ${token}`, ...headers },
    });
    return response.status;
  };

  async function start(): Promise<void> {
    sessionToken = randomBytes(24).toString("base64url");
    app = createChorusApp({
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
    });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    address = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    owner = new RpcSocket(`ws://${address}/ws?token=${sessionToken}`);
    await owner.ready();
  }

  beforeEach(async () => {
    dataDir = join(createTempDir("uriel join "), "data");
    mkdirSync(dataDir);
    writeFileSync(
      invitationPath(),
      '{"port":1,"pid":1,"key":"left by a server that crashed....."}',
    );
    await start();
  });

  afterEach(async () => {
    owner.close();
    await app.close();
    removeTempDirs();
  });

  it("keeps no key on the disk until the owner asks for it", async () => {
    expect(existsSync(invitationPath())).toBe(false);
    await expect(owner.call("preferences.get", {})).resolves.toMatchObject({ terminalJoin: false });
  });

  it("writes a key of its own that the owner alone can read, and removes it when it stops", async () => {
    await setJoin(true);
    const written = invitation();
    expect(written).toMatchObject({ pid: process.pid, port: Number(address.split(":")[1]) });
    expect(written?.key).not.toBe(sessionToken);
    if (process.platform === "win32") {
      const access = execFileSync("C:\\Windows\\System32\\icacls.exe", [invitationPath()], {
        encoding: "latin1",
      });
      expect(access.match(/\([A-Z,()]+\)/g)).toEqual(["(F)"]);
    } else {
      expect(statSync(invitationPath()).mode & 0o777).toBe(0o600);
    }

    owner.close();
    await app.close();
    expect(existsSync(invitationPath())).toBe(false);
    await start();
    expect(invitation()?.key).toHaveLength(43);
    expect(invitation()?.key).not.toBe(written?.key);
  });

  it("takes the key from this computer only, and not once it is switched off", async () => {
    await setJoin(true);
    const key = invitation()?.key ?? "";
    expect(await models(key)).toBe(200);
    expect(await models(key, { "x-forwarded-for": "203.0.113.9" })).toBe(401);

    const terminal = new WebSocket(`ws://${address}/ws?token=${key}`);
    await once(terminal, "open");
    const closed = once(terminal, "close") as Promise<[number]>;
    await setJoin(false);
    expect((await closed)[0]).toBe(4401);
    expect(existsSync(invitationPath())).toBe(false);
    expect(await models(key)).toBe(401);
    expect(await models(sessionToken)).toBe(200);
  });

  it("takes the key for uploads and previews too, under the same limits", async () => {
    const page = createHttpServer((_request, response) => response.end("my page"));
    page.listen(0, "127.0.0.1");
    await once(page, "listening");
    await setJoin(true);
    const { id } = await owner.call("preview.open", {
      url: `http://127.0.0.1:${(page.address() as AddressInfo).port}/`,
    });
    const authorization = `Bearer ${invitation()?.key ?? ""}`;
    const statuses = async (headers: Record<string, string> = {}): Promise<number[]> => {
      const upload = await fetch(`http://${address}/api/attachments`, {
        method: "POST",
        headers: { authorization, "content-type": "image/png", "x-filename": "a.png", ...headers },
        body: "a picture",
      });
      const preview = await fetch(`http://${address}/api/preview/${id}/`, {
        headers: { authorization, ...headers },
      });
      return [upload.status, preview.status];
    };
    try {
      expect(await statuses()).toEqual([201, 200]);
      expect(await statuses({ "x-forwarded-for": "203.0.113.9" })).toEqual([401, 401]);
      await setJoin(false);
      expect(await statuses()).toEqual([401, 401]);
    } finally {
      page.closeAllConnections();
      page.close();
    }
  });

  it("lets a terminal that joined act as the owner", async () => {
    await setJoin(true);
    const terminal = new RpcSocket(`ws://${address}/ws?token=${invitation()?.key ?? ""}`);
    await terminal.ready();
    const path = createTempDir("uriel project ");
    await expect(terminal.call("projects.add", { path })).resolves.toMatchObject({ path });
    terminal.close();
  });

  it("gives a terminal that joined no access that would outlast the setting", async () => {
    await setJoin(true);
    const { code } = await owner.call("devices.createPairingCode", {
      permissions: { filesystemWrite: false },
    });
    const paired = await fetch(`http://${address}/api/pair`, {
      method: "POST",
      body: JSON.stringify({ code, deviceName: "phone" }),
    });
    const { device } = (await paired.json()) as { device: { id: string } };
    const terminal = new RpcSocket(`ws://${address}/ws?token=${invitation()?.key ?? ""}`);
    await terminal.ready();
    await expect(terminal.call("devices.createPairingCode", {})).rejects.toThrow(
      "A terminal that joined cannot pair a device",
    );
    await expect(
      terminal.call("devices.updatePermissions", {
        deviceId: device.id,
        permissions: { filesystemWrite: true },
      }),
    ).rejects.toThrow("A terminal that joined cannot change what a device may do");
    await expect(owner.call("devices.list", {})).resolves.toMatchObject([
      { id: device.id, permissions: { filesystemWrite: false } },
    ]);
    terminal.close();
  });

  it("ends the key at once, even while another change of the settings has to wait", async () => {
    const free = createServer().listen(0, "127.0.0.1");
    await once(free, "listening");
    const { port } = free.address() as AddressInfo;
    free.close();
    const setRemote = (enabled: boolean) =>
      owner.call("preferences.update", { patch: { remote: { enabled, host: "127.0.0.1", port } } });
    await setRemote(true);
    // The listener for phones gives this request a moment to end, and the change waits for it.
    const unfinished = connect(port, "127.0.0.1");
    await once(unfinished, "connect");
    unfinished.write("POST /api/pair HTTP/1.1\r\nhost: 127.0.0.1\r\ncontent-length: 9\r\n\r\n{");
    await setJoin(true);
    const key = invitation()?.key ?? "";
    await expect.poll(() => models(key)).toBe(200);

    const changes = [setRemote(false), setJoin(false)];
    try {
      await expect.poll(() => models(key), { timeout: CLOSE_GRACE_MS / 2 }).toBe(401);
      expect(existsSync(invitationPath())).toBe(false);
    } finally {
      unfinished.destroy();
      await Promise.all(changes);
    }
    await expect(owner.call("preferences.get", {})).resolves.toMatchObject({ terminalJoin: false });
  });

  it("does not let a paired device switch it on", async () => {
    const { code } = await owner.call("devices.createPairingCode", {});
    const response = await fetch(`http://${address}/api/pair`, {
      method: "POST",
      body: JSON.stringify({ code, deviceName: "phone" }),
    });
    const { token } = (await response.json()) as { token: string };
    const phone = new RpcSocket(`ws://${address}/ws?token=${token}`);
    await phone.ready();
    await expect(
      phone.call("preferences.update", { patch: { terminalJoin: true } }),
    ).rejects.toThrow("Only this computer can choose whether a terminal may join");
    await expect(
      phone.call("preferences.update", { patch: { boringSidebar: true } }),
    ).resolves.toMatchObject({ boringSidebar: true, terminalJoin: false });
    expect(existsSync(invitationPath())).toBe(false);
    phone.close();
  });

  it("says so, and stays off, when the key cannot be written", async () => {
    mkdirSync(invitationPath());
    await expect(setJoin(true)).rejects.toThrow(/a key that only you can read/);
    await expect(owner.call("preferences.get", {})).resolves.toMatchObject({ terminalJoin: false });
  });

  it("shows the setting as off when the key cannot be written at the start", async () => {
    await setJoin(true);
    owner.close();
    await app.close();
    mkdirSync(invitationPath());
    await start();
    await expect(owner.call("preferences.get", {})).resolves.toMatchObject({ terminalJoin: false });
    rmSync(invitationPath(), { recursive: true });
    await setJoin(true);
    expect(await models(invitation()?.key ?? "")).toBe(200);
  });
});
