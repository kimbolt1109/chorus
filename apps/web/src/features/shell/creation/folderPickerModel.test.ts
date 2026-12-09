import { describe, expect, it } from "vitest";

import {
  breadcrumbs,
  commonStart,
  folderNameOf,
  isAddedFolder,
  isPathLike,
  pathKey,
  pickerMode,
  separatorOf,
  splitTypedPath,
  typedFolder,
} from "./folderPickerModel";

describe("what the text means", () => {
  it("treats separators, drive colons and ~ as a path", () => {
    expect(isPathLike("C:\\code")).toBe(true);
    expect(isPathLike("/home/me")).toBe(true);
    expect(isPathLike("D:")).toBe(true);
    expect(isPathLike("~")).toBe(true);
    expect(isPathLike("side proj")).toBe(false);
    expect(isPathLike("프로젝트")).toBe(false);
  });

  it("picks places for empty, search for a word and completion for a path", () => {
    expect(pickerMode("   ")).toBe("places");
    expect(pickerMode("side")).toBe("search");
    expect(pickerMode("C:\\si")).toBe("complete");
    expect(pickerMode("~/co")).toBe("complete");
  });

  it("splits a typed path into the folder to list and the start of a name", () => {
    expect(splitTypedPath("C:\\Side projects\\re")).toEqual({
      dir: "C:\\Side projects\\",
      prefix: "re",
    });
    expect(splitTypedPath("C:\\Side projects\\")).toEqual({
      dir: "C:\\Side projects\\",
      prefix: "",
    });
    expect(splitTypedPath("~/co")).toEqual({ dir: "~/", prefix: "co" });
    expect(splitTypedPath("~")).toEqual({ dir: "~", prefix: "" });
    expect(splitTypedPath("C:")).toEqual({ dir: "C:", prefix: "" });
    expect(splitTypedPath("\\\\nas\\team\\co")).toEqual({ dir: "\\\\nas\\team\\", prefix: "co" });
  });

  it("names the folder a typed path points at, without trailing slashes", () => {
    expect(typedFolder("C:\\code\\app\\")).toBe("C:\\code\\app");
    expect(typedFolder("  /home/me/app//  ")).toBe("/home/me/app");
    expect(typedFolder("C:")).toBe("C:\\");
    expect(typedFolder("C:\\")).toBe("C:\\");
    expect(typedFolder("/")).toBe("/");
    expect(typedFolder("~/code")).toBe("~/code");
    expect(typedFolder("side")).toBeNull();
    expect(typedFolder("")).toBeNull();
  });

  it("takes the folder's name for the project", () => {
    expect(folderNameOf("C:\\Side projects\\recipe-box")).toBe("recipe-box");
    expect(folderNameOf("/home/me/app")).toBe("app");
    expect(folderNameOf("C:\\")).toBe("");
    expect(folderNameOf("")).toBe("");
    expect(folderNameOf("C:\\Users\\me\\OneDrive\\바탕 화면")).toBe("바탕 화면");
  });

  it("finds the separator a path uses", () => {
    expect(separatorOf("C:\\a")).toBe("\\");
    expect(separatorOf("/a/b")).toBe("/");
  });
});

describe("commonStart", () => {
  it("adds what every folder shares, ignoring case", () => {
    expect(commonStart("w", ["wiki-notes", "Wiki-tools"])).toBe("wiki-");
  });

  it("completes a single folder in full", () => {
    expect(commonStart("ph", ["photo-sorter"])).toBe("photo-sorter");
  });

  it("adds nothing when the folders differ right after what is typed", () => {
    expect(commonStart("s", ["sandbox", "scratch"])).toBeNull();
    expect(commonStart("", [])).toBeNull();
  });
});

describe("breadcrumbs", () => {
  it("splits a Windows path from its drive", () => {
    expect(breadcrumbs("C:\\Users\\me")).toEqual([
      { label: "C:", path: "C:\\" },
      { label: "Users", path: "C:\\Users" },
      { label: "me", path: "C:\\Users\\me" },
    ]);
  });

  it("keeps a drive root as one segment", () => {
    expect(breadcrumbs("D:\\")).toEqual([{ label: "D:", path: "D:\\" }]);
  });

  it("starts a UNC path at its share", () => {
    expect(breadcrumbs("\\\\nas\\team\\code")).toEqual([
      { label: "\\\\nas\\team", path: "\\\\nas\\team\\" },
      { label: "code", path: "\\\\nas\\team\\code" },
    ]);
  });

  it("starts a posix path at /", () => {
    expect(breadcrumbs("/home/me")).toEqual([
      { label: "/", path: "/" },
      { label: "home", path: "/home" },
      { label: "me", path: "/home/me" },
    ]);
  });
});

describe("recognising a project that was already added", () => {
  const projects = [{ path: "C:/work/chorus" }, { path: "/srv/app" }];

  it("matches however the path is spelled on Windows", () => {
    expect(pathKey("C:\\work\\chorus\\")).toBe(pathKey("c:/WORK/chorus"));
    expect(isAddedFolder("C:\\work\\chorus", projects)).toBe(true);
    expect(isAddedFolder("c:/work/chorus/", projects)).toBe(true);
  });

  it("is case sensitive away from drive letters, like the server", () => {
    expect(isAddedFolder("/srv/app", projects)).toBe(true);
    expect(isAddedFolder("/srv/App", projects)).toBe(false);
  });

  it("does not match a different folder", () => {
    expect(isAddedFolder("C:\\work\\ledgerline", projects)).toBe(false);
  });
});
