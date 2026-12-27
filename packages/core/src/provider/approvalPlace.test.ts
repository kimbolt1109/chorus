import { describe, expect, it } from "vitest";

import { isUnder, needsDeliberateApproval, pathFrom, runsOutside } from "./approvalPlace.js";

const ROOT = "C:\\work\\ledger";

describe("pathFrom", () => {
  it.each([
    [ROOT, "src\\a.ts", "C:/work/ledger/src/a.ts"],
    [ROOT, "..\\other", "C:/work/other"],
    [ROOT, "..\\..\\..\\..\\x", "C:/x"],
    [ROOT, "D:\\x\\.\\y\\..\\z\\", "D:/x/z"],
    [ROOT, "\\\\server\\share\\a", "//server/share/a"],
    ["/home/me/ledger", "/tmp/../etc", "/etc"],
    ["/home/me/ledger", "./a//b", "/home/me/ledger/a/b"],
    ["", "../a", "/a"],
  ])("reads from %s the path %s", (folder, path, full) => {
    expect(pathFrom(folder, path)).toBe(full);
  });
});

describe("isUnder", () => {
  it.each([ROOT, "c:/WORK/ledger/", "C:\\work\\ledger\\src", "C:\\work\\x\\..\\ledger\\a"])(
    "finds %s in the project",
    (path) => expect(isUnder(path, ROOT)).toBe(true),
  );

  it.each(["C:\\work", "C:\\work\\ledger-2", "C:\\work\\ledger\\..\\other", "D:\\work\\ledger"])(
    "finds %s outside it",
    (path) => expect(isUnder(path, ROOT)).toBe(false),
  );

  it("tells case apart where folders do, and takes a whole drive as a root", () => {
    expect(isUnder("/Work/a", "/work")).toBe(false);
    expect(isUnder("/work/a", "/work/")).toBe(true);
    expect(isUnder("D:\\a", "D:\\")).toBe(true);
    expect(isUnder("/a", "/")).toBe(true);
  });
});

describe("needsDeliberateApproval", () => {
  it("holds for a folder outside the project and for leaving the sandbox, not for the rest", () => {
    expect(needsDeliberateApproval({ cwd: "C:\\other" }, ROOT)).toBe(true);
    expect(needsDeliberateApproval({ leavesSandbox: true }, ROOT)).toBe(true);
    expect(needsDeliberateApproval({ cwd: "C:\\work\\ledger\\apps" }, ROOT)).toBe(false);
    expect(needsDeliberateApproval({}, ROOT)).toBe(false);
  });

  it("does not guess about a folder when the project's is unknown", () => {
    expect(runsOutside({ cwd: "C:\\other" }, null)).toBe(false);
  });
});
