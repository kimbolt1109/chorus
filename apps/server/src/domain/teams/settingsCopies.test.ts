import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createTempDir, removeTempDirs, repoAt } from "@tests/support/gitRepo.js";

import { copySettings, putSettingsBack } from "./settingsCopies.js";

afterEach(removeTempDirs);

const LOCAL = ".claude/settings.local.json";

function folder() {
  const files = repoAt(createTempDir());
  files.write(".env", "A=1\n");
  files.write(LOCAL, "{}\n");
  return files;
}

describe("settings files that are put back", () => {
  it("are as they were, whether they were rewritten, deleted or became a folder", async () => {
    const files = folder();
    files.write("opencode.json", "1\n");
    const copies = await copySettings(files.dir, [".env", LOCAL, "opencode.json", "missing.json"]);
    files.write(".env", "A=2\n");
    rmSync(join(files.dir, ".claude"), { recursive: true });
    rmSync(join(files.dir, "opencode.json"));
    mkdirSync(join(files.dir, "opencode.json"));

    await putSettingsBack(files.dir, copies);

    expect(files.read(".env")).toBe("A=1\n");
    expect(files.read(LOCAL)).toBe("{}\n");
    expect(files.read("opencode.json")).toBe("1\n");
    expect(existsSync(join(files.dir, "missing.json"))).toBe(false);
  });

  it.runIf(process.platform === "win32")("never write behind a link that came since", async () => {
    const files = folder();
    const owners = repoAt(createTempDir());
    owners.write("settings.local.json", "the owner's\n");
    const copies = await copySettings(files.dir, [LOCAL]);
    rmSync(join(files.dir, ".claude"), { recursive: true });
    symlinkSync(owners.dir, join(files.dir, ".claude"), "junction");

    await expect(putSettingsBack(files.dir, copies)).rejects.toThrow("behind a link");

    expect(owners.read("settings.local.json")).toBe("the owner's\n");
  });
});
