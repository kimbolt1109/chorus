import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import {
  DEFAULT_TEAM_RULES,
  setupToOptions,
  type TeamSetup,
} from "@/features/team-setup/teamSetup";

import { councilRequest, soloRequest, teamRequest } from "./todayRequests";

const { shell } = createDemoData();
const chorus = shell.projects[0];
if (chorus === undefined) throw new Error("The demo has no projects");

const CLAUDE = { profileId: "claude", model: "opus-5.5" };
const CODEX = { profileId: "codex", model: "gpt-6.2-sol" };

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

  it("builds a council in the default format on the seats given", () => {
    expect(
      councilRequest({
        text: " Which queue? ",
        project: null,
        seats: { voices: [CLAUDE, CODEX], chair: CLAUDE, verifier: CODEX },
      }),
    ).toEqual({
      question: "Which queue?",
      projectId: null,
      format: "council",
      voices: [{ model: CLAUDE }, { model: CODEX }],
      chair: CLAUDE,
    });
  });

  it("builds a team run with the team given, and nothing for a team with no builder", () => {
    const setup: TeamSetup = {
      lead: CLAUDE,
      builders: [{ ref: CODEX, strength: "standard" }],
      reviewers: [CLAUDE],
      rules: DEFAULT_TEAM_RULES,
    };
    expect(teamRequest({ text: "Ship it", project: chorus, setup })).toEqual({
      projectId: "chorus",
      goal: "Ship it",
      options: setupToOptions(setup),
    });
    expect(
      teamRequest({ text: "Ship it", project: chorus, setup: { ...setup, builders: [] } }),
    ).toBeNull();
  });
});
