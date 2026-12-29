import { describe, expect, it } from "vitest";

import {
  brokenRestoreNotice,
  endedWorkNotice,
  fileRestoreNotice,
  unstoppedTurnNotice,
} from "./sessionNotices.js";

describe("what a chat says of its session", () => {
  it("names the agents that a new session ended, and counts the commands", () => {
    const ended = (count: number, tasks: string[], commands: number) =>
      endedWorkNotice("run", { count, tasks }, commands).text.replace(/^.+background: /, "");
    expect(ended(1, ["read the parser"], 0)).toBe('an agent ("read the parser").');
    expect(ended(2, ["a", "b"], 1)).toBe('2 agents ("a", "b") and a command.');
    expect(ended(0, [], 3)).toBe("3 commands.");
  });

  it("gives the commit with the files as they were, and how to get one back", () => {
    const links = { left: ["shared/a.txt"], unlinked: [{ path: "data", target: "D:\\files" }] };
    const { level, text } = fileRestoreNotice("id", 4, "0123456789abcdef", links);
    expect(level).toBe("info");
    expect(text).toContain("a link leads to another folder there: shared/a.txt.");
    expect(text).toContain("nothing was changed where they led: data (to D:\\files).");
    expect(text).toContain("before turn 4");
    expect(text).toContain("git restore --source=0123456789ab -- <file>");
  });

  it("says why putting the files back broke off, and still where the copy is", () => {
    const { level, text } = brokenRestoreNotice("id", 4, "0123456789abcdef", "No space left. ");
    expect(level).toBe("warning");
    expect(text).toBe(
      "Putting the files back to their state before turn 4 broke off: No space left. Some files may have changed. Commits were not undone. A copy of the files as they were is in commit 0123456789ab. To get one of them back, run: git restore --source=0123456789ab -- <file>",
    );
  });

  it("repeats why a turn did not stop, with one full stop", () => {
    const { text } = unstoppedTurnNotice("run", "The CLI did not answer. ");
    expect(text).toBe(
      "The turn at work could not be stopped: The CLI did not answer. The message sent after it runs once that turn has ended.",
    );
  });
});
