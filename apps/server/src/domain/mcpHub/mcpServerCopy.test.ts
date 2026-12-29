import { describe, expect, it, vi } from "vitest";

import { answerFromCopy, isSameOffer, speaksUnasked, type McpServerCopy } from "./mcpServerCopy.js";
import { changedLists, readServerCopy } from "./readServerCopy.js";

const COPY: McpServerCopy = {
  init: {
    protocolVersion: "2025-06-18",
    capabilities: { tools: {}, resources: { subscribe: true }, logging: {} },
    serverInfo: { name: "notes", version: "3" },
    instructions: "Use it for notes.",
  },
  lists: { "tools/list": [{ name: "echo" }], "resources/list": [{ uri: "file:///a" }] },
  folder: "C:/a",
};
const ask = (method: string, params?: Record<string, unknown>) =>
  answerFromCopy({ jsonrpc: "2.0", id: 1, method, params }, COPY, "C:/a");

describe("answerFromCopy", () => {
  it("greets as the server did, and promises to tell of changed lists", () => {
    expect(ask("initialize", { protocolVersion: "2025-11-25" })?.result).toEqual({
      ...COPY.init,
      capabilities: {
        tools: { listChanged: true },
        resources: { subscribe: true, listChanged: true },
        logging: {},
      },
    });
  });

  it("speaks the older version of an older client", () => {
    expect(ask("initialize", { protocolVersion: "2024-11-05" })?.result).toMatchObject({
      protocolVersion: "2024-11-05",
    });
  });

  it("answers a ping and a saved list, and leaves the rest to the server", () => {
    expect(ask("ping")?.result).toEqual({});
    expect(ask("tools/list")?.result).toEqual({ tools: [{ name: "echo" }] });
    expect(ask("prompts/list")).toBeNull();
    expect(ask("tools/call")).toBeNull();
  });

  it("does not hand the resources of one folder to a session in another", () => {
    const list = { jsonrpc: "2.0" as const, id: 1, method: "resources/list" };
    expect(answerFromCopy(list, COPY, "C:/a")).not.toBeNull();
    expect(answerFromCopy(list, COPY, "C:/b")).toBeNull();
    const without = { ...COPY, lists: { "resources/list": [] } };
    expect(answerFromCopy(list, without, "C:/b")?.result).toEqual({ resources: [] });
  });
});

describe("isSameOffer", () => {
  it("compares what a server showed, not where", () => {
    expect(isSameOffer(COPY, { ...COPY, folder: "C:/b" })).toBe(true);
    expect(isSameOffer(COPY, { ...COPY, lists: { "tools/list": [] } })).toBe(false);
    expect(isSameOffer(COPY, { ...COPY, init: { ...COPY.init, instructions: "" } })).toBe(false);
  });
});

describe("speaksUnasked", () => {
  it("knows a server with a Claude Code channel", () => {
    expect(speaksUnasked({ capabilities: { experimental: { "claude/channel": {} } } })).toBe(true);
    expect(speaksUnasked({ capabilities: { experimental: { other: {} } } })).toBe(false);
    expect(speaksUnasked(COPY.init)).toBe(false);
  });
});

describe("readServerCopy", () => {
  const init = { capabilities: { tools: {}, resources: {} } };

  it("reads all pages of the lists the server offers, and no others", async () => {
    const asked: string[] = [];
    const copy = await readServerCopy({
      init,
      folder: null,
      before: null,
      ask: (method, params) => {
        asked.push(method);
        if (method === "resources/templates/list") return Promise.reject(new Error("no"));
        if (method === "resources/list") return Promise.resolve({ resources: [] });
        return Promise.resolve(
          params.cursor === undefined
            ? { tools: [{ name: "a" }], nextCursor: "2" }
            : { tools: [{ name: "b" }] },
        );
      },
    });

    expect(copy?.lists).toEqual({
      "tools/list": [{ name: "a" }, { name: "b" }],
      "resources/list": [],
      "resources/templates/list": [],
    });
    expect(asked).not.toContain("prompts/list");
  });

  it("keeps what was known when the server fails to list, and is nothing without tools", async () => {
    const failing = vi.fn(() => Promise.reject(new Error("no")));
    const input = { init: { capabilities: { tools: {} } }, folder: null, ask: failing };

    expect((await readServerCopy({ ...input, before: COPY }))?.lists).toEqual({
      "tools/list": [{ name: "echo" }],
    });
    expect(await readServerCopy({ ...input, before: null })).toBeNull();
  });

  it("names each kind of change once", () => {
    const after = { ...COPY, lists: { "resources/templates/list": [{ name: "t" }] } };
    expect(changedLists(COPY, after)).toEqual([
      "notifications/tools/list_changed",
      "notifications/resources/list_changed",
    ]);
  });
});
