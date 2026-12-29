import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InvitationFile } from "./invitationFile.js";

const record = vi.hoisted(() => ({ steps: [] as unknown[], icaclsFails: false }));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFileSync: (program: string, args: string[]) => {
    record.steps.push({ program, args });
    if (record.icaclsFails) throw new Error("Access is denied.");
  },
}));

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const write: typeof real.writeFileSync = (path, data, options) => {
    record.steps.push({ wrote: data, options });
    real.writeFileSync(path, data, options);
  };
  return { ...real, writeFileSync: write };
});

const invitation = { port: 50123, pid: 77, key: "k".repeat(43) };
const EMPTY_FOR_OWNER = { wrote: "", options: { flag: "wx", mode: 0o600 } };
const WITH_KEY = { wrote: JSON.stringify(invitation), options: undefined };

describe("InvitationFile", () => {
  let folder = "";
  let path = "";

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "uriel-invitation-"));
    path = join(folder, "terminal-join.json");
    writeFileSync(path, "left by a server that crashed");
    record.steps = [];
    record.icaclsFails = false;
  });

  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it("closes the file to everybody else on Windows before the key goes in", () => {
    new InvitationFile(path, "win32").write(invitation);
    expect(record.steps).toEqual([
      EMPTY_FOR_OWNER,
      {
        program: "C:\\Windows\\System32\\icacls.exe",
        args: [path, "/inheritance:r", "/grant:r", "*S-1-3-4:F"],
      },
      WITH_KEY,
    ]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(invitation);
  });

  it("writes no key into a file that Windows does not close to others", () => {
    record.icaclsFails = true;
    expect(() => new InvitationFile(path, "win32").write(invitation)).toThrow(
      "Uriel could not write a key that only you can read",
    );
    expect(record.steps).not.toContainEqual(WITH_KEY);
    expect(readFileSync(path, "utf8")).toBe("");
  });

  it("makes the file for its owner alone elsewhere, before the key goes in", () => {
    new InvitationFile(path, "linux").write(invitation);
    expect(record.steps).toEqual([EMPTY_FOR_OWNER, WITH_KEY]);
    // Windows has no such modes to look at.
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("removes the file, also when there is none", () => {
    const file = new InvitationFile(path);
    file.remove();
    expect(existsSync(path)).toBe(false);
    expect(() => file.remove()).not.toThrow();
  });
});
