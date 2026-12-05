import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { sessionContractViolations } from "@tests/support/sessionContract.js";

import { closeAndDrain, latestItems, openHarness, removeWorkspaces } from "./replayHarness.js";

const ESCAPE_NAME = "replay-escape-probe.txt";
const ABSOLUTE_NAME = "replay-absolute-probe.txt";

afterEach(() => {
  removeWorkspaces();
  rmSync(join(tmpdir(), ESCAPE_NAME), { force: true });
  rmSync(join(tmpdir(), ABSOLUTE_NAME), { force: true });
});

function writeScenario(id: string, path: string, content: string): ReplayScenario {
  return {
    id,
    title: id,
    match: `^${id}$`,
    steps: [{ type: "file_change", path, content }],
  };
}

describe("file_change steps", () => {
  it("writes the file inside the session working directory", async () => {
    const harness = await openHarness({
      mode: "auto",
      adapter: { scenarios: [writeScenario("write-note", "notes/a.txt", "hi\n")] },
    });
    await harness.session.startTurn({ text: "write-note", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    expect(readFileSync(join(harness.cwd, "notes", "a.txt"), "utf8")).toBe("hi\n");
    expect(
      latestItems(harness.tap.events).find((item) => item.type === "file_change"),
    ).toMatchObject({
      status: "completed",
      changes: [{ path: "notes/a.txt", kind: "add" }],
    });
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });

  it("reports a rewrite of an existing file as a modification", async () => {
    const harness = await openHarness({
      mode: "auto",
      adapter: {
        scenarios: [
          writeScenario("first", "a.txt", "one\n"),
          writeScenario("second", "a.txt", "two\n"),
        ],
      },
    });
    await harness.session.startTurn({ text: "first", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await harness.session.startTurn({ text: "second", attachments: [] });
    await harness.tap.waitForTerminals(2);
    await closeAndDrain(harness);

    expect(readFileSync(join(harness.cwd, "a.txt"), "utf8")).toBe("two\n");
    const kinds = harness.tap.events.flatMap((event) =>
      event.type === "item.updated" &&
      event.item.type === "file_change" &&
      event.item.status === "completed"
        ? event.item.changes.map((change) => change.kind)
        : [],
    );
    expect(kinds).toEqual(["add", "modify"]);
    expect(sessionContractViolations(harness.tap.events, { turns: 2 })).toEqual([]);
  });

  it.each([
    ["a relative path that climbs out of the workspace", `../${ESCAPE_NAME}`],
    ["an absolute path outside the workspace", join(tmpdir(), ABSOLUTE_NAME)],
  ])("refuses %s", async (_label, path) => {
    const harness = await openHarness({
      mode: "auto",
      adapter: { scenarios: [writeScenario("escape", path, "escaped\n")] },
    });
    await harness.session.startTurn({ text: "escape", attachments: [] });
    await harness.tap.waitForTerminals(1);
    await closeAndDrain(harness);

    const items = latestItems(harness.tap.events);
    expect(items.find((item) => item.type === "file_change")).toMatchObject({
      status: "failed",
      changes: [],
    });
    expect(items.find((item) => item.type === "notice")).toMatchObject({ level: "warning" });
    expect(existsSync(join(dirname(harness.cwd), ESCAPE_NAME))).toBe(false);
    expect(existsSync(join(tmpdir(), ABSOLUTE_NAME))).toBe(false);
    expect(sessionContractViolations(harness.tap.events, { turns: 1 })).toEqual([]);
  });
});
