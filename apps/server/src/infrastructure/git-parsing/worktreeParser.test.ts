import { normalize } from "node:path";

import { describe, expect, it } from "vitest";

import { parseWorktreeList } from "./worktreeParser.js";

const A = "a".repeat(40);
const B = "b".repeat(40);

describe("parseWorktreeList", () => {
  it("reads path, branch and head of every worktree", () => {
    const output = [
      "worktree C:/work/my repo",
      `HEAD ${A}`,
      "branch refs/heads/main",
      "",
      "worktree C:/work/wt",
      `HEAD ${B}`,
      "branch refs/heads/chorus/task/x-1",
      "",
      "",
    ].join("\0");
    expect(parseWorktreeList(output)).toEqual([
      { path: normalize("C:/work/my repo"), branch: "main", head: A },
      { path: normalize("C:/work/wt"), branch: "chorus/task/x-1", head: B },
    ]);
  });

  it("reports a detached worktree without a branch", () => {
    const output = ["worktree /srv/detached", `HEAD ${A}`, "detached", "", ""].join("\0");
    expect(parseWorktreeList(output)).toEqual([
      { path: normalize("/srv/detached"), branch: null, head: A },
    ]);
  });

  it("marks a locked worktree, with a reason or without", () => {
    const output = [
      `worktree /srv/kept\0HEAD ${A}\0branch refs/heads/a\0locked it holds work\0`,
      `worktree /srv/plain\0HEAD ${B}\0branch refs/heads/b\0locked\0`,
    ].join("\0");
    expect(parseWorktreeList(output)).toEqual([
      { path: normalize("/srv/kept"), branch: "a", head: A, locked: true },
      { path: normalize("/srv/plain"), branch: "b", head: B, locked: true },
    ]);
  });

  it("tells a worktree that git never finished making from one that somebody locked", () => {
    const output = [
      `worktree /srv/half\0HEAD ${A}\0branch refs/heads/a\0locked initializing\0`,
      `worktree /srv/kept\0HEAD ${B}\0branch refs/heads/b\0locked initializing it by hand\0`,
    ].join("\0");
    expect(parseWorktreeList(output)).toEqual([
      { path: normalize("/srv/half"), branch: "a", head: A, halfMade: true },
      { path: normalize("/srv/kept"), branch: "b", head: B, locked: true },
    ]);
  });

  it("marks a worktree whose folder is gone", () => {
    const reason = "prunable gitdir file points to non-existent location";
    const output = `worktree /srv/gone\0HEAD ${A}\0branch refs/heads/a\0${reason}\0\0`;
    expect(parseWorktreeList(output)).toEqual([
      { path: normalize("/srv/gone"), branch: "a", head: A, missing: true },
    ]);
  });

  it("returns nothing for empty output", () => {
    expect(parseWorktreeList("")).toEqual([]);
  });
});
