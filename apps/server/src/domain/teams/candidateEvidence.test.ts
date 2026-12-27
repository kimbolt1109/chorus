import type { Diff, DiffFile } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { aProject, aTeamRun, aTeamTask } from "@tests/support/entities.js";

import { gatherEvidence, renderDiff } from "./candidateEvidence.js";
import type { TeamChecks } from "./teamChecks.js";

function file(overrides: Partial<DiffFile> = {}): DiffFile {
  return {
    path: "src/a.ts",
    kind: "modify",
    additions: 1,
    deletions: 0,
    binary: false,
    truncated: false,
    patch: "+const a = 1;\n",
    ...overrides,
  };
}

describe("renderDiff", () => {
  it("shows patches and names whatever it had to leave out", () => {
    const text = renderDiff({
      baseRef: "abc",
      files: [
        file(),
        file({ path: "big.json", patch: "", truncated: true }),
        file({ path: "long.ts", patch: "+first line\n", truncated: true }),
        file({ path: "logo.png", binary: true, patch: "" }),
      ],
    });
    expect(text).toContain("+const a = 1;");
    expect(text).toContain("+first line\n(long.ts is cut here: over the size limit)");
    expect(text).toContain(
      "(2 files are left out, binary or over the size limit: big.json, logo.png)",
    );
  });

  it("counts a single file that was left out", () => {
    const text = renderDiff({ baseRef: "abc", files: [file({ binary: true, patch: "" })] });
    expect(text).toBe("(1 file is left out, binary or over the size limit: src/a.ts)\n");
  });

  it("stays short however many files had to be left out", () => {
    const files = Array.from({ length: 6_000 }, (_, i) =>
      file({ path: `node_modules/dep/file-${i}.js`, patch: "", truncated: true }),
    );
    const text = renderDiff({ baseRef: "abc", files });
    expect(text).toContain("(6000 files are left out");
    expect(text).toContain("node_modules/dep/file-0.js, ");
    expect(text).toContain(", ...)");
    expect(text.length).toBeLessThan(1_000);
  });
});

function setUp(passes: Record<string, boolean>, baseHas: (folder: string) => boolean = () => true) {
  const diff = vi.fn(async (cwd: string): Promise<Diff> => ({
    baseRef: "abc",
    files: cwd.endsWith("empty") ? [] : [file({ patch: `+from ${cwd}\n` })],
  }));
  const runIn = vi.fn(async (_run: unknown, input: { cwd: string; command: string }) => ({
    command: input.command,
    passed: passes[input.cwd] === true,
    tail: `ran in ${input.cwd}`,
    output: `all of ${input.cwd}`,
    result: {
      command: input.command,
      passed: passes[input.cwd] === true,
      exitCode: 1,
      tail: `ran in ${input.cwd}`,
      output: `error: first in ${input.cwd}\n${"note\n".repeat(1_000)}ran in ${input.cwd}`,
    },
  }));
  const compareWithBase = vi.fn(
    async (_run: unknown, _project: unknown, failed: { folder: string; commit: string }) => ({
      base: { command: "pnpm test", passed: false, tail: "", commit: failed.commit },
      sameFailure: baseHas(failed.folder),
    }),
  );
  const checks = { commandFor: () => "pnpm test", runIn, compareWithBase } as unknown as TeamChecks;
  const gather = (folders: string[]) =>
    gatherEvidence(
      { git: { diff } as unknown as WorkspaceGit, checks },
      aTeamRun(),
      aProject(),
      aTeamTask(),
      folders.map((folder, index) => ({
        label: String.fromCharCode(65 + index),
        worktreePath: folder,
        baseRef: `commit-${index}`,
      })),
      new AbortController().signal,
    );
  return { gather, diff, runIn, compareWithBase };
}

describe("gatherEvidence", () => {
  it("reads each candidate's change and runs the check in its own folder", async () => {
    const { gather, runIn, compareWithBase } = setUp({ "/wt/one": true, "/wt/empty": true });

    const { byLabel } = await gather(["/wt/one", "/wt/empty"]);

    expect(byLabel.get("A")).toMatchObject({ changed: true, check: { passed: true } });
    expect(byLabel.get("A")!.diff).toContain("+from /wt/one");
    expect(byLabel.get("B")).toMatchObject({ changed: false, failedBefore: false });
    expect(runIn).toHaveBeenCalledTimes(2);
    // Nothing failed, so there is nothing to compare with the starting commit.
    expect(compareWithBase).not.toHaveBeenCalled();
  });

  it("keeps a candidate's folder name out of its check output", async () => {
    const { gather } = setUp({});
    const { byLabel } = await gather(["C:\\wt\\alpha-v1"]);
    const { tail, cut } = byLabel.get("A")!.check!;
    expect(tail).toMatch(/^error: first in \.\n/);
    expect(tail).toMatch(/ran in \.$/);
    expect(cut).toBe(true);
    expect(tail.length).toBeLessThanOrEqual(1_500);
  });

  it("asks of each failing candidate whether its own starting commit fails that way", async () => {
    const { gather, compareWithBase } = setUp(
      { "/wt/one": true },
      (folder) => folder === "/wt/two",
    );

    const { byLabel } = await gather(["/wt/one", "/wt/two", "/wt/three"]);

    expect([...byLabel.values()].map((entry) => entry.failedBefore)).toEqual([false, true, false]);
    expect(compareWithBase.mock.calls.map((call) => call[2])).toEqual([
      { command: "pnpm test", output: "all of /wt/two", folder: "/wt/two", commit: "commit-1" },
      { command: "pnpm test", output: "all of /wt/three", folder: "/wt/three", commit: "commit-2" },
    ]);
  });
});
