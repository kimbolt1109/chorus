import { describe, expect, it } from "vitest";
import { AppError } from "@chorus/core";
import { OrcaTerminalAdapter, findActiveHandle } from "./orcaTerminal.js";
import type { OrcaPaneNode } from "./orcaTerminal.js";

describe("findActiveHandle", () => {
  it("resolves deeply nested split panes inside an active tab", () => {
    const root: OrcaPaneNode = {
      activeTabId: "tab_2",
      tabs: [
        {
          tabId: "tab_1",
          activeLeafId: "leaf_old",
          panes: { type: "terminal", leafId: "leaf_old", handle: "term_old" },
        },
        {
          tabId: "tab_2",
          activeLeafId: "leaf_agy",
          panes: {
            type: "split",
            panes: [
              { type: "terminal", leafId: "leaf_left", handle: "term_left" },
              {
                type: "split",
                panes: [
                  { type: "terminal", leafId: "leaf_top", handle: "term_top" },
                  { type: "terminal", leafId: "leaf_agy", handle: "term_agy" },
                ],
              },
            ],
          },
        },
      ],
    };

    expect(findActiveHandle(root)).toBe("term_agy");
  });
});

describe("OrcaTerminalAdapter", () => {
  it("uses live visual layout over ambient fallback handle unless explicitly pinned", async () => {
    const runCli = async (args: readonly string[]): Promise<string> => {
      if (args.includes("--include-visual-layouts")) {
        return JSON.stringify({
          ok: true,
          result: {
            visualLayouts: [
              {
                root: {
                  activeTabId: "t1",
                  tabs: [
                    {
                      tabId: "t1",
                      activeLeafId: "leaf_live",
                      panes: { type: "terminal", leafId: "leaf_live", handle: "term_live" },
                    },
                  ],
                },
              },
            ],
          },
        });
      }
      return JSON.stringify({
        ok: true,
        result: {
          terminals: [
            { handle: "term_ambient", title: "Old Pane", connected: true },
            { handle: "term_live", title: "Agy Pane", connected: true },
          ],
        },
      });
    };

    const unpinned = new OrcaTerminalAdapter("orca.exe", "term_ambient", {
      pinned: false,
      runCli,
    });
    const list1 = await unpinned.listTerminals();
    expect(list1.find((t) => t.handle === "term_live")?.isCurrent).toBe(true);
    expect(list1.find((t) => t.handle === "term_ambient")?.isCurrent).toBe(false);

    const pinned = new OrcaTerminalAdapter("orca.exe", "term_ambient", {
      pinned: true,
      runCli,
    });
    const list2 = await pinned.listTerminals();
    expect(list2.find((t) => t.handle === "term_ambient")?.isCurrent).toBe(true);
    expect(list2.find((t) => t.handle === "term_live")?.isCurrent).toBe(false);
  });

  it("checks JSON errors returned by orca terminal send", async () => {
    const adapter = new OrcaTerminalAdapter("orca.exe", undefined, {
      runCli: async (args) => {
        expect(args).toContain("--enter");
        expect(args).toContain("--json");
        return JSON.stringify({
          ok: false,
          error: { code: "terminal_not_found", message: "Terminal closed" },
        });
      },
    });

    await expect(adapter.sendMessage("term_dead", "hi")).rejects.toThrow(AppError);
    await expect(adapter.sendMessage("term_dead", "hi")).rejects.toThrow(/Terminal closed/);
  });

  it("surfaces clean Orca JSON error details when runtime is unavailable", async () => {
    const adapter = new OrcaTerminalAdapter("orca.exe", undefined, {
      runCli: async () =>
        JSON.stringify({
          ok: false,
          error: {
            code: "runtime_unavailable",
            message: "Start the Orca app first.",
          },
        }),
    });

    await expect(adapter.listTerminals()).rejects.toThrow(/Start the Orca app first/);
  });

  it("checks JSON errors returned by orca terminal focus", async () => {
    const adapter = new OrcaTerminalAdapter("orca.exe", undefined, {
      runCli: async (args) => {
        expect(args).toEqual(["terminal", "focus", "--terminal", "term_gone", "--json"]);
        return JSON.stringify({
          ok: false,
          error: { code: "terminal_not_found", message: "Terminal does not exist" },
        });
      },
    });

    await expect(adapter.focusTerminal("term_gone")).rejects.toThrow(AppError);
    await expect(adapter.focusTerminal("term_gone")).rejects.toThrow(/Terminal does not exist/);
  });
});
