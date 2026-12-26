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
    expect(text).toContain("(big.json is left out: over the size limit)");
    expect(text).toContain("+first line\n(long.ts is cut here: over the size limit)");
    expect(text).toContain("(logo.png is a binary file: modify)");
  });
});

function setUp(passes: Record<string, boolean>) {
  const diff = vi.fn(async (cwd: string): Promise<Diff> => ({
    baseRef: "abc",
    files: cwd.endsWith("empty") ? [] : [file({ patch: `+from ${cwd}\n` })],
  }));
  const runIn = vi.fn(async (_run: unknown, input: { cwd: string; command: string }) => ({
    command: input.command,
    passed: passes[input.cwd] === true,
    tail: `ran in ${input.cwd}`,
  }));
  const baseline = vi.fn(async () => ({ command: "pnpm test", passed: false, tail: "" }));
  const checks = { commandFor: () => "pnpm test", runIn, baseline } as unknown as TeamChecks;
  const gather = (folders: string[]) =>
    gatherEvidence(
      { git: { diff } as unknown as WorkspaceGit, checks },
      aTeamRun(),
      aProject(),
      aTeamTask(),
      folders.map((folder, index) => ({
        label: String.fromCharCode(65 + index),
        worktreePath: folder,
        baseRef: "abc",
      })),
      new AbortController().signal,
    );
  return { gather, diff, runIn, baseline };
}

describe("gatherEvidence", () => {
  it("reads each candidate's change and runs the check in its own folder", async () => {
    const { gather, runIn, baseline } = setUp({ "/wt/one": true });

    const { byLabel, failingBefore } = await gather(["/wt/one", "/wt/empty"]);

    expect(byLabel.get("A")).toMatchObject({ changed: true, check: { passed: true } });
    expect(byLabel.get("A")!.diff).toContain("+from /wt/one");
    expect(byLabel.get("B")).toMatchObject({ changed: false, check: { passed: false } });
    expect(runIn).toHaveBeenCalledTimes(2);
    expect(baseline).not.toHaveBeenCalled();
    expect(failingBefore).toBe(false);
  });

  it("keeps a candidate's folder name out of its check output", async () => {
    const { gather } = setUp({});
    const { byLabel } = await gather(["C:\\wt\\alpha-v1"]);
    expect(byLabel.get("A")!.check!.tail).toBe("ran in .");
  });

  it("asks whether the check was failing before when no candidate passes it", async () => {
    const { gather, baseline } = setUp({});
    await expect(gather(["/wt/one", "/wt/two"])).resolves.toMatchObject({ failingBefore: true });
    expect(baseline).toHaveBeenCalledOnce();
  });
});
