import { ProviderError, ValidationError } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Store } from "@/domain/persistence/store.js";

import { memoryBackend } from "@tests/support/backends.js";
import { aProject, aTeamRun, aThread } from "@tests/support/entities.js";
import { recordingLogger } from "@tests/support/loggers.js";

import type { TerminalInfo } from "./timerModel.js";
import { TimerTargets } from "./timerTargets.js";

describe("TimerTargets", () => {
  const backend = memoryBackend();
  let store: Store;

  beforeEach(() => {
    store = backend.open();
    store.transaction((tx) => {
      tx.putProject(aProject({ id: "project-1", name: "Demo" }));
      tx.putThread(
        aThread({
          id: "thread-1",
          title: "Fix the build",
          worktree: { path: "C:/work/demo-wt", branch: "fix/build", baseRef: "abc" },
        }),
      );
      tx.putThread(aThread({ id: "thread-2", title: "Plain chat", profileId: "codex-main" }));
      tx.putThread(aThread({ id: "thread-old", title: "Archived chat", archived: true }));
      tx.putTeamRun(aTeamRun({ id: "run-1", goal: "Ship the feature", status: "running" }));
      tx.putTeamRun(aTeamRun({ id: "run-2", goal: "Old goal", status: "completed" }));
      tx.putTeamRun(aTeamRun({ id: "run-3", goal: "Waiting on approval", status: "planning" }));
    });
  });

  afterEach(() => {
    backend.dispose();
  });

  function makeTargets(options: { outside?: () => Promise<readonly TerminalInfo[]> } = {}) {
    const { logger, entries } = recordingLogger();
    const consoles = {
      listTerminals: vi.fn(options.outside ?? (async () => [])),
      focusTerminal: vi.fn().mockResolvedValue(undefined),
    };
    const terminals = {
      listOpenTerminals: vi.fn().mockReturnValue([{ id: "term-1", label: "demo" }]),
    };
    return { targets: new TimerTargets({ store, terminals, consoles, logger }), consoles, entries };
  }

  it("lists unarchived threads, running team runs and open Chorus terminals", async () => {
    const { targets } = makeTargets();

    const listed = await targets.list();

    expect(listed.map((target) => [target.kind, target.handle])).toEqual([
      ["thread", "thread:thread-1"],
      ["thread", "thread:thread-2"],
      ["team", "team:run-1"],
      ["chorus_terminal", "chorus_terminal:term-1"],
    ]);
  });

  it("describes a thread by its title, project and branch, or its provider when it has no branch", async () => {
    const { targets } = makeTargets();

    const [withBranch, withoutBranch] = await targets.list();

    expect(withBranch).toEqual({
      handle: "thread:thread-1",
      kind: "thread",
      title: "Fix the build",
      project: "Demo",
      detail: "fix/build",
      connected: true,
      isCurrent: false,
    });
    expect(withoutBranch?.detail).toBe("codex-main");
  });

  it("describes a team run by its goal and a Chorus terminal by its folder", async () => {
    const { targets } = makeTargets();

    const listed = await targets.list();

    expect(listed.find((target) => target.kind === "team")).toMatchObject({
      title: "Ship the feature",
      project: "Demo",
    });
    expect(listed.find((target) => target.kind === "chorus_terminal")).toMatchObject({
      title: "Terminal in demo",
      project: "demo",
      connected: true,
    });
  });

  it("shortens a long team goal to one line", async () => {
    store.transaction((tx) => {
      tx.putTeamRun(aTeamRun({ id: "run-long", goal: `Do this\n${"very ".repeat(40)}well` }));
    });
    const { targets } = makeTargets();

    const team = (await targets.list()).find((target) => target.handle === "team:run-long");

    expect(team?.title).toHaveLength(80);
    expect(team?.title.endsWith("...")).toBe(true);
    expect(team?.title).not.toContain("\n");
  });

  it("lists Orca terminals and consoles with their details", async () => {
    const { targets } = makeTargets({
      outside: async () => [
        {
          handle: "term_orca1",
          title: "claude",
          project: "Trim",
          branch: "main",
          agentIdentity: "claude",
          connected: true,
          isCurrent: false,
          source: "orca",
        },
        {
          handle: "universal:4242",
          title: "PowerShell",
          preview: "PS C:\\work>",
          connected: false,
          isCurrent: true,
          source: "universal",
        },
      ],
    });

    const listed = await targets.list();

    expect(listed.slice(-2)).toEqual([
      {
        handle: "term_orca1",
        kind: "orca_terminal",
        title: "claude",
        project: "Trim",
        detail: "main",
        connected: true,
        isCurrent: false,
      },
      {
        handle: "universal:4242",
        kind: "console",
        title: "PowerShell",
        project: null,
        detail: "PS C:\\work>",
        connected: false,
        isCurrent: true,
      },
    ]);
  });

  it("skips a source that fails and still lists the others", async () => {
    const { targets, entries } = makeTargets({
      outside: async () => {
        throw new ProviderError({
          class: "provider_error",
          message: "All terminal sources unavailable",
          retryable: false,
        });
      },
    });

    const listed = await targets.list();

    expect(listed).toHaveLength(4);
    expect(entries).toEqual([
      expect.objectContaining({
        level: "warn",
        fields: expect.objectContaining({
          source: "orca and console terminals",
          error: "All terminal sources unavailable",
        }),
      }),
    ]);
  });

  it("brings an Orca terminal or a console to the front", async () => {
    const { targets, consoles } = makeTargets();

    await targets.focus("term_orca1");
    await targets.focus("universal:4242");

    expect(consoles.focusTerminal.mock.calls).toEqual([["term_orca1"], ["universal:4242"]]);
  });

  it("does not try to bring a Chorus target to the front", async () => {
    const { targets, consoles } = makeTargets();

    await expect(targets.focus("thread:thread-1")).rejects.toThrow(ValidationError);
    expect(consoles.focusTerminal).not.toHaveBeenCalled();
  });
});
