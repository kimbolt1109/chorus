import { FolderSearchResultSchema } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { MemoryFolderFs, type MemoryFolderFsOptions } from "@tests/support/memoryFolderFs.js";

import type { SearchLimits } from "./folderContext.js";
import { FolderService } from "./folderService.js";

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const HOME = "C:\\Users\\me";
const CODE = `${HOME}\\code`;
const SIDE = `${HOME}\\Side projects`;

const TREE: MemoryFolderFsOptions = {
  dirs: [
    `${SIDE}\\t3\\.git`,
    `${SIDE}\\Side tools`,
    `${CODE}\\side-kick\\.git`,
    `${CODE}\\web-new\\.git`,
    `${CODE}\\web-new\\src`,
    `${CODE}\\web-old\\.git`,
    `${CODE}\\node_modules\\side-effect`,
    `${CODE}\\a\\b\\c\\deep-four`,
    `${CODE}\\a\\b\\c\\x\\deep-five`,
    `${HOME}\\AppData\\Local\\sidecar`,
    `${HOME}\\.config\\side`,
    `${HOME}\\Documents\\notes\\sideways`,
    "D:\\Sidewalk",
    "D:\\deep\\inner\\Sidewalk2",
  ],
  drives: ["C:\\", "D:\\"],
  mtimes: {
    [`${CODE}\\web-new\\.git`]: NOW - HOUR / 2,
    [`${CODE}\\web-old\\.git`]: NOW - 800 * DAY,
  },
};

function setup(
  options: MemoryFolderFsOptions = TREE,
  extra: { projects?: string[]; limits?: Partial<SearchLimits>; stepMs?: number } = {},
) {
  const clock = { now: NOW };
  const fs = new MemoryFolderFs({
    ...options,
    onRead: () => {
      clock.now += extra.stepMs ?? 0;
    },
  });
  const service = new FolderService({
    fs,
    projectPaths: () => extra.projects ?? [`${SIDE}\\t3`],
    now: () => clock.now,
    limits: extra.limits,
  });
  const names = async (query: string): Promise<string[]> =>
    (await service.search({ query }, "host")).hits.map((hit) => hit.name);
  return { clock, fs, service, names };
}

describe("folders.search ranking", () => {
  it("finds 'Side projects' from 'side proj'", async () => {
    const { service } = setup();
    const result = await service.search({ query: "side proj" }, "host");
    expect(result.hits[0]).toMatchObject({ name: "Side projects", path: SIDE, parent: HOME });
    expect(result.hits.map((hit) => hit.name)).not.toContain("Side tools");
    expect(FolderSearchResultSchema.parse(result)).toEqual(result);
  });

  it("finds a folder through the name of the folder above it", async () => {
    const { service } = setup();
    const result = await service.search({ query: "side t3" }, "host");
    expect(result.hits[0]).toMatchObject({ name: "t3", path: `${SIDE}\\t3` });
  });

  it("ranks the recently used repository above the old one", async () => {
    const { service } = setup();
    const result = await service.search({ query: "web" }, "host");
    expect(result.hits.map((hit) => hit.name)).toEqual(["web-new", "web-old"]);
    expect(result.hits[0]?.isGitRepo).toBe(true);
    expect(result.hits[0]?.score).toBeGreaterThan(result.hits[1]?.score ?? 0);
  });

  it("ranks a repository above a plain folder with the same kind of match", async () => {
    const { names } = setup();
    const found = await names("side");
    expect(found.indexOf("side-kick")).toBeLessThan(found.indexOf("Side tools"));
  });

  it("puts an exact name before a longer name that starts the same", async () => {
    const { names } = setup({ dirs: [`${CODE}\\app-extra\\.git`, `${CODE}\\app\\.git`] });
    expect(await names("app")).toEqual(["app", "app-extra"]);
  });

  it("flags a folder that is already a project and one that is a repository", async () => {
    const { service } = setup();
    const result = await service.search({ query: "t3" }, "host");
    expect(result.hits[0]).toMatchObject({ name: "t3", isProject: true, isGitRepo: true });
  });

  it("obeys the limit", async () => {
    const { service } = setup();
    const result = await service.search({ query: "side", limit: 2 }, "host");
    expect(result.hits).toHaveLength(2);
  });

  it("finds nothing for a query made only of separators", async () => {
    const { service } = setup();
    expect(await service.search({ query: "/" }, "host")).toMatchObject({
      hits: [],
      partial: false,
    });
  });

  it("matches Korean folder names, however the text was composed", async () => {
    const documents = `${HOME}\\OneDrive\\문서`;
    const { names } = setup({
      dirs: [`${documents}\\프로젝트\\앱`],
      known: { documents, oneDrive: [`${HOME}\\OneDrive`] },
    });
    expect(await names("프로젝트")).toEqual(["프로젝트"]);
    expect(await names("프로젝트".normalize("NFD"))).toEqual(["프로젝트"]);
    expect(await names("앱")).toEqual(["앱"]);
  });
});

