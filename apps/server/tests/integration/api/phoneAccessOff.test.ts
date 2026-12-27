import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { setTimeout as wait } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RemoteListenerManager } from "@/api/remoteListener.js";
import { createRpcRouter } from "@/api/rpcRouter.js";

import { openWsClient, startApiTestHarness, type ApiTestHarness } from "./testHarness.js";

const GRACE_MS = 400;
/** Well past the grace, and far below what a connection may last that nobody ends. */
const SOON_MS = GRACE_MS + 1_500;
const LONG_GRACE_MS = 20_000;
/** A page is sent in pieces, most of which wait in the server while the phone does not read. */
const PIECES = 8;
const PIECE = "a slow page ".repeat(175_000);

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}

describe("switching phone access off", () => {
  let harness: ApiTestHarness;
  let manager: RemoteListenerManager;
  let port = 0;
  const sockets: Socket[] = [];

  async function listen(closeGraceMs: number): Promise<void> {
    port = await freePort();
    manager = new RemoteListenerManager({
      httpDeps: {
        auth: harness.auth,
        attachments: harness.rpcDeps.uploads as never,
        rpc: createRpcRouter(harness.rpcDeps),
        streamHub: harness.rig.hub,
        liveOutput: harness.liveOutput,
        closeGraceMs,
        serveStatic: async (_pathname, res) => {
          res.setHeader("content-length", PIECES * PIECE.length);
          for (let count = 1; count < PIECES; count += 1) {
            res.write(PIECE);
            await wait(GRACE_MS / 40);
          }
          res.end(PIECE);
          return true;
        },
      },
    });
    await manager.sync({ enabled: true, host: "127.0.0.1", port });
  }

  beforeEach(async () => {
    harness = await startApiTestHarness();
    await listen(GRACE_MS);
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy();
    await manager.close();
    await harness.close();
  });

  /** A phone that says `text` and then neither ends the connection nor answers. */
  async function phone(text: string): Promise<{ socket: Socket; heard: () => string }> {
    const socket = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
    sockets.push(socket);
    await once(socket, "connect");
    let heard = "";
    socket.on("data", (data: Buffer) => (heard += data.toString("latin1")));
    socket.on("error", () => undefined);
    socket.write(text);
    return { socket, heard: () => heard };
  }

  /** The server takes connections in turn: once it answers this one, it has all the earlier ones. */
  async function everythingArrived(): Promise<void> {
    await (await fetch(`http://127.0.0.1:${port}/api/health`)).text();
  }

  async function switchOff(): Promise<number> {
    const started = performance.now();
    await manager.sync({ enabled: false, host: "127.0.0.1", port });
    return performance.now() - started;
  }

  const request = (line: string, ...headers: string[]): string =>
    [`${line} HTTP/1.1`, "host: 127.0.0.1", ...headers, "", ""].join("\r\n");

  it("does not wait for a request that never ends", async () => {
    await phone(`${request("POST /api/pair", "content-length: 9")}{`);
    await phone("GET /api/health HT");
    await phone("");
    await everythingArrived();
    expect(await switchOff()).toBeLessThan(SOON_MS);
  });

  it("does not wait for a phone that is no longer there to say goodbye", async () => {
    const upgrade = (path: string): string =>
      request(
        `GET ${path}`,
        "connection: Upgrade",
        "upgrade: websocket",
        "sec-websocket-version: 13",
        `sec-websocket-key: ${randomBytes(16).toString("base64")}`,
      );
    const watching = await phone(upgrade(`/ws?token=${harness.sessionToken}`));
    const refused = await phone(upgrade("/elsewhere"));
    await vi.waitFor(() => {
      expect(watching.heard()).toContain("101 Switching Protocols");
      expect(refused.heard()).toContain("404 Not Found");
    });
    expect(await switchOff()).toBeLessThan(SOON_MS);
  });

  it("takes no new connection and ends the web sockets while a request is still open", async () => {
    await phone(`${request("POST /api/pair", "content-length: 9")}{`);
    const watching = await openWsClient(`ws://127.0.0.1:${port}/ws?token=${harness.sessionToken}`);
    const off = switchOff();
    const started = performance.now();
    expect(await watching.waitForClose()).toMatchObject({ code: 1001 });
    await expect(fetch(`http://127.0.0.1:${port}/api/health`)).rejects.toThrow();
    expect(performance.now() - started).toBeLessThan(GRACE_MS);
    await off;
  });

  it("lets a slow phone have the page it is being sent, and waits no longer than that", async () => {
    await manager.close();
    await listen(LONG_GRACE_MS);
    const reading = await phone(request("GET /page"));
    reading.socket.pause();
    await everythingArrived();
    const off = switchOff();
    await wait(GRACE_MS);
    reading.socket.resume();
    expect(await off).toBeLessThan(LONG_GRACE_MS / 2);
    await vi.waitFor(() => {
      const page = reading.heard().slice(reading.heard().indexOf("\r\n\r\n") + 4);
      expect(page.length).toBe(PIECES * PIECE.length);
    });
  });

  it("answers no request that comes in on an open connection afterwards", async () => {
    await manager.close();
    await listen(LONG_GRACE_MS);
    const waiting = await phone("");
    const reading = await phone(request("GET /page"));
    await everythingArrived();
    const off = switchOff();
    for (const { socket } of [waiting, reading]) socket.write(request("GET /api/health"));
    await off;
    await vi.waitFor(() => expect(reading.heard()).toContain("HTTP/1.1 503 "));
    expect(waiting.heard()).toBe("");
    expect(reading.heard()).not.toContain("protocol");
  });
});
