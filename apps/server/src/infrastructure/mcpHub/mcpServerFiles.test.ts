import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { McpServerRecord } from "@/domain/mcpHub/mcpHubPorts.js";

import { McpServerFiles } from "./mcpServerFiles.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "uriel-mcp-files-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const RECORD: McpServerRecord = {
  id: "project:C:/work:notes",
  name: "notes",
  scope: "project",
  project: "C:/work",
  canShare: false,
  hash: "abc",
  asks: null,
  unsupported: null,
  copy: {
    init: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
    lists: { "tools/list": [{ name: "echo", inputSchema: { type: "object" } }] },
    folder: "C:/work",
  },
};

describe("McpServerFiles", () => {
  it("gives back what was saved, and replaces it", async () => {
    const files = new McpServerFiles(join(root, "mcp-servers"));
    expect(await files.list()).toEqual([]);
    expect(await files.read(RECORD.id)).toBeNull();

    await files.save(RECORD);
    await files.save({ ...RECORD, hash: "def" });
    await files.save({ ...RECORD, id: "user:notes", copy: null, asks: "It asks." });

    expect(await files.read(RECORD.id)).toEqual({ ...RECORD, hash: "def" });
    expect((await files.list()).map(({ id }) => id).sort()).toEqual([
      "project:C:/work:notes",
      "user:notes",
    ]);
    expect(readdirSync(join(root, "mcp-servers"))).toHaveLength(2);
  });

  it("forgets a server that no session had for a month", async () => {
    let now = Date.now();
    const files = new McpServerFiles(root, () => now);
    const DAY = 24 * 60 * 60_000;
    await files.save(RECORD);
    await files.save({ ...RECORD, id: "user:gone" });
    now += 20 * DAY;
    await files.read(RECORD.id);
    now += 20 * DAY;

    expect((await files.list()).map(({ id }) => id)).toEqual([RECORD.id]);
    expect(readdirSync(root)).toHaveLength(1);
  });

  it("takes a damaged file for one that is not there", async () => {
    const files = new McpServerFiles(root);
    await files.save(RECORD);
    const [name = ""] = readdirSync(root);
    writeFileSync(join(root, name), '{"id": "project:C:/work:notes"');
    writeFileSync(join(root, "other.json"), "{}");

    expect(await files.read(RECORD.id)).toBeNull();
    expect(await files.list()).toEqual([]);
  });
});
