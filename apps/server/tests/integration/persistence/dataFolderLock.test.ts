import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lockDataFolder } from "@/infrastructure/persistence/dataFolderLock.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

describe("lockDataFolder", () => {
  let dataDir = "";

  beforeEach(() => {
    dataDir = join(createTempDir("uriel lock "), "data");
  });

  afterEach(() => removeTempDirs());

  it("refuses a folder that stays in use, in words for the owner", async () => {
    const lock = await lockDataFolder(dataDir);
    const onWaiting = vi.fn();
    await expect(lockDataFolder(dataDir, { waitMs: 500, onWaiting })).rejects.toThrow(
      `Uriel is already open and uses ${dataDir}; quit it first`,
    );
    expect(onWaiting).toHaveBeenCalledOnce();
    lock.release();
  });

  it("gets the folder when the server that has it ends in time", async () => {
    const first = await lockDataFolder(dataDir);
    const second = lockDataFolder(dataDir, { onWaiting: () => first.release() });
    await expect(second).resolves.toMatchObject({ problem: null });
    (await second).release();
  });

  it("refuses beside a program that only has the database open", async () => {
    mkdirSync(dataDir);
    const older = new DatabaseSync(join(dataDir, "chorus.sqlite"));
    older.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (id INTEGER)");
    await expect(lockDataFolder(dataDir, { waitMs: 0 })).rejects.toThrow("An older Uriel");
    older.close();
    const lock = await lockDataFolder(dataDir, { waitMs: 0 });
    expect(lock.problem).toBeNull();
    lock.release();
  });

  it("leaves a damaged database for the server to report", async () => {
    mkdirSync(dataDir);
    writeFileSync(join(dataDir, "chorus.sqlite"), "not a database ".repeat(200));
    const lock = await lockDataFolder(dataDir, { waitMs: 0 });
    expect(lock.problem).toBeNull();
    lock.release();
  });

  describe("when the lock file cannot be used", () => {
    let running: DatabaseSync | null = null;

    beforeEach(() => {
      mkdirSync(join(dataDir, "server.lock"), { recursive: true });
    });

    afterEach(() => {
      if (running?.isOpen === true) running.close();
    });

    it("lets a lone server start soon, and says why it has no lock", async () => {
      const onWaiting = vi.fn();
      const startedAt = Date.now();
      const lock = await lockDataFolder(dataDir, { onWaiting });
      expect(Date.now() - startedAt).toBeLessThan(5_000);
      expect(String(lock.problem)).toContain("unable to open database file");
      expect(onWaiting).not.toHaveBeenCalled();
      lock.release();
    }, 20_000);

    it("still refuses beside a server that runs, and starts once that one has ended", async () => {
      running = new DatabaseSync(join(dataDir, "chorus.sqlite"));
      running.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (id INTEGER)");
      const onWaiting = vi.fn();
      await expect(lockDataFolder(dataDir, { waitMs: 1_500, onWaiting })).rejects.toThrow(
        `has ${join(dataDir, "chorus.sqlite")} open; close it and try again`,
      );
      expect(onWaiting).toHaveBeenCalledOnce();

      const next = lockDataFolder(dataDir, { onWaiting: () => running?.close() });
      await expect(next).resolves.toHaveProperty("problem");
      (await next).release();
    }, 20_000);
  });
});
