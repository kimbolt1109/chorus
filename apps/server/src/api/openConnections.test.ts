import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { followConnections, type OpenConnections } from "./openConnections.js";

describe("followConnections", () => {
  let server: Server;
  let connections: OpenConnections;
  let client: Socket;

  beforeEach(async () => {
    server = createServer((_req, res) => res.end("done"));
    server.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 404 Not Found\r\n\r\n"));
    connections = followConnections(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    client = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
    client.on("error", () => undefined);
  });

  afterEach(() => {
    client.destroy();
    server.closeAllConnections();
  });

  it("ends a socket that asked for an upgrade and never hangs up", async () => {
    client.write("GET / HTTP/1.1\r\nhost: a\r\nconnection: upgrade\r\nupgrade: websocket\r\n\r\n");
    await once(client, "data");
    await connections.close(50);
    expect(server.listening).toBe(false);
  });

  it("does not use up the grace when nothing is in flight", async () => {
    client.write("GET / HTTP/1.1\r\nhost: a\r\n\r\n");
    await once(client, "data");
    const started = performance.now();
    await connections.close(20_000);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("has nothing to do for a server that is not listening", async () => {
    await connections.close(0);
    await expect(connections.close(20_000)).resolves.toBeUndefined();
  });
});
