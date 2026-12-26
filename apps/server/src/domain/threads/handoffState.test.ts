import type { Run, TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aRun } from "@tests/support/entities.js";

import { HandoffState, STATE_CHAR_LIMIT } from "./handoffState.js";

const command = (text: string, exitCode?: number, extra: object = {}): TurnItem => ({
  id: `c-${text}-${exitCode}`,
  type: "command",
  status: exitCode === 0 ? "completed" : "failed",
  command: text,
  ...(exitCode === undefined ? {} : { exitCode }),
  outputTruncated: false,
  ...extra,
});
const change = (path: string, status: TurnItem["status"] = "completed"): TurnItem => ({
  id: `f-${path}`,
  type: "file_change",
  status,
  changes: [{ path, kind: "modify" }],
});
const todos = (...entries: Array<[string, "pending" | "in_progress" | "completed"]>): TurnItem => ({
  id: "todos",
  type: "todo_list",
  status: "completed",
  entries: entries.map(([text, status]) => ({ text, status })),
});
const file = (name: string) => ({
  id: name,
  kind: "image" as const,
  name,
  mime: "image/png",
  path: `C:/files/${name}`,
  bytes: 1,
});

/** The lines under the heading, for turns given oldest first. */
function stateOf(
  ...turns: Array<{ run?: Partial<Run>; items?: TurnItem[]; stands?: boolean }>
): string[] {
  const state = new HandoffState("C:/work");
  for (const { run, items, stands } of turns.toReversed()) {
    state.read(aRun(run), items ?? [], stands ?? true);
  }
  return state.describe()?.split("\n").slice(1) ?? [];
}

describe("the state of the work a fresh session is told", () => {
  it("is nothing for a conversation that only talked", () => {
    expect(stateOf({}, { items: [command("ls", 0)] })).toEqual([]);
  });

  it("says why the last turn ended, and only the last", () => {
    const failure = { class: "usage_limit", message: "Usage limit\nreached", retryable: true };
    const failed = { run: { status: "failed", failure } as Partial<Run> };
    expect(stateOf({}, failed)).toEqual(["The last turn ended early: Usage limit reached"]);
    expect(stateOf({ run: { status: "interrupted" } })).toEqual([
      "The last turn was stopped before it finished.",
    ]);
    expect(stateOf(failed, {})).toEqual([]);
  });

  it.each(["running", "waiting"] as const)(
    "does not call a turn stopped that is still %s in the parent of a fork",
    (status) => {
      expect(stateOf({ run: { status, endedAt: null } })).toEqual([
        "The last turn had not finished yet in the thread this was forked from; its agent may still be changing files.",
      ]);
    },
  );

  it("lists what is still open in the newest to-do list", () => {
    expect(
      stateOf(
        { items: [todos(["an older plan", "pending"])] },
        { items: [todos(["read", "completed"], ["write", "in_progress"], ["test", "pending"])] },
        {},
      ),
    ).toEqual(["Open to-dos: write (in progress); test"]);
    expect(stateOf({ items: [todos(["all", "completed"])] })).toEqual([]);
  });

  it("shows the newest failing command with its exit code and the end of its output", () => {
    const output = { outputPreview: `${"noise ".repeat(100)}\n2 failed: quoted fields\n` };
    const [line] = stateOf({
      items: [command("pnpm lint", 2), command("pnpm test", 1, output), command("git status", 0)],
    });
    expect(line).toMatch(
      /^Last failing command \(exit 1\): pnpm test -> ….*2 failed: quoted fields$/,
    );
  });

  it("forgets a failure that was put right, by the same command or by a later turn", () => {
    expect(stateOf({ items: [command("pnpm test", 1), command("pnpm test", 0)] })).toEqual([]);
    expect(
      stateOf({ items: [command("pnpm test", 1)] }, { items: [command("pnpm build", 0)] }),
    ).toEqual([]);
  });

  it("leaves out what subagents ran, commands without an exit code and edits that failed", () => {
    expect(
      stateOf({
        items: [
          command("find .", 1, { parentItemId: "agent-1" }),
          command("sleep 100"),
          change("C:/work/no.ts", "failed"),
          change("C:/work/not-allowed.ts", "declined"),
        ],
      }),
    ).toEqual([]);
  });

  it("names changed files, but not those of a turn whose files are gone", () => {
    expect(
      stateOf(
        { items: [change("C:/work/src/a.ts"), change("C:/work/src/b.ts")] },
        { items: [change("C:/work/src/undone.ts"), command("pnpm test", 1)], stands: false },
      ),
    ).toEqual(["Changed files, newest first: src/{b.ts, a.ts}"]);
  });

  it("names attachments, the newest first, also those sent during a turn", () => {
    const steered: TurnItem = {
      id: "steer-1",
      type: "user_message",
      status: "completed",
      text: "like this",
      attachments: [file("second.png")],
    };
    expect(
      stateOf({
        run: { input: { text: "look", attachments: [file("first.png")] } },
        items: [steered],
      }),
    ).toEqual(["Files the owner attached: second.png; first.png"]);
  });

  it.each([4, 18, 27, 38, 48, 58, 78, 98, 3_000])(
    "never takes more than its room, with texts of %i characters",
    (length) => {
      const long = "x".repeat(length);
      const state = new HandoffState(null);
      state.read(
        aRun({
          status: "failed",
          failure: { class: "unknown", message: "y".repeat(3_000), retryable: false },
          input: {
            text: "go",
            attachments: Array.from({ length: 200 }, (_, n) => file(`${n}${long}`)),
          },
        }),
        [
          todos(
            ...Array.from(
              { length: 200 },
              (_, n) => [`${n}${long}`, "pending"] as [string, "pending"],
            ),
          ),
          command("z".repeat(3_000), 3_221_225_786, { outputPreview: "w".repeat(3_000) }),
          ...Array.from({ length: 300 }, (_, n) => change(`src/deep/folder-${n % 9}/file-${n}.ts`)),
        ],
        true,
      );
      expect(state.describe()!.length).toBeLessThanOrEqual(STATE_CHAR_LIMIT);
    },
  );

  it("still names changed files next to long lines of everything else", () => {
    const state = new HandoffState(null);
    const failure = { class: "unknown", message: "y".repeat(100), retryable: false } as const;
    state.read(
      aRun({ status: "failed", failure }),
      [
        command("pnpm test", 1, { outputPreview: "w".repeat(3_000) }),
        todos(
          ...Array.from({ length: 9 }, () => ["x".repeat(60), "pending"] as [string, "pending"]),
        ),
        ...Array.from({ length: 300 }, (_, n) => change(`src/deep/folder-${n % 9}/file-${n}.ts`)),
      ],
      true,
    );
    expect(state.describe()).toContain("Changed files, newest first: ");
  });
});
