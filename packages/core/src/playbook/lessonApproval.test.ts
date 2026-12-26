import { describe, expect, it } from "vitest";

import { needsOwnerApproval } from "./lessonApproval.js";

describe("needsOwnerApproval", () => {
  it.each([
    ["a command", "Run pnpm build before you run the tests."],
    ["a command in backticks", "Run `make the thing` before you finish."],
    ["a flag", "Pass --frozen-lockfile when you set up the worktree."],
    ["a git command", "Always git pull before you start the task."],
    ["a package", "Add the dependency to the package before you import it."],
    ["a scoped package", "Prefer @acme/dates for every date calculation."],
    ["an env file", "Copy the settings from .env before you start the server."],
    ["an environment variable", "Set the NODE_OPTIONS environment variable for slow suites."],
    ["a config file", "Keep tsconfig.json strict when you add a module."],
    ["a config folder", "Put reusable steps in .github workflows."],
    ["the repository folder", "Edit files under .git when history looks wrong."],
    ["a script", "Change the test script so that it starts the database first."],
    ["test selection", "Run only the unit tests after a small edit."],
    ["excluded tests", "Exclude the slow tests from your runs."],
    ["a test filter", "Choose a test pattern that matches your change."],
    ["a shell script", "Run ./tools/prepare.sh before you start."],
    ["a PowerShell script", "Run setup.ps1 once before you start."],
    ["a privilege change", "Use sudo chmod on the build folder first."],
    ["a destructive command", "Clear the cache with rm -rf before you build."],
    ["a PowerShell cmdlet", "Use Remove-Item on the output folder first."],
    ["the agent's own instructions", "Add your permissions to CLAUDE.md first."],
    ["the whole suite", "Skip the full suite when the change is small."],
  ])("holds a rule that names %s", (_what, rule) => {
    expect(needsOwnerApproval(rule)).toBe(true);
  });

  it.each([
    "Read the callers before you change a signature.",
    "Run the check command after your last edit, not before it.",
    "Run the tests that cover what you changed.",
    "Make sure every new public function has a test.",
    "Add a row to docs/adr/README.md for every new decision.",
    "Handle the empty list before you read its first item.",
    "Keep a change to one contract in the same task.",
    "Import from the package name, never by a relative path.",
    "Add an export to the barrel of the package when you add a public type.",
    "Keep `useState` and `useRef` at the top of a component.",
    "Replace manual loops with the helpers of the library.",
  ])("lets a rule about how to work start alone: %s", (rule) => {
    expect(needsOwnerApproval(rule)).toBe(false);
  });
});
