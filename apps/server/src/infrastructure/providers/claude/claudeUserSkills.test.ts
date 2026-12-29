import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readUserSkills } from "./claudeUserSkills.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "chorus-claude-skills-"));
  // The search for the project's skills ends at a repository, so it stays out of the real home.
  mkdirSync(join(root, ".git"));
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

  it("counts the names of the folders above, up to the repository", async () => {
    for (const name of ["root", "middle", "command", "outside"]) {
      write(`home/.claude/skills/${name}/SKILL.md`);
    }
    mkdirSync(join(root, "project/.git"), { recursive: true });
    write("project/.claude/skills/root/SKILL.md");
    write("project/.claude/commands/command.md");
    write("project/packages/.claude/skills/middle/SKILL.md");
    write(".claude/skills/outside/SKILL.md");

    const names = await readUserSkills(env(), join(root, "project/packages/app"));

    expect(names).toEqual(["outside"]);
  });

  it("counts those of the main repository for a worktree", async () => {
    for (const name of ["one", "two"]) write(`home/.claude/skills/${name}/SKILL.md`);
    write("project/.claude/skills/one/SKILL.md");
    mkdirSync(join(root, "project/.git/worktrees/side"), { recursive: true });
    writeFileSync(join(root, "project/.git/worktrees/side/commondir"), "../..\n");
    mkdirSync(join(root, "side/app"), { recursive: true });
    const gitDir = join(root, "project/.git/worktrees/side");
    writeFileSync(join(root, "side/.git"), `gitdir: ${gitDir}\n`);

    expect(await readUserSkills(env(), join(root, "side/app"))).toEqual(["two"]);
  });

  it.each([
    ["has no repository", "work/project"],
    ["is in a repository of the whole home folder", ".git"],
  ])("never takes the user's own for the project's when it %s", async (_what, folder) => {
    write("home/.claude/skills/own/SKILL.md");
    write("home/.claude/skills/shared/SKILL.md");
    write("home/work/.claude/skills/shared/SKILL.md");
    mkdirSync(join(root, "home", folder), { recursive: true });

    expect(await readUserSkills(env(), join(root, "home/work/project"))).toEqual(["own"]);
    expect(await readUserSkills(env(), join(root, "home"))).toEqual(["own", "shared"]);
  });

  it("names none without a config folder", async () => {
    expect(await readUserSkills(env(), root)).toEqual([]);
    expect(await readUserSkills({}, root)).toEqual([]);
  });
});
