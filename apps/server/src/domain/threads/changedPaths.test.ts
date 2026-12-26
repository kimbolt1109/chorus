import { describe, expect, it } from "vitest";

import { changedPaths } from "./changedPaths.js";

const line = (paths: string[], folder: string | null = null, room = 1_000) =>
  changedPaths(paths, folder, room)?.replace("Changed files, newest first: ", "") ?? null;

describe("the line of changed files", () => {
  it("names each folder once, in the order of its newest file", () => {
    expect(line(["src/b/new.ts", "src/a/x.ts", "src/b/old.ts", "README.md", "src/a/x.ts"])).toBe(
      "src/b/{new.ts, old.ts}; src/a/x.ts; README.md",
    );
  });

  it("gives paths from the thread's folder on, however the CLI wrote them", () => {
    const paths = ["c:\\work\\Demo\\src\\a.ts", "C:/work/demo/src/b.ts", "./src/c.ts", "D:/x/y.ts"];
    expect(line(paths, "C:\\work\\demo")).toBe("src/{a.ts, b.ts, c.ts}; D:/x/y.ts");
    expect(line(["/home/me/demo2/a.ts", "/home/me/demo/b.ts"], "/home/me/demo")).toBe(
      "/home/me/demo2/a.ts; b.ts",
    );
  });

  it("stays within its room, keeps the newest and counts the rest", () => {
    const paths = Array.from({ length: 200 }, (_, n) => `src/mod${n % 7}/file-${n}.ts`);
    for (const room of [80, 200, 500, 900]) {
      const text = changedPaths(paths, null, room)!;
      expect(text.length).toBeLessThanOrEqual(room);
      const [, rest = "0"] = /and (\d+) more$/.exec(text) ?? [];
      expect((text.match(/file-\d+/g) ?? []).length + Number(rest)).toBe(200);
      expect(text).toContain("file-0.ts");
    }
  });

  it("is left out when there is nothing to name", () => {
    expect(line([])).toBeNull();
    expect(changedPaths(["src/a-file-that-does-not-fit.ts"], null, 40)).toBeNull();
  });
});
