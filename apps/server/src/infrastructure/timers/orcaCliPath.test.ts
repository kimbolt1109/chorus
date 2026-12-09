import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveOrcaCliPath } from "./orcaCliPath.js";

const LOCAL = join("C:", "Users", "tester", "AppData", "Local");
const INSTALL_DIR = join(LOCAL, "Programs", "orca", "resources", "bin");

describe("resolveOrcaCliPath", () => {
  it("lets APP_ORCA_CLI_PATH win over everything else", () => {
    const path = resolveOrcaCliPath(
      { APP_ORCA_CLI_PATH: "  D:/tools/orca.exe ", LOCALAPPDATA: LOCAL },
      () => true,
    );

    expect(path).toBe("D:/tools/orca.exe");
  });

  it("prefers orca.exe over orca.cmd in the per-user install", () => {
    const present = new Set([join(INSTALL_DIR, "orca.cmd"), join(INSTALL_DIR, "orca.exe")]);

    expect(resolveOrcaCliPath({ LOCALAPPDATA: LOCAL }, (p) => present.has(p))).toBe(
      join(INSTALL_DIR, "orca.exe"),
    );
  });

  it("falls back to orca.cmd when that is all the install has", () => {
    const present = new Set([join(INSTALL_DIR, "orca.cmd")]);

    expect(resolveOrcaCliPath({ LOCALAPPDATA: LOCAL }, (p) => present.has(p))).toBe(
      join(INSTALL_DIR, "orca.cmd"),
    );
  });

  it("uses the bare name when nothing is installed or the folder is unknown", () => {
    expect(resolveOrcaCliPath({ LOCALAPPDATA: LOCAL }, () => false)).toBe("orca");
    expect(resolveOrcaCliPath({}, () => true)).toBe("orca");
    expect(resolveOrcaCliPath({ APP_ORCA_CLI_PATH: "   " }, () => false)).toBe("orca");
  });
});
