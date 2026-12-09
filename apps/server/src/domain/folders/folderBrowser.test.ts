import { FolderBrowseResultSchema, ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { MemoryFolderFs, type MemoryFolderFsOptions } from "@tests/support/memoryFolderFs.js";

import { FolderService } from "./folderService.js";

function serviceFor(options: MemoryFolderFsOptions = {}, projects: string[] = []) {
  const fs = new MemoryFolderFs(options);
  return { fs, service: new FolderService({ fs, projectPaths: () => projects }) };
}

const CODE = "C:\\Users\\me\\code";

describe("folders.browse with a path", () => {
  const tree: MemoryFolderFsOptions = {
    dirs: [
      `${CODE}\\beta`,
      `${CODE}\\Alpha`,
      `${CODE}\\alpha-two`,
      `${CODE}\\Gamma`,
      `${CODE}\\node_modules`,
      `${CODE}\\.hidden`,
      `${CODE}\\Alpha\\.git`,
      `${CODE}\\beta\\inner`,
    ],
    files: [`${CODE}\\readme.md`, `${CODE}\\Alpha\\.git\\HEAD`],
  };

  it("lists subfolders alphabetically, ignoring case, and leaves out files", async () => {
    const { service } = serviceFor(tree);
    const result = await service.browse({ path: CODE });
    expect(result.entries.map((entry) => entry.name)).toEqual([
      "Alpha",
      "alpha-two",
      "beta",
      "Gamma",
    ]);
    expect(result.path).toBe(CODE);
    expect(result.parent).toBe("C:\\Users\\me");
    expect(result.truncated).toBe(false);
    expect(FolderBrowseResultSchema.parse(result)).toEqual(result);
  });

  it("flags Git repositories and folders that are already projects", async () => {
    const { service } = serviceFor(tree, [`${CODE}\\beta\\`]);
    const result = await service.browse({ path: CODE });
    const byName = Object.fromEntries(result.entries.map((entry) => [entry.name, entry]));
    expect(byName.Alpha).toMatchObject({ isGitRepo: true, isProject: false });
    expect(byName.beta).toMatchObject({ isGitRepo: false, isProject: true });
    expect(byName.Gamma).toMatchObject({ isGitRepo: false, isProject: false });
    expect(result.isGitRepo).toBe(false);
  });

  it("says when the listed folder is itself a repository", async () => {
    const { service } = serviceFor(tree);
    expect((await service.browse({ path: `${CODE}\\Alpha` })).isGitRepo).toBe(true);
  });

  it("skips node_modules and dot folders unless the prefix starts with a dot", async () => {
    const { service } = serviceFor(tree);
    const plain = await service.browse({ path: CODE });
    expect(plain.entries.map((entry) => entry.name)).not.toContain("node_modules");
    expect(plain.entries.map((entry) => entry.name)).not.toContain(".hidden");
    const dotted = await service.browse({ path: CODE, prefix: "." });
    expect(dotted.entries.map((entry) => entry.name)).toEqual([".hidden"]);
  });

  it("keeps only names that start with the prefix, ignoring case", async () => {
    const { service } = serviceFor(tree);
    const result = await service.browse({ path: CODE, prefix: "ALP" });
    expect(result.entries.map((entry) => entry.name)).toEqual(["Alpha", "alpha-two"]);
  });

  it("stops at the limit and says it was cut", async () => {
    const { service } = serviceFor(tree);
    const result = await service.browse({ path: CODE, limit: 2 });
    expect(result.entries.map((entry) => entry.name)).toEqual(["Alpha", "alpha-two"]);
    expect(result.truncated).toBe(true);
  });

  it("lists the folder that holds a file when the path names a file", async () => {
    const { service } = serviceFor(tree);
    const result = await service.browse({ path: `${CODE}\\readme.md` });
    expect(result.path).toBe(CODE);
    expect(result.entries).toHaveLength(4);
  });

  it("accepts forward slashes, a trailing slash and ~", async () => {
    const { service } = serviceFor(tree);
    expect((await service.browse({ path: "C:/Users/me/code/" })).path).toBe(CODE);
    expect((await service.browse({ path: "~/code" })).path).toBe(CODE);
    expect((await service.browse({ path: "~" })).entries.map((entry) => entry.name)).toEqual([
      "code",
    ]);
  });

  it("reads a bare drive as the top of that drive", async () => {
    const { service } = serviceFor(tree);
    const result = await service.browse({ path: "C:" });
    expect(result.path).toBe("C:\\");
    expect(result.parent).toBeNull();
    expect(result.entries.map((entry) => entry.name)).toEqual(["Users"]);
  });

  it("browses a UNC share", async () => {
    const { service } = serviceFor({
      dirs: ["\\\\nas\\team\\code\\app", "\\\\nas\\team\\code\\api"],
    });
    const result = await service.browse({ path: "\\\\nas\\team\\code\\" });
    expect(result.path).toBe("\\\\nas\\team\\code");
    expect(result.parent).toBe("\\\\nas\\team\\");
    expect(result.entries.map((entry) => entry.name)).toEqual(["api", "app"]);
  });

  it("answers a missing folder with a validation error", async () => {
    const { service } = serviceFor(tree);
    await expect(service.browse({ path: `${CODE}\\nope` })).rejects.toThrow(ValidationError);
    await expect(service.browse({ path: `${CODE}\\nope` })).rejects.toThrow(/not found/i);
  });

  it("answers a relative path with a validation error", async () => {
    const { service } = serviceFor(tree);
    await expect(service.browse({ path: "code\\app" })).rejects.toThrow(ValidationError);
  });

  it("answers a folder that refuses to be listed with an access message", async () => {
    const { service } = serviceFor({ ...tree, denied: [`${CODE}\\Gamma`] });
    await expect(service.browse({ path: `${CODE}\\Gamma` })).rejects.toThrow(/access denied/);
  });

  it("lists a folder that has a denied child without failing, and shows it", async () => {
    const { service } = serviceFor({ ...tree, denied: [`${CODE}\\Gamma`] });
    const result = await service.browse({ path: CODE });
    expect(result.entries.map((entry) => entry.name)).toContain("Gamma");
  });

  it("follows a junction to a folder and skips one that leads nowhere", async () => {
    const { service } = serviceFor({
      ...tree,
      links: { [`${CODE}\\latest`]: `${CODE}\\beta`, [`${CODE}\\Dead`]: null },
    });
    const names = (await service.browse({ path: CODE })).entries.map((entry) => entry.name);
    expect(names).toContain("latest");
    expect(names).not.toContain("Dead");
  });

  it("works with Korean folder names", async () => {
    const { service } = serviceFor({
      dirs: [
        "C:\\Users\\me\\OneDrive\\바탕 화면\\프로젝트",
        "C:\\Users\\me\\OneDrive\\바탕 화면\\사진",
      ],
    });
    const result = await service.browse({ path: "C:\\Users\\me\\OneDrive\\바탕 화면" });
    expect(result.entries.map((entry) => entry.name).sort()).toEqual(["사진", "프로젝트"].sort());
    const prefixed = await service.browse({
      path: "C:\\Users\\me\\OneDrive\\바탕 화면",
      prefix: "프로",
    });
    expect(prefixed.entries.map((entry) => entry.name)).toEqual(["프로젝트"]);
  });

  it("uses posix paths on a posix machine", async () => {
    const { service } = serviceFor({
      flavor: "posix",
      dirs: ["/home/me/code/app", "/home/me/code/Zed"],
    });
    const result = await service.browse({ path: "~/code/" });
    expect(result.path).toBe("/home/me/code");
    expect(result.parent).toBe("/home/me");
    expect(result.entries.map((entry) => entry.name)).toEqual(["app", "Zed"]);
  });
});

describe("folders.browse with no path", () => {
  it("lists the places that exist, once each, in a useful order", async () => {
    const documents = "C:\\Users\\me\\OneDrive\\문서";
    const { service } = serviceFor(
      {
        dirs: [
          "C:\\Users\\me\\Downloads",
          documents,
          "C:\\Users\\me\\OneDrive\\바탕 화면",
          "C:\\Side projects\\t3",
          "C:\\Side projects\\t4",
          "D:\\data",
          `${CODE}\\app`,
        ],
        drives: ["C:\\", "D:\\"],
        known: {
          desktop: "C:\\Users\\me\\OneDrive\\바탕 화면",
          documents,
          downloads: "C:\\Users\\me\\Downloads",
          oneDrive: ["C:\\Users\\me\\OneDrive"],
        },
      },
      ["C:\\Side projects\\t3", "C:\\Side projects\\t4", `${CODE}\\app`],
    );
    const result = await service.browse({ path: null });
    expect(result.path).toBeNull();
    expect(result.entries).toEqual([]);
    expect(result.places.map((place) => [place.kind, place.name, place.path])).toEqual([
      ["home", "Home", "C:\\Users\\me"],
      ["desktop", "Desktop", "C:\\Users\\me\\OneDrive\\바탕 화면"],
      ["documents", "Documents", documents],
      ["downloads", "Downloads", "C:\\Users\\me\\Downloads"],
      ["home", "OneDrive", "C:\\Users\\me\\OneDrive"],
      ["projects", "Side projects", "C:\\Side projects"],
      ["projects", "code", CODE],
      ["drive", "C:", "C:\\"],
      ["drive", "D:", "D:\\"],
    ]);
    expect(FolderBrowseResultSchema.parse(result)).toEqual(result);
  });

  it("leaves out a place that does not exist", async () => {
    const { service } = serviceFor();
    const result = await service.browse({ path: null });
    expect(result.places.map((place) => place.kind)).toEqual(["home", "drive"]);
  });

  it("marks a place that is a project or a repository", async () => {
    const { service } = serviceFor({ dirs: ["C:\\Users\\me\\.git", "C:\\Side projects\\.git"] }, [
      "C:\\Users\\me",
    ]);
    const result = await service.browse({ path: null });
    expect(result.places[0]).toMatchObject({ kind: "home", isGitRepo: true, isProject: true });
  });

  it("offers the root as the only place on a posix machine", async () => {
    const { service } = serviceFor({ flavor: "posix", dirs: ["/home/me/Desktop"] });
    const result = await service.browse({ path: null });
    expect(result.places.map((place) => [place.kind, place.path])).toEqual([
      ["home", "/home/me"],
      ["desktop", "/home/me/Desktop"],
      ["drive", "/"],
    ]);
  });
});
