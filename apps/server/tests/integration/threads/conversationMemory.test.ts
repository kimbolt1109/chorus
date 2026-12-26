import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import {
  createConversationRig,
  type ConversationRig,
  type ConversationRigOptions,
} from "./conversationRig.js";

vi.setConfig({ testTimeout: 60_000 });

/** Works for a while, then hits the account's usage limit. */
const LIMITED: ReplayScenario = {
  id: "limited",
  title: "Usage limit midway",
  match: "^Implement the importer",
  steps: [
    { type: "file_change", path: "importer.ts", content: "export const sep = ';';\n" },
    { type: "text", text: "Parser done. Left to do: quoted fields." },
    { type: "usage_limit", resetsAt: "2026-12-27T00:00:00Z" },
  ],
};

describe("what a provider is told of a conversation it did not have", () => {
  const rigs: ConversationRig[] = [];

  afterEach(async () => {
    for (const { rig } of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  async function open(options: ConversationRigOptions = {}): Promise<ConversationRig> {
    const made = await createConversationRig(options);
    rigs.push(made);
    return made;
  }

  describe("after a turn that failed", () => {
    it("holds the request, the partial reply and why it ended", async () => {
      const { start, say, switchTo, sent, rig } = await open({ scenarios: [LIMITED] });
      const thread = await start("claude", "Implement the importer. Never touch queue.db.");
      expect(rig.store.getThread(thread.id)?.status).toBe("error");

      await switchTo(thread.id, "codex");
      await say(thread.id, "continue");

      const told = sent.at(-1)!;
      expect(told.profileId).toBe("codex");
      expect(told.text).toContain("Never touch queue.db.");
      expect(told.text).toContain("Left to do: quoted fields.");
      expect(told.text).toMatch(/ended early: .*usage limit/i);
      expect(told.text.endsWith("\n\ncontinue")).toBe(true);
    });
  });
});
