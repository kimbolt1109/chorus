import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { configureLogging, getLogger } from "./logger.js";

let lines: string[];

function lastRecord(): Record<string, unknown> {
  const line = lines[lines.length - 1];
  if (line === undefined) throw new Error("expected a log line");
  return JSON.parse(line) as Record<string, unknown>;
}

beforeEach(() => {
  lines = [];
  configureLogging({ level: "debug", sink: (line) => lines.push(line) });
});

afterEach(() => {
  configureLogging({ level: "info" });
  vi.restoreAllMocks();
});

describe("getLogger", () => {
  it("writes one JSON line with time, level, name and message", () => {
    getLogger("scheduler").info("started");
    expect(lines).toHaveLength(1);
    const record = lastRecord();
    expect(record).toMatchObject({ level: "info", name: "scheduler", msg: "started" });
    expect(new Date(String(record.t)).toISOString()).toBe(record.t);
  });

  it("merges the extra fields into the line", () => {
    getLogger("a").warn("slow", { durationMs: 12, worker: "w1" });
    expect(lastRecord()).toMatchObject({ level: "warn", durationMs: 12, worker: "w1" });
  });

  it("keeps the reserved keys when a field uses the same name", () => {
    getLogger("a").error("real", { msg: "fake", level: "debug", name: "other" });
    expect(lastRecord()).toMatchObject({ level: "error", name: "a", msg: "real" });
  });

  it("drops messages below the configured level", () => {
    configureLogging({ level: "warn", sink: (line) => lines.push(line) });
    const logger = getLogger("a");
    logger.debug("d");
    logger.info("i");
    logger.warn("w");
    logger.error("e");
    expect(lines.map((line) => (JSON.parse(line) as { msg: string }).msg)).toEqual(["w", "e"]);
  });

  it("applies a level change to loggers created earlier", () => {
    const logger = getLogger("a");
    configureLogging({ level: "error", sink: (line) => lines.push(line) });
    logger.info("hidden");
    expect(lines).toEqual([]);
  });

  it("redacts sensitive keys at any depth, including inside arrays", () => {
    getLogger("a").info("login", {
      apiKey: "k1",
      nested: { Authorization: "Bearer x", ok: 1, deeper: [{ refresh_token: "t", keep: "yes" }] },
      cookie: "c",
      db_password: "p",
      "api-key": "k2",
      client_secret: "s",
    });
    expect(lastRecord()).toMatchObject({
      apiKey: "[redacted]",
      nested: {
        Authorization: "[redacted]",
        ok: 1,
        deeper: [{ refresh_token: "[redacted]", keep: "yes" }],
      },
      cookie: "[redacted]",
      db_password: "[redacted]",
      "api-key": "[redacted]",
      client_secret: "[redacted]",
    });
  });

  it("serializes errors and circular references without throwing", () => {
    const loop: Record<string, unknown> = { name: "loop" };
    loop.self = loop;
    getLogger("a").error("failed", { error: new Error("bad thing"), loop });
    expect(lastRecord()).toMatchObject({
      error: { name: "Error", message: "bad thing" },
      loop: { name: "loop", self: "[circular]" },
    });
  });

  it("serializes dates and other objects with toJSON through toJSON", () => {
    getLogger("a").info("event", {
      at: new Date("2026-12-06T10:00:00.000Z"),
      url: new URL("https://example.test/path?q=1"),
      nested: { when: new Date("2026-01-02T03:04:05.000Z") },
    });
    expect(lastRecord()).toMatchObject({
      at: "2026-12-06T10:00:00.000Z",
      url: "https://example.test/path?q=1",
      nested: { when: "2026-01-02T03:04:05.000Z" },
    });
  });

  it("redacts sensitive keys inside the result of toJSON", () => {
    const session = { toJSON: () => ({ user: "ada", authToken: "abc" }) };
    getLogger("a").info("session", { session });
    expect(lastRecord()).toMatchObject({ session: { user: "ada", authToken: "[redacted]" } });
  });

  it("logs a placeholder when toJSON throws", () => {
    const broken = {
      toJSON: () => {
        throw new Error("nope");
      },
    };
    getLogger("a").info("broken", { broken });
    expect(lastRecord()).toMatchObject({ broken: "[unserializable]" });
  });

  it("writes to stderr with a trailing newline when no sink is configured", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    configureLogging({ level: "info" });
    getLogger("a").info("hello");
    expect(write).toHaveBeenCalledTimes(1);
    const written = String(write.mock.calls[0]?.[0]);
    expect(written.endsWith("\n")).toBe(true);
    expect(JSON.parse(written)).toMatchObject({ msg: "hello" });
  });
});
