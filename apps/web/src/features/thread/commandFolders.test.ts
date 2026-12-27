import { describe, expect, it } from "vitest";

import { folderGoneTo, namedFolders } from "./commandFolders";

describe("folderGoneTo", () => {
  it.each([
    ["cd", ["src"], "src"],
    ["cd", ["/d", "D:\\x"], "D:\\x"],
    ["set-location", ["-Path", "src"], "src"],
    ["pushd", ["src"], "src"],
    ["cd", [], "~"],
    ["cd", ["-"], "-"],
    ["popd", [], "-"],
    ["ls", ["src"], undefined],
  ])("reads where %s %j goes", (program, args, folder) => {
    expect(folderGoneTo(program, args)).toBe(folder);
  });
});

describe("namedFolders", () => {
  it.each([
    ["git", "-C a -c x=y -C b status -C HEAD", ["a", "b"], "status -C HEAD"],
    ["git", "--no-pager -C a log", ["a"], "log"],
    ["env", "-i -u HOME A=1 -C a tool -C x", ["a"], "tool -C x"],
    ["env", "--chdir=a -- tool x", ["a"], "tool x"],
    ["make", "-j4 -C a all", ["a"], "-j4 all"],
    ["make", "-Ca --directory=b --directory c", ["a", "b", "c"], ""],
    ["npm", "run build --prefix a -- --prefix b", ["a"], "run build -- --prefix b"],
    ["pnpm", "--dir a publish", ["a"], "publish"],
    ["yarn", "--cwd a build", ["a"], "build"],
    ["npm", "test --prefix", [], "test"],
    ["ls", "-C a", [], "-C a"],
    ["constructor", "-C a", [], "-C a"],
  ])("finds the folders that %s %s runs in", (program, line, folders, rest) => {
    expect(namedFolders(program, line.split(" "))).toEqual({
      folders,
      rest: rest.split(" ").filter(Boolean),
    });
  });
});
