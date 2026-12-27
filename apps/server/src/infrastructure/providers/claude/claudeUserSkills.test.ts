import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readUserSkills } from "./claudeUserSkills.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "chorus-claude-skills-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(path: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), "---\nname: another name\n---\n");
}

const env = () => ({ USERPROFILE: join(root, "home"), HOME: join(root, "home") });

describe("readUserSkills", () => {
  it("names skills by their folder, a linked one too, and commands by their path", async () => {
    write("home/.claude/skills/deploy/SKILL.md");
    write("home/.claude/skills/README.md");
    write("elsewhere/linked/SKILL.md");
    symlinkSync(
      join(root, "elsewhere/linked"),
      join(root, "home/.claude/skills/linked"),
      "junction",
    );
    write("home/.claude/commands/top.md");
    write("home/.claude/commands/git/hooks/sync.md");
    write("home/.claude/commands/git/notes.txt");

    const names = await readUserSkills(env(), join(root, "project"));

    expect(names.sort()).toEqual(["deploy", "git:hooks:sync", "linked", "top"]);
  });

  it("leaves out a name that the project uses too, as a skill or as a command", async () => {
    for (const name of ["one", "two", "three"]) write(`home/.claude/skills/${name}/SKILL.md`);
    write("project/.claude/skills/one/SKILL.md");
    write("project/.claude/commands/two.md");

    expect(await readUserSkills(env(), join(root, "project"))).toEqual(["three"]);
  });

  it("names none without a config folder", async () => {
    expect(await readUserSkills(env(), root)).toEqual([]);
    expect(await readUserSkills({}, root)).toEqual([]);
  });
});
