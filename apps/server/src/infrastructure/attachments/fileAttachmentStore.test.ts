import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import { ValidationError } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FileAttachmentStore } from "./fileAttachmentStore.js";

describe("FileAttachmentStore", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "chorus-attach-"));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("saves and reads an image attachment with absolute path and kind 'image'", async () => {
    const store = new FileAttachmentStore({ dataDir, newId: () => "att-1" });
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

    const saved = await store.save({
      name: "screenshot.png",
      mimeType: "image/png; charset=binary",
      bytes,
    });

    expect(saved).toEqual({
      id: "att-1",
      kind: "image",
      name: "screenshot.png",
      mime: "image/png",
      path: join(dataDir, "attachments", "att-1"),
      bytes: 4,
    });
    expect(isAbsolute(saved.path)).toBe(true);

    const read = await store.read("att-1");
    expect(read).toEqual({
      name: "screenshot.png",
      mimeType: "image/png",
      bytes,
    });
  });

  it("classifies non-image MIME types as kind 'file' and sanitizes filenames", async () => {
    const store = new FileAttachmentStore({ dataDir, newId: () => "att-2" });
    const bytes = new TextEncoder().encode("hello world");

    const saved = await store.save({
      name: "../../etc/notes.txt",
      mimeType: "text/plain",
      bytes,
    });

    expect(saved.kind).toBe("file");
    expect(saved.name).toBe("notes.txt");
    expect(saved.bytes).toBe(11);
  });

  it("rejects attachments exceeding maxBytes with ValidationError", async () => {
    const store = new FileAttachmentStore({ dataDir, maxBytes: 4 });
    await expect(
      store.save({
        name: "big.bin",
        mimeType: "application/octet-stream",
        bytes: new Uint8Array([1, 2, 3, 4, 5]),
      }),
    ).rejects.toThrow(ValidationError);
  });

  it("blocks path traversal on read and returns null for missing ids", async () => {
    const store = new FileAttachmentStore({ dataDir });
    expect(await store.read("../secret")).toBeNull();
    expect(await store.read("a/b")).toBeNull();
    expect(await store.read("att-1.meta.json")).toBeNull();
    expect(await store.read("nonexistent")).toBeNull();
  });

  it("holds only paths inside its upload folder", () => {
    const store = new FileAttachmentStore({ dataDir });
    const folder = join(dataDir, "attachments");

    expect(store.holds(join(folder, "att-1"))).toBe(true);
    expect(store.holds(folder)).toBe(false);
    expect(store.holds(join(folder, "..", "chorus.db"))).toBe(false);
    expect(store.holds(join(dataDir, "attachments-old", "att-1"))).toBe(false);
  });

  it("counts one device's uploads together, also when they arrive at once", async () => {
    const store = new FileAttachmentStore({ dataDir });
    const file = { name: "a.txt", mimeType: "text/plain", bytes: new Uint8Array(1_000) };
    const phone = { deviceId: "phone", maxTotalBytes: 3_500 };

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => store.save(file, phone)),
    );
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(3);
    await store.save(file, { deviceId: "tablet", maxTotalBytes: 3_500 });
    await store.save(file, { deviceId: "phone", maxTotalBytes: null });
    await store.save(file);

    // The room comes back with the file.
    for (const { id } of store.list()) store.remove(id);
    await expect(store.save(file, phone)).resolves.toMatchObject({ bytes: 1_000 });
  });

  it("lists and removes only files it named itself", async () => {
    const store = new FileAttachmentStore({ dataDir });
    expect(store.list()).toEqual([]);
    const saved = await store.save({
      name: "a.txt",
      mimeType: "text/plain",
      bytes: new Uint8Array(10),
    });
    const other = join(dataDir, "attachments", "readme.txt");
    writeFileSync(other, "not an upload");

    expect(store.list().map(({ id }) => id)).toEqual([saved.id]);
    for (const id of ["readme.txt", "../attachments/readme.txt", saved.id.toUpperCase()]) {
      store.remove(id);
    }
    expect(existsSync(other)).toBe(true);
    expect(await store.read(saved.id)).not.toBeNull();
    store.remove(saved.id);
    expect(readdirSync(join(dataDir, "attachments"))).toEqual(["readme.txt"]);
  });

  it("rejects unsafe ids produced by a custom id generator", async () => {
    const store = new FileAttachmentStore({ dataDir, newId: () => "../escape" });
    await expect(
      store.save({
        name: "x.txt",
        mimeType: "text/plain",
        bytes: new Uint8Array([1]),
      }),
    ).rejects.toThrow(ValidationError);
  });
});