describe("folders.search scope", () => {
  it("skips build output, caches, system folders and dot folders", async () => {
    const { names } = setup();
    const found = await names("side");
    expect(found).not.toContain("side-effect");
    expect(found).not.toContain("sidecar");
    expect(found.filter((name) => name === "side")).toEqual([]);
    expect(found).toEqual(
      expect.arrayContaining(["Side projects", "Side tools", "side-kick", "sideways", "Sidewalk"]),
    );
  });

  it("looks in dot folders when the query starts with a dot", async () => {
    const { names } = setup();
    expect(await names(".conf")).toEqual([".config"]);
  });

  it("does not look inside a Git repository", async () => {
    const { names, fs } = setup({
      ...TREE,
      dirs: [...(TREE.dirs ?? []), `${CODE}\\web-new\\inner-secret`],
    });
    expect(await names("inner-secret")).toEqual([]);
    expect(await names("web-new")).toEqual(["web-new"]);
    expect(fs.reads).not.toContain(`${CODE}\\web-new\\src`);
  });

  it("goes four levels below a root and no deeper", async () => {
    const { names } = setup();
    expect(await names("deep-four")).toEqual(["deep-four"]);
    expect(await names("deep-five")).toEqual([]);
  });

  it("looks inside a folder on a drive whose name says it holds projects", async () => {
    const { names } = setup(
      { dirs: ["D:\\My Projects\\inner-app", "D:\\Photos\\inner-photo"], drives: ["C:\\", "D:\\"] },
      { projects: [] },
    );
    expect(await names("inner")).toEqual(["inner-app"]);
  });

  it("skips Python distributions and environments", async () => {
    const { names } = setup({
      dirs: [`${HOME}\\anaconda3\\pkgs\\side-pkg`, `${HOME}\\work\\venv\\side-env`],
    });
    expect(await names("side")).toEqual([]);
  });

  it("looks one level into each drive", async () => {
    const { names } = setup();
    expect(await names("sidewalk")).toEqual(["Sidewalk"]);
  });

  it("does not follow links or junctions", async () => {
    const { names } = setup({ ...TREE, links: { [`${CODE}\\sidelink`]: `${CODE}\\side-kick` } });
    expect(await names("sidelink")).toEqual([]);
  });

  it("skips a folder that refuses to be listed and carries on", async () => {
    const { names } = setup({ ...TREE, denied: [`${HOME}\\Documents`] });
    const found = await names("side");
    expect(found).not.toContain("sideways");
    expect(found).toContain("side-kick");
  });

  it("treats a project's parent as a place to look, even outside the usual ones", async () => {
    const { names } = setup(
      { dirs: ["E:\\clients\\acme\\portal", "E:\\clients\\acme\\site"], drives: ["C:\\", "E:\\"] },
      { projects: ["E:\\clients\\acme\\portal"] },
    );
    expect(await names("site")).toEqual(["site"]);
  });

  it("works on a posix machine", async () => {
    const { names } = setup(
      { flavor: "posix", dirs: ["/home/me/code/app/.git", "/home/me/code/App2"] },
      { projects: [] },
    );
    expect(await names("app")).toEqual(["app", "App2"]);
  });
});

describe("folders.search budget and cache", () => {
  it("stops at the folder budget and says the result is partial", async () => {
    const { service } = setup(TREE, { limits: { maxReads: 3 } });
    const result = await service.search({ query: "side" }, "host");
    expect(result.partial).toBe(true);
  });

  it("stops at the time budget and says the result is partial", async () => {
    const { service, fs } = setup(TREE, { limits: { maxMs: 1200 }, stepMs: 500 });
    const result = await service.search({ query: "side" }, "host");
    expect(result.partial).toBe(true);
    expect(result.tookMs).toBeGreaterThanOrEqual(1200);
    expect(fs.reads.length).toBeLessThan(15);
  });

  it("is not partial when every root was covered", async () => {
    const { service } = setup();
    expect((await service.search({ query: "side" }, "host")).partial).toBe(false);
  });

  it("reads each folder once for a whole run of keystrokes", async () => {
    const { service, fs } = setup();
    await service.search({ query: "s" }, "host");
    const after = fs.reads.length;
    expect(after).toBeGreaterThan(0);
    await service.search({ query: "si" }, "host");
    await service.search({ query: "sid" }, "host");
    await service.search({ query: "side" }, "host");
    expect(fs.reads.length).toBe(after);
  });

  it("reads the disk again once the cache is 30 seconds old", async () => {
    const { service, fs, clock } = setup();
    await service.search({ query: "side" }, "host");
    const after = fs.reads.length;
    clock.now += 31_000;
    await service.search({ query: "side" }, "host");
    expect(fs.reads.length).toBeGreaterThan(after);
  });

  it("cancels an older search from the same caller", async () => {
    const { service } = setup({ ...TREE, readDelayMs: 5 });
    const older = service.search({ query: "side" }, "host");
    const newer = service.search({ query: "sidew" }, "host");
    const [first, second] = await Promise.all([older, newer]);
    expect(first).toMatchObject({ hits: [], partial: true });
    expect(second.hits.map((hit) => hit.name)).toEqual(["Sidewalk", "sideways"]);
  });

  it("lets searches from different callers run side by side", async () => {
    const { service } = setup({ ...TREE, readDelayMs: 5 });
    const [first, second] = await Promise.all([
      service.search({ query: "side" }, "host"),
      service.search({ query: "side" }, "someone else"),
    ]);
    expect(first.hits.length).toBeGreaterThan(0);
    expect(second.hits).toEqual(first.hits);
  });
});
