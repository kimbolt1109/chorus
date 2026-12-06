import { describe, expect, it } from "vitest";

import { branchNameFor } from "./branchNames.js";

describe("branchNameFor", () => {
  it("builds chorus/<kind>/<slug>-<suffix>", () => {
    expect(branchNameFor("thread", "fix-login", "a1b2")).toBe("chorus/thread/fix-login-a1b2");
    expect(branchNameFor("team", "release", "x9")).toBe("chorus/team/release-x9");
    expect(branchNameFor("task", "t1", "r7")).toBe("chorus/task/t1-r7");
  });

  it("lower-cases the slug and collapses characters outside [a-z0-9-] to one dash", () => {
    expect(branchNameFor("thread", "Fix  the LOGIN_bug!!", "ab")).toBe(
      "chorus/thread/fix-the-login-bug-ab",
    );
  });

  it("collapses repeated dashes and trims dashes at both ends of the slug", () => {
    expect(branchNameFor("task", "--a---b--", "s")).toBe("chorus/task/a-b-s");
  });

  it("falls back to a placeholder slug when nothing usable is left", () => {
    expect(branchNameFor("thread", "???", "ab")).toBe("chorus/thread/work-ab");
    expect(branchNameFor("thread", "", "ab")).toBe("chorus/thread/work-ab");
  });

  it("drops the dash when the suffix has no usable characters", () => {
    expect(branchNameFor("task", "build", "")).toBe("chorus/task/build");
    expect(branchNameFor("task", "build", "!!")).toBe("chorus/task/build");
  });

  it("sanitizes the suffix like the slug", () => {
    expect(branchNameFor("task", "build", "Run/42")).toBe("chorus/task/build-run-42");
  });

  it("never exceeds 60 characters and shortens the slug before the suffix", () => {
    const name = branchNameFor("thread", "a".repeat(200), "suffix01");
    expect(name.length).toBeLessThanOrEqual(60);
    expect(name.endsWith("-suffix01")).toBe(true);
  });

  it("does not leave a trailing dash where the slug was cut", () => {
    const slug = `${"a".repeat(42)}-${"b".repeat(20)}`;
    const name = branchNameFor("thread", slug, "id");
    expect(name).toBe(`chorus/thread/${"a".repeat(42)}-id`);
    expect(name.length).toBeLessThanOrEqual(60);
  });

  it("keeps a full UUID suffix whole and shortens the slug to the room left", () => {
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    const name = branchNameFor("thread", "Implement the new login flow", uuid);
    expect(name).toBe(`chorus/thread/implement-${uuid}`);
    expect(name).toHaveLength(60);
  });

  it("keeps a full UUID suffix whole for every kind and any slug", () => {
    const uuid = "123E4567-E89B-12D3-A456-426614174000";
    for (const kind of ["thread", "team", "task"] as const) {
      for (const slug of ["", "x", "a".repeat(200), "Fix the login bug"]) {
        const name = branchNameFor(kind, slug, uuid);
        expect(name.endsWith(`-${uuid.toLowerCase()}`)).toBe(true);
        expect(name.length).toBeLessThanOrEqual(60);
      }
    }
  });

  it("cuts an oversized suffix only as far as the limit needs, leaving the slug 4 characters", () => {
    const thread = branchNameFor("thread", "topic", "z".repeat(100));
    expect(thread).toBe(`chorus/thread/topi-${"z".repeat(41)}`);
    expect(thread).toHaveLength(60);
    const task = branchNameFor("task", "topic", "z".repeat(100));
    expect(task).toBe(`chorus/task/topi-${"z".repeat(43)}`);
    expect(task).toHaveLength(60);
  });

  it("keeps the placeholder slug when a long suffix leaves no room for the slug", () => {
    const name = branchNameFor("thread", "???", "z".repeat(100));
    expect(name).toBe(`chorus/thread/work-${"z".repeat(41)}`);
    expect(name).toHaveLength(60);
  });

  it("does not let leading punctuation steal room from the slug or suffix", () => {
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    expect(branchNameFor("thread", "  Implement the flow", `---${uuid}`)).toBe(
      `chorus/thread/implement-${uuid}`,
    );
    expect(branchNameFor("thread", "topic", `-${"z".repeat(41)}`)).toBe(
      `chorus/thread/topi-${"z".repeat(41)}`,
    );
  });

  it("only produces characters git accepts in a branch name", () => {
    const name = branchNameFor("team", "ünï/cødé..lock~^:?*[", "..lock");
    expect(name).toMatch(/^chorus\/team\/[a-z0-9]+(-[a-z0-9]+)*$/);
  });
});
