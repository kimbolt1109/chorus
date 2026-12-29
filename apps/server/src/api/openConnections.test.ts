import { once } from "node:events";
import { createServer, type Server, type ServerResponse } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { setTimeout as wait } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { followConnections, type OpenConnections } from "./openConnections.js";

const REQUEST = "GET / HTTP/1.1\r\nhost: a\r\n\r\n";
const PIECE = "a".repeat(2 * 1024 * 1024);
const LONG_GRACE_MS = 20_000;
const SOON_MS = 2_000;

describe("followConnections", () => {
  let server: Server;
  let connections: OpenConnections;
  let client: Socket;
  let answer: (res: ServerResponse) => void;

  beforeEach(async () => {
    answer = (res) => res.end("done");
    server = createServer((_req, res) => answer(res));
    server.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 404 Not Found\r\n\r\n"));
    connections = followConnections(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    client = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
    client.on("error", () => undefined);
    await once(server, "connection");
  });

  afterEach(() => {
    client.destroy();
    server.closeAllConnections();
  });

  /** Asks `count` times at once, and returns the answers for the test to give. */
  async function ask(count = 1): Promise<ServerResponse[]> {
    const answers: ServerResponse[] = [];
    answer = (res) => answers.push(res);
    client.write(REQUEST.repeat(count));
    while (answers.length < count) await once(server, "request");
    return answers;
  }

  /**
   * Writes an answer up to its last piece. Windows takes a piece of any size off our hands, but only
   * so many that the client has not read, so most of them are still with us.
   */
  async function writeMost(response: ServerResponse | undefined): Promise<void> {
    for (let count = 0; count < 7; count += 1) {
      response?.write(PIECE);
      await wait(5);
    }
  }

  /** Everything that still comes. Fails when the server cuts the connection. */
  async function readAll(): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of client) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString("latin1");
  }

  async function timeToClose(graceMs: number): Promise<number> {
    const started = performance.now();
    await connections.close(graceMs);
    return performance.now() - started;
  }

  it("ends a socket that asked for an upgrade and never hangs up", async () => {
    client.write("GET / HTTP/1.1\r\nhost: a\r\nconnection: upgrade\r\nupgrade: websocket\r\n\r\n");
    await once(client, "data");
    await connections.close(50);
    expect(server.listening).toBe(false);
  });

  it("leaves a socket that asked for an upgrade the time to say goodbye", async () => {
    client.write("GET / HTTP/1.1\r\nhost: a\r\nconnection: upgrade\r\nupgrade: websocket\r\n\r\n");
    await once(client, "data");
    const closed = connections.close(LONG_GRACE_MS).then(() => "closed");
    expect(await Promise.race([closed, wait(200, "still open")])).toBe("still open");
    client.end();
    expect(await closed).toBe("closed");
  });

  it("does not use up the grace when nothing is in flight", async () => {
    client.write(REQUEST);
    await once(client, "data");
    expect(await timeToClose(LONG_GRACE_MS)).toBeLessThan(SOON_MS);
  });

  it("does not use up the grace for a connection that never asked anything", async () => {
    expect(await timeToClose(LONG_GRACE_MS)).toBeLessThan(SOON_MS);
  });

  it.each(["before", "after"])(
    "lets a slow client read the rest of an answer that ended just %s closing",
    async (when) => {
      const [response] = await ask();
      response?.setHeader("content-length", 8 * PIECE.length);
      await writeMost(response);
      if (when === "before") response?.end(PIECE);
      const closed = connections.close(LONG_GRACE_MS);
      if (when === "after") response?.end(PIECE);
      await wait(300);
      const text = await readAll();
      expect(text.length - text.indexOf("\r\n\r\n") - 4).toBe(8 * PIECE.length);
      await closed;
    },
  );

  it("cuts an answer that is still not read when the grace is over", async () => {
    const [response] = await ask();
    await writeMost(response);
    response?.end(PIECE);
    expect(await timeToClose(50)).toBeLessThan(SOON_MS);
  });

  it("waits for every answer that one connection was promised", async () => {
    const [first, second] = await ask(2);
    second?.end("second");
    const closed = connections.close(LONG_GRACE_MS);
    first?.end("first");
    expect(await readAll()).toMatch(/first.*second$/s);
    await closed;
  });

  it("has nothing to do for a server that is not listening", async () => {
    await connections.close(0);
    await expect(connections.close(LONG_GRACE_MS)).resolves.toBeUndefined();
  });
});
