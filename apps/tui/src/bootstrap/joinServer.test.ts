import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TERMINAL_INVITATION_FILE } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConnectionState } from "@/client/urielClient.js";

import { askServer, joinOpenUriel, watchJoinedServer, type AskServer } from "./joinServer.js";

/** Windows gives out multiples of four, and Linux stops far below: never a real process. */
const NOBODY = 2_147_483_647;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("askServer", () => {
  function answer(statuses: Record<string, number>) {
    const fetchFn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>((url) =>
      Promise.resolve(new Response("{}", { status: statuses[new URL(url).pathname] ?? 404 })),
    );
    vi.stubGlobal("fetch", fetchFn);
    return fetchFn;
  }

  it("tells a server that takes the token from one that does not", async () => {
    const fetchFn = answer({ "/api/health": 200, "/v1/models": 200 });
    await expect(askServer("http://127.0.0.1:5000/", "k")).resolves.toBe("accepts");
    expect(fetchFn.mock.calls.map(([url]) => url)).toEqual([
      "http://127.0.0.1:5000/api/health",
      "http://127.0.0.1:5000/v1/models",
    ]);
    expect(fetchFn.mock.calls[1]?.[1]?.headers).toEqual({ authorization: "Bearer k" });

    answer({ "/api/health": 200, "/v1/models": 401 });
    await expect(askServer("http://127.0.0.1:5000", null)).resolves.toBe("refuses");
  });

  it("does not send the token to a program that is not Uriel", async () => {
    const fetchFn = answer({});
    await expect(askServer("http://127.0.0.1:5000", "k")).resolves.toBe("silent");
    expect(fetchFn).toHaveBeenCalledOnce();
    vi.stubGlobal("fetch", () => Promise.reject(new Error("connection refused")));
    await expect(askServer("http://127.0.0.1:5000", "k")).resolves.toBe("silent");
  });
});

describe("joinOpenUriel", () => {
  let dataDir = "";
  const key = "k".repeat(43);

  beforeEach(() => {
    dataDir = join(mkdtempSync(join(tmpdir(), "uriel-invitation-")), "data");
    mkdirSync(dataDir);
  });

  afterEach(() => rmSync(join(dataDir, ".."), { recursive: true, force: true }));

  function invite(pid: number): void {
    writeFileSync(
      join(dataDir, TERMINAL_INVITATION_FILE),
      JSON.stringify({ port: 5123, pid, key }),
    );
  }

  it("uses the address and the key that the open Uriel wrote down", async () => {
    invite(process.pid);
    const ask = vi.fn<AskServer>(async () => "accepts");
    await expect(joinOpenUriel({ APP_DATA_DIR: dataDir }, ask)).resolves.toEqual({
      serverUrl: "http://127.0.0.1:5123",
      sessionToken: key,
      pid: process.pid,
    });
    expect(ask).toHaveBeenCalledExactlyOnceWith("http://127.0.0.1:5123", key);
  });

  it("joins nobody without an invitation, or with one that a crash left behind", async () => {
    const ask = vi.fn<AskServer>(async () => "accepts");
    await expect(joinOpenUriel({ APP_DATA_DIR: dataDir }, ask)).resolves.toBeNull();
    invite(NOBODY);
    await expect(joinOpenUriel({ APP_DATA_DIR: dataDir }, ask)).resolves.toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it.each(["refuses", "silent"] as const)("does not join a server that %s", async (answer) => {
    invite(process.pid);
    await expect(joinOpenUriel({ APP_DATA_DIR: dataDir }, async () => answer)).resolves.toBeNull();
  });
});

describe("watchJoinedServer", () => {
  function watched(pid: number) {
    vi.useFakeTimers();
    let change: (state: ConnectionState) => void = () => undefined;
    const lost = vi.fn();
    const client = {
      onStateChange: (listener: (state: ConnectionState) => void) => {
        change = listener;
        return () => {
          change = () => undefined;
        };
      },
    };
    watchJoinedServer(client, pid, lost);
    return { lost, change: (state: ConnectionState) => change(state) };
  }

  it("says once that the owner switched the setting off", () => {
    const { lost, change } = watched(process.pid);
    change("open");
    change("unauthorized");
    change("unauthorized");
    expect(lost).toHaveBeenCalledExactlyOnceWith(
      '"Let a terminal on this computer join" was switched off in Uriel.',
      expect.stringContaining("Ctrl+C"),
    );
  });

  it("says once that Uriel was closed, when its process has ended", () => {
    const { lost, change } = watched(NOBODY);
    change("open");
    vi.advanceTimersByTime(5_000);
    expect(lost).not.toHaveBeenCalled();
    change("reconnecting");
    vi.advanceTimersByTime(5_000);
    expect(lost).toHaveBeenCalledExactlyOnceWith(
      "The Uriel that this terminal had joined was closed.",
      expect.stringContaining("uriel --continue"),
    );
  });

  it("leaves a broken connection to the client while Uriel still runs, and after the end", () => {
    const { lost, change } = watched(process.pid);
    change("reconnecting");
    vi.advanceTimersByTime(60_000);
    change("connecting");
    change("open");
    change("closed");
    vi.advanceTimersByTime(60_000);
    expect(lost).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
