import { GroupSchema } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";

import { groupRows, pickGroupRow } from "./todayGroups";

const { shell } = createDemoData();

const group = (id: string) =>
  GroupSchema.parse({
    id,
    name: id,
    policy: {},
    members: [
      {
        id: `${id}-1`,
        ref: { profileId: "claude", model: "opus-5.5" },
        seats: ["lead", "voice"],
        strength: "standard",
      },
      {
        id: `${id}-2`,
        ref: { profileId: "codex", model: "gpt-6.2-sol" },
        seats: ["voice", "builder"],
        strength: "standard",
      },
    ],
  });

describe("pickGroupRow", () => {
  const rows = groupRows([group("a"), group("b")], "council", shell.providers);

  it("prefers the owner's pick, then the default group, then the first ready group", () => {
    expect(pickGroupRow(rows, "a", "b")?.group.id).toBe("b");
    expect(pickGroupRow(rows, "b", null)?.group.id).toBe("b");
    expect(pickGroupRow(rows, null, null)?.group.id).toBe("a");
    expect(pickGroupRow(rows, "gone", "gone")?.group.id).toBe("a");
  });

  it("never picks a group that cannot run the mode", () => {
    const blocked = groupRows([group("a")], "team", shell.providers);
    expect(blocked[0]?.ready).toBe(false);
    expect(blocked[0]?.reason).toBe(
      "Needs an available reviewer on a different provider than a builder.",
    );
    expect(pickGroupRow(blocked, "a", "a")).toBeUndefined();
  });
});
