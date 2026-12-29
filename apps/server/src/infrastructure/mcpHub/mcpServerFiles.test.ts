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
  place: "C:/work",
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
    expect(await files.read(RECORD, RECORD.place)).toBeNull();

    await files.save(RECORD);
    await files.save({ ...RECORD, asks: "It asks." });

    expect(await files.read(RECORD, RECORD.place)).toEqual({ ...RECORD, asks: "It asks." });
    expect(readdirSync(join(root, "mcp-servers"))).toHaveLength(1);
  });

  it("keeps every definition and every place apart, the one used last first", async () => {
    let now = Date.now();
    const files = new McpServerFiles(root, () => now);
    const others = [
      { ...RECORD, hash: "def" },
      { ...RECORD, place: "C:/other" },
      { ...RECORD, place: null },
    ];
    for (const record of [RECORD, ...others]) await files.save(record);
    for (const record of [...others, RECORD]) {
      now += 60_000;
      expect(await files.read(record, record.place)).toEqual(record);
    }

    expect(await files.list()).toEqual([RECORD, ...others.reverse()]);
  });

  it("forgets what no session had for a month, also while nobody asks for the list", async () => {
    let now = Date.now();
    const files = new McpServerFiles(root, () => now);
    const DAY = 24 * 60 * 60_000;
    await files.save(RECORD);
    await files.save({ ...RECORD, id: "user:gone" });
    now += 20 * DAY;
    await files.read(RECORD, RECORD.place);
    now += 20 * DAY;

    await files.save({ ...RECORD, id: "user:new" });

    expect(readdirSync(root)).toHaveLength(2);
    expect(await files.read({ ...RECORD, id: "user:gone" }, RECORD.place)).toBeNull();
    expect(await files.read(RECORD, RECORD.place)).toEqual(RECORD);
    await files.read({ ...RECORD, id: "user:new" }, RECORD.place);
    now += 35 * DAY;
    expect(await files.list()).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
  });

  it("takes a damaged file for one that is not there", async () => {
    const files = new McpServerFiles(root);
    await files.save(RECORD);
    const [name = ""] = readdirSync(root);
    writeFileSync(join(root, name), '{"id": "project:C:/work:notes"');
    writeFileSync(join(root, "other.json"), "{}");

    expect(await files.read(RECORD, RECORD.place)).toBeNull();
    expect(await files.list()).toEqual([]);
  });
});
