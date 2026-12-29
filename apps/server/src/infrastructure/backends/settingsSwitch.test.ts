import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { switchSettingsFile } from "./settingsSwitch.js";

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "chorus-settings-switch-"));
  file = join(dir, "settings.txt");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The file holds "<model>|<other text>"; a switch replaces the model only. */
function toBackend(raw: string | null) {
  const [model = "", other = ""] = (raw ?? "").split("|");
  return { content: `backend|${other}`, captured: { claudeModel: model } };
}

describe("switchSettingsFile", () => {
  it("keeps the replaced values before the file changes", async () => {
    await writeFile(file, "own|rest");
    const seen: string[] = [];

    await switchSettingsFile(file, toBackend, async (captured) => {
      seen.push(`${captured.claudeModel} while ${await readFile(file, "utf8")}`);
    });

    expect(seen).toEqual(["own while own|rest"]);
    expect(await readFile(file, "utf8")).toBe("backend|rest");
  });

  it("does not lose an edit made while the values were being kept", async () => {
    await writeFile(file, "own|rest");
    const kept: unknown[] = [];

    await switchSettingsFile(file, toBackend, async (captured) => {
      kept.push(captured.claudeModel);
      if (kept.length === 1) await writeFile(file, "newer|edited");
    });

    expect(kept).toEqual(["own", "newer"]);
    expect(await readFile(file, "utf8")).toBe("backend|edited");
  });

  it("leaves the file alone when the values cannot be kept", async () => {
    await writeFile(file, "own|rest");

    await expect(
      switchSettingsFile(file, toBackend, () => Promise.reject(new Error("locked"))),
    ).rejects.toThrow("locked");

    expect(await readFile(file, "utf8")).toBe("own|rest");
  });
});
