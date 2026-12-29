import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CLOSE_GRACE_MS } from "@/api/openConnections.js";
import { createChorusApp } from "@/index.js";
import { createTempDir, hermeticEnv, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";

vi.setConfig({ testTimeout: 60_000 });

describe("quitting while requests are open", () => {
  const sockets: Socket[] = [];

  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.destroy();
    removeTempDirs();
  });

  async function openRequest(port: number): Promise<void> {
    const socket = connect(port, "127.0.0.1");
    sockets.push(socket);
    socket.on("error", () => undefined);
    await once(socket, "connect");
    socket.write("POST /api/pair HTTP/1.1\r\nhost: 127.0.0.1\r\ncontent-length: 9\r\n\r\n{");
    await (await fetch(`http://127.0.0.1:${port}/api/health`)).text();
  }

  it("waits for this computer and for the phone together, and only for a moment", async () => {
    const sessionToken = randomBytes(24).toString("base64url");
    const dataDir = join(createTempDir("uriel quit "), "data");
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
    });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const { port } = app.server.address() as AddressInfo;
    const free = createServer().listen(0, "127.0.0.1");
    await once(free, "listening");
    const phonePort = (free.address() as AddressInfo).port;
    free.close();
    const owner = new RpcSocket(`ws://127.0.0.1:${port}/ws?token=${sessionToken}`);
    await owner.ready();
    await owner.call("preferences.update", {
      patch: { remote: { enabled: true, host: "127.0.0.1", port: phonePort } },
    });
    await openRequest(port);
    await openRequest(phonePort);

    const started = performance.now();
    await app.close();
    expect(performance.now() - started).toBeLessThan(CLOSE_GRACE_MS * 1.75);
    owner.close();
  });
});
