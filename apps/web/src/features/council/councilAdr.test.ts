import type { Council } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { adrDraft, adrSlug, chooseAdrFolder, nextAdrNumber, type FileEntry } from "./councilAdr";
import { decisionGoalText, projectActionBlocker, teamGroupFor } from "./councilActions";
import { demoCouncilGroups } from "@/features/demo/demoCouncil";

import { councilFixture } from "./council.fixtures";

const file = (path: string): FileEntry => ({ path, kind: "file" });
const dir = (path: string): FileEntry => ({ path, kind: "dir" });
const NONE: readonly FileEntry[] = [];
const DAY = new Date(2026, 11, 9, 14, 30);

describe("chooseAdrFolder", () => {
  it("uses docs/adr when the project has it", () => {
    expect(
      chooseAdrFolder({
        "docs/adr": [dir("docs/adr")],
        "docs/decisions": [file("docs/decisions/1")],
      }),
    ).toBe("docs/adr");
  });

  it("uses docs/decisions when that is the folder the project has", () => {
    expect(
      chooseAdrFolder({
        "docs/adr": NONE,
        "docs/decisions": [file("docs/decisions/001-first.md")],
      }),
    ).toBe("docs/decisions");
  });

  it("uses docs/adr when neither exists, and ignores look-alike paths", () => {
    expect(chooseAdrFolder({ "docs/adr": NONE, "docs/decisions": NONE })).toBe("docs/adr");
    expect(
      chooseAdrFolder({
        "docs/adr": [file("docs/adr-notes.md"), file("packages/x/docs/adr/001-a.md")],
        "docs/decisions": NONE,
      }),
    ).toBe("docs/adr");
  });
});

describe("nextAdrNumber", () => {
  it("numbers after the highest NNN- file, not after the count", () => {
    const entries = [
      dir("docs/adr"),
      file("docs/adr/001-record-architecture-decisions.md"),
      file("docs/adr/004-scheduler.md"),
      file("docs/adr/025-timers-and-orb.md"),
      file("docs/adr/README.md"),
      file("docs/adr/template.md"),
    ];
    expect(nextAdrNumber(entries, "docs/adr")).toBe(26);
  });

  it("starts at 1 in an empty folder and skips files that are not three-digit numbered", () => {
    expect(nextAdrNumber([dir("docs/adr")], "docs/adr")).toBe(1);
    expect(
      nextAdrNumber(
        [
          file("docs/adr/20261209-dated.md"),
          file("docs/adr/12-short.md"),
          file("docs/adr/sub/090-nested.md"),
          file("docs/other/050-elsewhere.md"),
          dir("docs/adr/077-folder"),
        ],
        "docs/adr",
      ),
    ).toBe(1);
  });
});

describe("adrSlug", () => {
  it("makes a short lowercase slug from the title", () => {
    expect(adrSlug("Should the event store move to WAL mode?")).toBe(
      "should-the-event-store-move-to-wal-mode",
    );
    expect(adrSlug("  Café: use SQLite's WAL  ")).toBe("cafe-use-sqlite-s-wal");
  });

  it("cuts a long title at a word and never returns an empty slug", () => {
    const slug = adrSlug(
      "Which of the many candidate queue implementations should the background workers adopt first",
    );
    expect(slug.length).toBeLessThanOrEqual(60);
    expect(slug.endsWith("-")).toBe(false);
    expect(
      "which-of-the-many-candidate-queue-implementations-should-the-background-workers",
    ).toContain(slug);
    expect(adrSlug("???")).toBe("decision");
  });
});

describe("adrDraft", () => {
  const council = councilFixture("wal");

  it("names the file after the next number and the question, in the folder the project has", () => {
    const draft = adrDraft(
      council,
      {
        "docs/adr": NONE,
        "docs/decisions": [
          file("docs/decisions/008-a.md"),
          file("docs/decisions/009-event-store.md"),
        ],
      },
      DAY,
    );
    expect(draft?.path).toBe("docs/decisions/010-should-the-event-store-move-to-wal-mode.md");
  });

  it("writes the repository's ADR format from the decision", () => {
    const draft = adrDraft(
      council,
      { "docs/adr": [file("docs/adr/025-timers.md")], "docs/decisions": NONE },
      DAY,
    );
    expect(draft?.path).toBe("docs/adr/026-should-the-event-store-move-to-wal-mode.md");
    expect(draft?.text).toBe(`# ADR 026: Should the event store move to WAL mode?

Date: 2026-12-09
Status: proposed

## Context

Should the event store move to WAL mode? Writes stall for about 400 ms during compaction, and the nightly job copies the database file for backup.

Context given with the question:

- docs/decisions/009-event-store.md
- src/store/eventStore.ts

## Decision

Yes. Move the event store to WAL, with synchronous=NORMAL and a checkpoint when the app is idle.

- Readers no longer wait for the writer, which removes the 400 ms stalls during compaction.
- synchronous=NORMAL is safe against an app crash; the event log replays what an operating system crash could lose.
- A checkpoint when the app is idle keeps the -wal file small without slowing writes.

## Consequences

Open questions:

- ${council.decision?.block.openQuestions.join("\n- ") ?? ""}

Next steps:

- ${council.decision?.block.nextSteps.join("\n- ") ?? ""}

Dissent:

- Voice C: WAL makes copying the file for backup unsafe: the nightly copy would miss what is still in the -wal file.
`);
  });

  it("has nothing to draft before the council decides", () => {
    const undecided: Council = { ...council, decision: null, status: "deciding" };
    expect(adrDraft(undecided, { "docs/adr": NONE, "docs/decisions": NONE }, DAY)).toBeNull();
  });
});

describe("team run from a decision", () => {
  const council = councilFixture("wal");

  it("builds the goal from the question and the decision", () => {
    const goal = decisionGoalText(council) ?? "";
    expect(goal).toContain("Question: Should the event store move to WAL mode?");
    expect(goal).toContain("Decision: Yes. Move the event store to WAL");
    expect(goal).toContain("Reasons:\n- Readers no longer wait for the writer");
    expect(goal).toContain("Next steps:\n- ");
    expect(decisionGoalText({ ...council, decision: null })).toBeNull();
  });

  it("uses the council's group, else the default group, else none", () => {
    const groups = demoCouncilGroups();
    expect(teamGroupFor({ ...council, groupId: "thorough" }, groups, "balanced")?.id).toBe(
      "thorough",
    );
    expect(teamGroupFor({ ...council, groupId: null }, groups, "economy")?.id).toBe("economy");
    expect(teamGroupFor({ ...council, groupId: "gone" }, groups, "gone")).toBeUndefined();
  });

  it("is unavailable without a project, with the reason", () => {
    expect(projectActionBlocker(council)).toBeNull();
    expect(projectActionBlocker({ ...council, projectId: null })).toBe(
      "A team run and an ADR need a project. This council has none.",
    );
  });
});
