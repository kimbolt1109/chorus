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

  it("does not stop a lone server when the lock file cannot be used, and says why", async () => {
    mkdirSync(join(dataDir, "server.lock"), { recursive: true });
    const onWaiting = vi.fn();
    const lock = await lockDataFolder(dataDir, { waitMs: 0, onWaiting });
    expect(String(lock.problem)).toContain("unable to open database file");
    expect(onWaiting).not.toHaveBeenCalled();
    lock.release();
  });
});
