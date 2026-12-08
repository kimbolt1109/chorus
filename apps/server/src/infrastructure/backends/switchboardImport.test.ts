import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FileSwitchboardSource } from "./switchboardImport.js";

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "chorus-switchboard-import-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function writeState(content: string): Promise<void> {
  await mkdir(join(home, ".switchboard"), { recursive: true });
  await writeFile(join(home, ".switchboard", "state.json"), content, "utf8");
}

const PROFILE = {
  id: "prof-1",
  cliId: "claude",
  name: "Example Gateway",
  baseUrl: "https://gateway.example.test",
  modelName: "example-model",
  authToken: "synthetic-switchboard-token",
  maxContextLength: 200000,
  claudeAuthMode: "auth_token",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

describe("FileSwitchboardSource", () => {
  it("returns null when Switchboard has never saved anything", async () => {
    expect(await new FileSwitchboardSource(home).read()).toBeNull();
  });

  it("reads profiles, selections and the saved official settings", async () => {
    await writeState(
      JSON.stringify({
        version: 1,
        selections: {
          claude: { mode: "custom", profileId: "prof-1", updatedAt: "2026-12-02T00:00:00.000Z" },
          codex: { mode: "official", profileId: null, updatedAt: "2026-12-02T00:00:00.000Z" },
        },
        profiles: [PROFILE],
        officialSnapshots: { claudeModel: "official-model", codexModel: null },
      }),
    );

    const exported = await new FileSwitchboardSource(home).read();

    expect(exported?.profiles).toEqual([PROFILE]);
    expect(exported?.malformed).toBe(0);
    expect(exported?.selections).toEqual({
      claude: { mode: "custom", profileId: "prof-1" },
      codex: { mode: "official", profileId: null },
    });
    expect(exported?.officialSnapshots).toEqual({
      claudeModel: "official-model",
      codexModel: null,
    });
  });

  it("counts entries that are not objects and ignores selections it cannot read", async () => {
    await writeState(
      JSON.stringify({
        selections: { claude: { mode: "sideways", profileId: 4 }, qwen: "custom" },
        profiles: [PROFILE, "not an object", 7, null, ["array"]],
        officialSnapshots: { claudeModel: 12, qwenModel: "q" },
      }),
    );

    const exported = await new FileSwitchboardSource(home).read();

    expect(exported?.profiles).toEqual([PROFILE]);
    expect(exported?.malformed).toBe(4);
    expect(exported?.selections).toEqual({});
    expect(exported?.officialSnapshots).toEqual({ qwenModel: "q" });
  });

  it("reads a file that starts with a byte-order mark", async () => {
    await writeState(`${BYTE_ORDER_MARK}${JSON.stringify({ profiles: [PROFILE] })}`);

    expect((await new FileSwitchboardSource(home).read())?.profiles).toEqual([PROFILE]);
  });

  it("treats a file without profiles as empty", async () => {
    await writeState("{}");

    expect(await new FileSwitchboardSource(home).read()).toEqual({
      profiles: [],
      malformed: 0,
      selections: {},
      officialSnapshots: {},
    });
  });

  it("rejects text that is not JSON without echoing it", async () => {
    await writeState(`{ "profiles": [ { "authToken": "synthetic-leaky-token" `);

    const failure = await new FileSwitchboardSource(home).read().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(JSON.stringify(failure)).not.toContain("synthetic-leaky-token");
    expect((failure as Error).message).not.toContain("synthetic-leaky-token");
    expect((failure as Error).cause).toBeUndefined();
  });

  it("rejects a file whose root is not an object", async () => {
    await writeState("[1, 2]");

    await expect(new FileSwitchboardSource(home).read()).rejects.toThrow(/does not hold an object/);
  });
});
