import { expect, it } from "vitest";

import { relativeToFolder } from "./relativePath.js";

it.each([
  ["C:\\lab\\src\\a.ts", "C:\\lab", "src\\a.ts"],
  ["c:/lab/src/a.ts", "C:\\lab\\", "src\\a.ts"],
  ["/home/me/src/a.ts", "/home/me", "src/a.ts"],
  ["C:\\lab", "C:\\lab\\", ""],
  ["C:\\labs\\a.ts", "C:\\lab", "C:\\labs\\a.ts"],
  ["C:\\other\\a.ts", "C:\\lab", "C:\\other\\a.ts"],
  ["D:\\lab\\a.ts", "C:\\lab", "D:\\lab\\a.ts"],
  ["src/a.ts", "C:\\lab", "src/a.ts"],
  ["C:\\lab\\a.ts", undefined, "C:\\lab\\a.ts"],
])("shows %s seen from %s as %s", (path, folder, expected) => {
  expect(relativeToFolder(path, folder)).toBe(expected);
});
