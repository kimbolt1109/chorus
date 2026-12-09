import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createPathOps } from "./folderPaths.js";

describe("windows paths", () => {
  const ops = createPathOps("win32");
  const home = "C:\\Users\\me";

  it("turns slashes and trailing slashes into one spelling", () => {
    expect(ops.resolveInput("C:/Users/me/code/", home)).toBe("C:\\Users\\me\\code");
    expect(ops.resolveInput("C:\\Users\\\\me\\code\\\\", home)).toBe("C:\\Users\\me\\code");
  });

  it("keeps a drive root with its backslash", () => {
    expect(ops.resolveInput("C:\\", home)).toBe("C:\\");
    expect(ops.resolveInput("d:/", home)).toBe("d:\\");
  });

  it("reads a drive with no folder as the top of that drive", () => {
    expect(ops.resolveInput("C:", home)).toBe("C:\\");
    expect(ops.resolveInput("D:code", home)).toBe("D:\\code");
  });

  it("expands ~ to the home folder", () => {
    expect(ops.resolveInput("~", home)).toBe(home);
    expect(ops.resolveInput("~/code", home)).toBe("C:\\Users\\me\\code");
    expect(ops.resolveInput("~\\code\\", home)).toBe("C:\\Users\\me\\code");
  });

  it("strips quotes pasted around a path", () => {
    expect(ops.resolveInput('"C:\\Side projects"', home)).toBe("C:\\Side projects");
  });

  it("keeps Korean folder names intact", () => {
    expect(ops.resolveInput("C:\\Users\\me\\OneDrive\\바탕 화면\\", home)).toBe(
      "C:\\Users\\me\\OneDrive\\바탕 화면",
    );
  });

  it("accepts UNC paths and treats the share as the root", () => {
    expect(ops.resolveInput("\\\\nas\\team\\code\\", home)).toBe("\\\\nas\\team\\code");
    expect(ops.isRoot("\\\\nas\\team\\")).toBe(true);
    expect(ops.parent("\\\\nas\\team\\code")).toBe("\\\\nas\\team\\");
    expect(ops.parent("\\\\nas\\team\\")).toBeNull();
  });

  it("refuses a relative path and an empty one", () => {
    expect(() => ops.resolveInput("code\\app", home)).toThrow(ValidationError);
    expect(() => ops.resolveInput("   ", home)).toThrow(ValidationError);
  });

  it("finds the parent and the name of a folder", () => {
    expect(ops.parent("C:\\Users\\me")).toBe("C:\\Users");
    expect(ops.parent("C:\\Users")).toBe("C:\\");
    expect(ops.parent("C:\\")).toBeNull();
    expect(ops.base("C:\\Users\\me")).toBe("me");
    expect(ops.base("C:\\")).toBe("C:");
  });

  it("compares two spellings of one folder as equal", () => {
    expect(ops.key("C:\\Side projects\\t3")).toBe(ops.key("c:/side projects/T3/"));
    expect(ops.key("C:\\a")).not.toBe(ops.key("C:\\b"));
  });

  it("joins without doubling the separator after a root", () => {
    expect(ops.join("C:\\", "code")).toBe("C:\\code");
    expect(ops.join("C:\\Users", "me")).toBe("C:\\Users\\me");
  });
});

describe("posix paths", () => {
  const ops = createPathOps("posix");
  const home = "/home/me";

  it("normalises slashes and expands ~", () => {
    expect(ops.resolveInput("/home//me/code/", home)).toBe("/home/me/code");
    expect(ops.resolveInput("~/code", home)).toBe("/home/me/code");
    expect(ops.resolveInput("/", home)).toBe("/");
  });

  it("refuses a relative path", () => {
    expect(() => ops.resolveInput("code/app", home)).toThrow(ValidationError);
  });

  it("is case sensitive and has a single root", () => {
    expect(ops.key("/home/Me")).not.toBe(ops.key("/home/me"));
    expect(ops.parent("/home")).toBe("/");
    expect(ops.parent("/")).toBeNull();
  });
});
