import { mkdtempSync, rmSync } from "node:fs";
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
