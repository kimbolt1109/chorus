import {
  NEW_USAGE_LIMIT,
  type ModelRef,
  type PermissionMode,
  type ProviderEntry,
  type TeamRun,
} from "@chorus/core";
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

/** Five hours that have only just begun, of which so much is used. */
function aFiveHourQuota(usedPercent: number): ProviderEntry["quota"] {
  const now = Date.now();
  return {
    profileId: "limited",
    windows: [
      {
        id: "five_hour",
        label: "5-hour",
        usedPercent,
        resetsAt: new Date(now + 299 * 60_000).toISOString(),
        pool: null,
        minutes: 300,
      },
    ],
    readAt: new Date(now).toISOString(),
    source: "cli-call",
  };
}

/** Who gets the work when `limited` comes first and has every mode but Full access. */
async function chosenFor(
  defaultMode: PermissionMode,
  {
    usedPercent = 0,
    options = {},
  }: { usedPercent?: number; options?: Partial<TeamRun["options"]> } = {},
) {
  const opened: CreateTeamThreadOptions[] = [];
  const limited = { ...agent("limited", ["plan", "auto"]), quota: aFiveHourQuota(usedPercent) };
  const entries = [limited, agent("able", ["plan", "auto", "full"])];
  const { author } = await runIntegrationAgent(
    {
      git: {
        headCommit: async () => "head",
        changedOnDisk: async () => [],
      } as unknown as WorkspaceGit,
      providers: {
        listEntries: () => entries,
        getEntry: (id: string) => entries.find(({ profile }) => profile.id === id) ?? null,
      } as unknown as ProviderRegistryPort,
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
      run: aTeamRun({ options: { ...aTeamRun().options, ...options } }),
      project: aProject({ defaultMode }),
      taskId: null,
      role: "resolver",
      title: "Resolver",
      worktreePath: "C:/wt/integration",
      from: "head",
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

it("keeps what a new task must leave to the owner free for merge work, up to the number", async () => {
  const reserve = { options: { ...NEW_USAGE_LIMIT } };
  expect((await chosenFor("auto", { usedPercent: 85, ...reserve })).author).toEqual(LIMITED);
  expect((await chosenFor("auto", { usedPercent: 91, ...reserve })).author).toEqual(ABLE);
});
