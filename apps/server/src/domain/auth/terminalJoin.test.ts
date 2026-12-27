import type { TerminalInvitation } from "@chorus/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TerminalJoin, type InvitationStore } from "./terminalJoin.js";

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

class FakeStore implements InvitationStore {
  invitation: TerminalInvitation | null = null;
  problem: Error | null = null;

  write(invitation: TerminalInvitation): void {
    if (this.problem !== null) throw this.problem;
    this.invitation = invitation;
  }

  remove(): void {
    if (this.problem !== null) throw this.problem;
    this.invitation = null;
  }
}

describe("TerminalJoin", () => {
  let store: FakeStore;
  let port: number | null;
  let join: TerminalJoin;

  beforeEach(() => {
    store = new FakeStore();
    port = 50123;
    let made = 0;
    join = new TerminalJoin({
      store,
      pid: 77,
      port: () => port,
      newKey: () => `key-${(made += 1)}`,
      logger,
    });
  });

  it("hands out a key only while the owner allows it", () => {
    expect(join.accepts("key-1")).toBe(false);
    join.follow(true);
    expect(store.invitation).toEqual({ port: 50123, pid: 77, key: "key-1" });
    expect([join.accepts("key-1"), join.accepts("key-2"), join.accepts("")]).toEqual([
      true,
      false,
      false,
    ]);
    join.follow(true);
    expect(store.invitation?.key).toBe("key-1");

    join.follow(false);
    expect(store.invitation).toBeNull();
    expect(join.accepts("key-1")).toBe(false);
    join.follow(true);
    expect([join.accepts("key-1"), join.accepts("key-2")]).toEqual([false, true]);
  });

  it("says when who joined has to go, but not when the server only stops", () => {
    const ended = vi.fn();
    join.onEnded(ended);
    join.follow(false);
    expect(ended).not.toHaveBeenCalled();
    join.follow(true);
    join.follow(false);
    expect(ended).toHaveBeenCalledOnce();

    join.follow(true);
    join.close();
    expect(store.invitation).toBeNull();
    expect(ended).toHaveBeenCalledOnce();
  });

  it("removes what a server that crashed has left, before anybody may join", () => {
    store.invitation = { port: 1, pid: 1, key: "old" };
    join.follow(false);
    expect(store.invitation).toBeNull();
  });

  it("stays off when the key cannot be kept private, and before the server listens", () => {
    store.problem = new Error("no private files here");
    expect(() => join.follow(true)).toThrow("no private files here");
    expect(join.accepts("key-1")).toBe(false);

    store.problem = null;
    port = null;
    join.follow(true);
    expect(store.invitation).toBeNull();
  });

  it("ends the key even when its file cannot be removed", () => {
    join.follow(true);
    store.problem = new Error("in use");
    join.follow(false);
    expect(join.accepts("key-1")).toBe(false);
    expect(logger.warn).toHaveBeenCalled();
  });
});
