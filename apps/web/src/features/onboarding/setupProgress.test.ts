import { describe, expect, it } from "vitest";

import { aShell, anAgent } from "./onboarding.fixtures";
import { setupProgress } from "./setupProgress";

describe("setupProgress", () => {
  it("reports nothing before the shell loads", () => {
    expect(setupProgress(null)).toEqual({ projectCount: 0, readyAgents: [], signedOutAgents: [] });
  });

  it("counts installed agents that are not signed out as ready", () => {
    const progress = setupProgress(
      aShell(
        [
          anAgent("Claude Code", "claude", { installed: true, signedIn: "yes" }),
          anAgent("OpenCode", "acp", { installed: true, signedIn: "unknown" }),
          anAgent("Codex", "codex", { installed: true, signedIn: "no" }),
          anAgent("Antigravity", "acp", { installed: false, signedIn: "no" }),
        ],
        2,
      ),
    );
    expect(progress).toEqual({
      projectCount: 2,
      readyAgents: ["Claude Code", "OpenCode"],
      signedOutAgents: ["Codex"],
    });
  });

  it("ignores disabled agents, unprobed agents and the replay test double", () => {
    const progress = setupProgress(
      aShell([
        anAgent("Replay (dev)", "replay", { installed: true, signedIn: "unknown" }),
        anAgent("Claude Code", "claude", { installed: true, signedIn: "yes" }, false),
        anAgent("Codex", "codex", null),
      ]),
    );
    expect(progress.readyAgents).toEqual([]);
    expect(progress.signedOutAgents).toEqual([]);
  });
});
