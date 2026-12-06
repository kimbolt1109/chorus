import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createChorusApp } from "@/index.js";

async function withServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  // A throwaway data dir keeps the test from touching the user's real Chorus data.
  const dataDir = mkdtempSync(join(tmpdir(), "chorus-api-test-"));
  const app = createChorusApp({
    config: {
      port: 0,
      host: "127.0.0.1",
      dataDir,
      logLevel: "error",
      sessionToken: "api-test-session-token-000000000000",
      webDir: null,
      publicUrl: "http://127.0.0.1:4317",
      env: {},
    },
    startBackgroundWork: false,
  });
  const server: Server = app.server;
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("expected the server to bind a TCP port");
  }
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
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
