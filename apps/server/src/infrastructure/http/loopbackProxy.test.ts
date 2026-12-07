import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { ProviderError } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { createLoopbackProxy } from "./loopbackProxy.js";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    ),
  );
});

async function serve(
  handler: Parameters<typeof createServer>[1],
): Promise<{ origin: string; port: number }> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, port };
}

describe("createLoopbackProxy", () => {
  it("fetches a loopback page with the given headers and returns the body", async () => {
    const { origin } = await serve((req, res) => {
      res.writeHead(200, {
        "content-type": "text/html",
        "x-frame-options": "DENY",
        "x-echo-accept": req.headers.accept ?? "",
      });
      res.end("<h1>Hello Local Preview</h1>");
    });

    const response = await createLoopbackProxy().fetch({
      url: `${origin}/index.html`,
      method: "GET",
      headers: { accept: "text/html" },
    });

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("text/html");
    expect(response.headers["x-frame-options"]).toBe("DENY");
    expect(response.headers["x-echo-accept"]).toBe("text/html");
    expect(response.body.toString("utf8")).toBe("<h1>Hello Local Preview</h1>");
  });

  it("never follows a redirect, so an off-loopback Location cannot be reached", async () => {
    const { origin } = await serve((_req, res) => {
      res.writeHead(302, { location: "http://example.com/steal" });
      res.end();
    });

    const response = await createLoopbackProxy().fetch({
      url: `${origin}/`,
      method: "GET",
      headers: {},
    });

    expect(response.status).toBe(302);
    expect(response.headers.location).toBe("http://example.com/steal");
    expect(response.body.byteLength).toBe(0);
  });

  it("posts a body and reports an unreachable server as a provider error", async () => {
    const { origin } = await serve((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        res.writeHead(201, { "content-type": "text/plain" });
        res.end(`${req.method} ${Buffer.concat(chunks).toString("utf8")}`);
      });
    });

    const response = await createLoopbackProxy().fetch({
      url: `${origin}/form`,
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: Buffer.from("hello", "utf8"),
    });
    expect(response.status).toBe(201);
    expect(response.body.toString("utf8")).toBe("POST hello");

    const { port } = await serve((_req, res) => res.end("closed"));
    await new Promise<void>((resolve) => servers.at(-1)?.close(() => resolve()));
    servers.pop();

    await expect(
      createLoopbackProxy().fetch({
        url: `http://127.0.0.1:${port}/`,
        method: "GET",
        headers: {},
      }),
    ).rejects.toThrow(ProviderError);
  });
});
