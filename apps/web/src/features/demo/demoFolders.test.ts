import { FolderBrowseResultSchema, FolderSearchResultSchema, ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createDemoData } from "./demoData";
import { demoFoldersCall } from "./demoFolders";

const shell = createDemoData().shell;

function browse(args: Record<string, unknown>) {
  return FolderBrowseResultSchema.parse(demoFoldersCall("folders.browse", args, shell));
}

function search(query: string) {
  return FolderSearchResultSchema.parse(demoFoldersCall("folders.search", { query }, shell));
}

describe("demoFoldersCall", () => {
  it("lists places with the project folders first, as schema-valid data", () => {
    const result = browse({ path: null });
    expect(result.places.map((place) => place.kind)).toEqual([
      "projects",
      "projects",
      "home",
      "desktop",
      "documents",
      "downloads",
      "drive",
      "drive",
    ]);
    expect(result.places[0]).toMatchObject({ name: "work", path: "C:\\work" });
  });

  it("lists subfolders with Git and already-added flags", () => {
    const result = browse({ path: "C:\\work" });
    const byName = Object.fromEntries(result.entries.map((entry) => [entry.name, entry]));
    expect(byName.chorus).toMatchObject({ isGitRepo: true, isProject: true });
    expect(byName.sandbox).toMatchObject({ isGitRepo: true, isProject: false });
    expect(byName.scratch).toMatchObject({ isGitRepo: false, isProject: false });
    expect(result.parent).toBe("C:\\");
  });

  it("reads ~, forward slashes, a bare drive and a prefix", () => {
    expect(browse({ path: "~" }).path).toBe("C:\\Users\\you");
    expect(browse({ path: "c:/work/" }).path).toBe("C:\\work");
    expect(browse({ path: "D:" }).entries.map((entry) => entry.name)).toEqual(["Backups", "Media"]);
    expect(browse({ path: "C:\\work", prefix: "S" }).entries.map((entry) => entry.name)).toEqual([
      "sandbox",
      "scratch",
    ]);
  });

  it("refuses a folder that is not there with a validation error", () => {
    expect(() => demoFoldersCall("folders.browse", { path: "C:\\nope" }, shell)).toThrow(
      ValidationError,
    );
  });

  it("searches by name and ranks repositories first", () => {
    const result = search("side");
    expect(result.hits.map((hit) => hit.name)).toEqual(["Side projects"]);
    const notes = search("notes").hits.map((hit) => hit.name);
    expect(notes).toEqual(expect.arrayContaining(["Notes", "garden-notes", "wiki-notes"]));
    expect(search("re").hits[0]).toMatchObject({ name: "recipe-box", isGitRepo: true });
  });

  it("marks a hit that is already a project", () => {
    expect(search("chorus").hits[0]).toMatchObject({ name: "chorus", isProject: true });
  });

  it("answers nothing for another method", () => {
    expect(demoFoldersCall("files.search", {}, shell)).toBeUndefined();
  });

  it("refuses invalid params instead of guessing", () => {
    expect(demoFoldersCall("folders.search", { query: "" }, shell)).toBeUndefined();
  });
});
