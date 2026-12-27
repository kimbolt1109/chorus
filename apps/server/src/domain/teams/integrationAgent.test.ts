import type { ModelRef, PermissionMode, ProviderEntry } from "@chorus/core";
import { expect, it } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { CreateTeamThreadOptions, ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { aProject, aProviderEntry, aTeamRun, aThread } from "@tests/support/entities.js";

import { runIntegrationAgent } from "./integrationAgent.js";

const LIMITED: ModelRef = { profileId: "limited", model: "one" };
const ABLE: ModelRef = { profileId: "able", model: "two" };

function agent(id: string, permissionModes: PermissionMode[]): ProviderEntry {
  const entry = aProviderEntry(id);
  return { ...entry, capabilities: { ...entry.capabilities, permissionModes } };
}

/** Who gets the work when `limited` comes first and has every mode but Full access. */
async function chosenFor(defaultMode: PermissionMode) {
  const opened: CreateTeamThreadOptions[] = [];
  const entries = [agent("limited", ["plan", "auto"]), agent("able", ["plan", "auto", "full"])];
  const { author } = await runIntegrationAgent(
    {
      git: { headCommit: async () => "head" } as unknown as WorkspaceGit,
      providers: { listEntries: () => entries } as unknown as ProviderRegistryPort,
      threads: {
        createTeamThread: (options: CreateTeamThreadOptions) => {
          opened.push(options);
          return aThread(options);
        },
        runTeamTurn: async () => ({ status: "completed" }),
        closeThreadSession: async () => undefined,
      } as unknown as ThreadServicePort,
    },
    {
      run: aTeamRun(),
      project: aProject({ defaultMode }),
      taskId: null,
      role: "resolver",
      title: "Resolver",
      worktreePath: "C:/wt/integration",
      prefs: [LIMITED, ABLE],
      prompt: "Resolve the conflict",
    },
  );
  return { author, opened: opened.map(({ profileId, mode }) => ({ profileId, mode })) };
}

it("gives merge work to an agent that has the project's permission mode", async () => {
  expect(await chosenFor("full")).toEqual({
    author: ABLE,
    opened: [{ profileId: "able", mode: "full" }],
  });
  expect(await chosenFor("auto")).toEqual({
    author: LIMITED,
    opened: [{ profileId: "limited", mode: "auto" }],
  });
});
