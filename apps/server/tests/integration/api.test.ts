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

describe("GET /greet", () => {
  it("greets the caller by name", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/greet?name=Ada`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ greeting: "Hello, Ada!" });
    });
  });

  it("returns 400 when the name is missing or empty", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/greet`);
      expect(response.status).toBe(400);
      const body = (await response.json()) as { error: string };
      expect(body.error).toContain("non-empty");
    });
  });

  it("returns 404 for an unknown path", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/unknown`);
      expect(response.status).toBe(404);
    });
  });
});
