import { GroupSchema, compileGroup } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";

import { councilRequest, soloRequest, teamRequest } from "./todayRequests";

const { shell } = createDemoData();
const chorus = shell.projects[0];
if (chorus === undefined) throw new Error("The demo has no projects");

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

describe("requests", () => {
  it("builds a thread whose first message is the text and whose title is its first sentence", () => {
    expect(
      soloRequest({
        text: "  Fix rounding. Then add a test.  ",
        project: chorus,
        choice: { profileId: "claude", model: { model: "opus-5.5" } },
        mode: "ask",
      }),
    ).toEqual({
      projectId: "chorus",
      profileId: "claude",
      model: { model: "opus-5.5" },
      mode: "ask",
      title: "Fix rounding",
      worktree: null,
      message: { text: "Fix rounding. Then add a test.", attachments: [] },
    });
  });

  it("builds a council with the default format and no group when none is saved", () => {
    expect(councilRequest({ text: "Which queue?", project: null, group: undefined })).toEqual({
      question: "Which queue?",
      projectId: null,
      groupId: null,
      format: "council",
    });
  });

  it("builds a team run from the group and leaves the options to the server without one", () => {
    const saved = group("a");
    expect(teamRequest({ text: "Ship it", project: chorus, group: saved })).toEqual({
      projectId: "chorus",
      goal: "Ship it",
      options: compileGroup(saved),
    });
    expect(teamRequest({ text: "Ship it", project: chorus, group: undefined })).toEqual({
      projectId: "chorus",
      goal: "Ship it",
    });
  });
});
