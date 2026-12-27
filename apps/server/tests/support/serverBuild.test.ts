import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { createTempDir, removeTempDirs } from "./gitRepo.js";
import { changedSinceBuild } from "./serverBuild.js";

afterEach(() => {
  removeTempDirs();
});

it("names the sources that differ from what the bundle was built from", () => {
  const root = createTempDir();
  for (const name of ["src", "dist"]) mkdirSync(join(root, name));
  const names = ["same", "edited", "removed"];
  for (const name of names) writeFileSync(join(root, "src", `${name}.ts`), "before");
  const map = join(root, "dist", "index.js.map");
  const sources = names.map((name) => `../src/${name}.ts`);
  writeFileSync(map, JSON.stringify({ sources, sourcesContent: names.map(() => "before") }));
  expect(changedSinceBuild(map)).toEqual([]);

  writeFileSync(join(root, "src", "edited.ts"), "after");
  rmSync(join(root, "src", "removed.ts"));
  expect(changedSinceBuild(map)).toEqual(["../src/edited.ts", "../src/removed.ts"]);
});
