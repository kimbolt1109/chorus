import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createStaticFileHandler } from "./staticFileHandler.js";

interface FakeResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  res: ServerResponse;
}

function makeFakeResponse(): FakeResponse {
  const state: FakeResponse = {
    status: 0,
    headers: {},
    body: Buffer.alloc(0),
    res: undefined as unknown as ServerResponse,
  };
  const fake = {
    writeHead(status: number, headers?: Record<string, string>) {
      state.status = status;
      if (headers !== undefined) state.headers = headers;
      return fake;
    },
    end(chunk?: Buffer | string) {
      if (chunk !== undefined) {
        state.body = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      }
      return fake;
    },
  };
  state.res = fake as unknown as ServerResponse;
  return state;
}

describe("createStaticFileHandler", () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), "chorus-static-"));
    mkdirSync(join(rootDir, "assets"), { recursive: true });
    writeFileSync(join(rootDir, "index.html"), "<!doctype html><div id='root'></div>", "utf8");
    writeFileSync(join(rootDir, "assets", "app-abc123.js"), "console.log('hi');", "utf8");
    writeFileSync(join(rootDir, "manifest.webmanifest"), '{"name":"Chorus"}', "utf8");
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  it("serves hashed assets with immutable cache headers and correct MIME type", async () => {
    const serve = createStaticFileHandler(rootDir);
    const fake = makeFakeResponse();

    const served = await serve("/assets/app-abc123.js", fake.res);
    expect(served).toBe(true);
    expect(fake.status).toBe(200);
    expect(fake.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(fake.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(fake.headers["x-content-type-options"]).toBe("nosniff");
    expect(fake.body.toString("utf8")).toBe("console.log('hi');");
  });

  it("falls back to index.html for SPA routes and root", async () => {
    const serve = createStaticFileHandler(rootDir);

    for (const route of ["/", "/t/thread-1", "/team/run-2", "/settings/providers"]) {
      const fake = makeFakeResponse();
      const served = await serve(route, fake.res);
      expect(served).toBe(true);
      expect(fake.status).toBe(200);
      expect(fake.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(fake.headers["cache-control"]).toBe("no-cache");
      expect(fake.body.toString("utf8")).toContain("id='root'");
    }
  });

  it("does not SPA-fallback for missing /assets/ or files with extensions", async () => {
    const serve = createStaticFileHandler(rootDir);
    expect(await serve("/assets/missing.js", makeFakeResponse().res)).toBe(false);
    expect(await serve("/missing.png", makeFakeResponse().res)).toBe(false);
    expect(await serve("/api/nope", makeFakeResponse().res)).toBe(false);
  });

  it("blocks path traversal and malformed percent-encoding", async () => {
    const serve = createStaticFileHandler(rootDir);
    expect(await serve("/../secret.txt", makeFakeResponse().res)).toBe(false);
    expect(await serve("/%2e%2e/secret.txt", makeFakeResponse().res)).toBe(false);
    expect(await serve("/%E0%A4%A", makeFakeResponse().res)).toBe(false);
  });

  it("supports HEAD requests without writing a body", async () => {
    const serve = createStaticFileHandler(rootDir);
    const fake = makeFakeResponse();

    const served = await serve("/manifest.webmanifest", fake.res, "HEAD");
    expect(served).toBe(true);
    expect(fake.status).toBe(200);
    expect(fake.headers["content-type"]).toBe("application/manifest+json; charset=utf-8");
    expect(fake.body.byteLength).toBe(0);
  });
});
