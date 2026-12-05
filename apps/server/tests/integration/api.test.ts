import type { Server } from "node:http";

import { describe, expect, it } from "vitest";

import { createApp } from "@/index.js";

async function withServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server: Server = createApp();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("expected the server to bind a TCP port");
  }
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

describe("HTTP API", () => {
  it("reports health with the wire protocol version", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/health`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, protocol: 1 });
    });
  });

  it("returns 404 for an unknown path", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/unknown`);
      expect(response.status).toBe(404);
    });
  });
});
