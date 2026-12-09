import {
  DEFAULT_PREFERENCES,
  GroupPolicySchema,
  type Group,
  type GroupMember,
  type Preferences,
  type ProviderEntry,
} from "@chorus/core";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { GroupsSection } from "./GroupsSection";

function fakeRpc(entries: unknown[]) {
  const client = {
    state: "open",
    onStateChange: () => () => undefined,
    subscribe: () => () => undefined,
    setToken: () => undefined,
    close: () => undefined,
    call: async (method: string) => {
      if (method === "orchestration.scorecard") return { entries };
      throw new Error(`No handler for ${method}`);
    },
  };
  return client as unknown as RpcClient;
}

function provider(id: string, label: string): ProviderEntry {
  return {
    profile: {
      id,
      kind: id === "claude" ? "claude" : "codex",
      label,
      binaryPath: null,
      enabled: true,
      lean: false,
      maxConcurrentSessions: 2,
    },
    capabilities: {
      permissionModes: ["plan", "ask", "full"],
      supportsInterrupt: true,
      supportsResume: true,
      supportsFork: false,
      supportsSteer: false,
      supportsModelSwitch: true,
      supportsModeSwitch: true,
      supportsApprovals: true,
      supportsQuestions: true,
      supportsSystemPromptAppend: true,
      supportsMcpInjection: true,
      supportsImages: true,
      streamsCommandOutput: true,
      hasBackgroundWork: false,
      reportsQuota: true,
    },
    status: {
      profileId: id,
      installed: true,
      version: "1.0.0",
      signedIn: "yes",
      binaryPath: null,
      models: [
        {
          id: `${id}-model`,
          label: `${label} model`,
          efforts: ["high"],
          defaultEffort: "high",
          quotaPool: null,
        },
      ],
      warnings: [],
      checkedAt: "2026-12-09T00:00:00.000Z",
    },
    quota: null,
  };
}

const PROVIDERS = [provider("claude", "Claude"), provider("codex", "Codex")];

function member(
  id: string,
  profileId: string,
  seats: GroupMember["seats"],
  strength: GroupMember["strength"],
): GroupMember {
  return {
    id,
    ref: { profileId, model: `${profileId}-model`, effort: "high" },
    seats,
    strength,
    lens: null,
  };
}

const BALANCED: Group = {
  id: "balanced",
  name: "Balanced",
  members: [
    member("m-claude", "claude", ["lead", "builder", "judge", "voice"], "heavy"),
    member("m-codex", "codex", ["builder", "reviewer", "voice"], "heavy"),
  ],
  policy: GroupPolicySchema.parse({}),
  advancedRouting: null,
};

const ECONOMY: Group = {
  id: "economy",
  name: "Economy",
  members: [
    member("e-claude", "claude", ["lead", "builder", "judge"], "standard"),
    member("e-codex", "codex", ["reviewer", "voice"], "light"),
  ],
  policy: GroupPolicySchema.parse({ maxParallel: 2, reviewersPerTask: 1, maxReviewRounds: 2 }),
  advancedRouting: null,
};

function prefs(groups: Group[], defaultGroupId: string | null): Preferences {
  return { ...DEFAULT_PREFERENCES, groups, defaultGroupId };
}

function renderGroups(
  groups: Group[],
  defaultGroupId: string | null = "balanced",
  providers: ProviderEntry[] = PROVIDERS,
  entries: unknown[] = [],
) {
  const onSave = vi.fn(async () => true);
  render(
    <RpcProvider client={fakeRpc(entries)}>
      <ToastProvider>
        <GroupsSection
          preferences={prefs(groups, defaultGroupId)}
          providers={providers}
          busy={false}
          onSave={onSave}
        />
      </ToastProvider>
    </RpcProvider>,
  );
  return { onSave, user: userEvent.setup() };
}

afterEach(() => {
  cleanup();
});

describe("GroupsSection", () => {
  it("shows the default group, its readiness and its rules in plain words", () => {
    renderGroups([BALANCED]);
    const card = screen.getByRole("region", { name: "Balanced" });
    expect(within(card).getByText("Default")).toBeTruthy();
    expect(within(card).getByText("Team ready")).toBeTruthy();
    expect(within(card).getByText("Council ready")).toBeTruthy();
    expect(within(card).getByText("Fugu ready")).toBeTruthy();
    expect(
      within(card).getByText(
        "Up to 3 agents at a time, 1 reviewer per task, up to 3 review rounds, passing score 80. Tasks move to another model at 85% of a limit. You approve the plan and the result.",
      ),
    ).toBeTruthy();
  });

  it("saves a seat change through the preferences save, with groups and the default together", async () => {
    const { onSave, user } = renderGroups([BALANCED]);
    const [opusSeats] = screen.getAllByRole("group", { name: "Seats" });
    await user.click(within(opusSeats!).getByRole("button", { name: "Reviewer" }));

    expect(onSave).toHaveBeenCalledTimes(1);
    const [changes] = onSave.mock.calls[0]! as unknown as [Partial<Preferences>];
    expect(changes.defaultGroupId).toBe("balanced");
    const saved = changes.groups?.[0]?.members[0];
    expect(saved?.seats).toEqual(["lead", "builder", "reviewer", "judge", "voice"]);
  });

  it("explains which mode a group cannot run and why", () => {
    renderGroups([BALANCED, ECONOMY]);
    const card = screen.getByRole("region", { name: "Economy" });
    expect(
      within(card).getByText("Council and Fugu need at least two available voice models."),
    ).toBeTruthy();
    expect(within(card).queryByText("Council ready")).toBeNull();
  });

  it("adds a preset from the menu and makes it the default when none is set", async () => {
    const { onSave, user } = renderGroups([], null);
    await user.click(screen.getByRole("button", { name: "Add a preset" }));
    await user.click(screen.getByRole("menuitem", { name: "Thorough" }));

    const [changes] = onSave.mock.calls[0]! as unknown as [Partial<Preferences>];
    expect(changes.groups?.map((group) => group.name)).toEqual(["Thorough"]);
    expect(changes.defaultGroupId).toBe(changes.groups?.[0]?.id);
  });

  it("renames a group from its Edit control", async () => {
    const { onSave, user } = renderGroups([BALANCED, ECONOMY]);
    const card = screen.getByRole("region", { name: "Economy" });
    await user.click(within(card).getByRole("button", { name: "Edit" }));
    const input = within(card).getByRole("textbox", { name: "Group name" });
    await user.clear(input);
    await user.type(input, "Lean");
    await user.click(within(card).getByRole("button", { name: "Save name" }));

    const [changes] = onSave.mock.calls[0]! as unknown as [Partial<Preferences>];
    expect(changes.groups?.map((group) => group.name)).toEqual(["Balanced", "Lean"]);
  });

  it("deletes a group only after the inline confirm and clears the default it held", async () => {
    const { onSave, user } = renderGroups([BALANCED, ECONOMY]);
    const card = screen.getByRole("region", { name: "Balanced" });
    await user.click(within(card).getByRole("button", { name: "Delete Balanced" }));
    expect(onSave).not.toHaveBeenCalled();

    const confirm = within(card).getByRole("group", { name: "Delete Balanced?" });
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const [changes] = onSave.mock.calls[0]! as unknown as [Partial<Preferences>];
    expect(changes.groups?.map((group) => group.id)).toEqual(["economy"]);
    expect(changes.defaultGroupId).toBeNull();
  });

  it("shows the model scorecard from orchestration.scorecard", async () => {
    renderGroups([BALANCED], "balanced", PROVIDERS, [
      {
        profileId: "claude",
        model: "claude-model",
        tasksCompleted: 41,
        firstPassCount: 36,
        firstPassRate: 36 / 41,
        averageScore: 91.2,
        totalTurns: 118,
      },
    ]);
    const board = await screen.findByRole("table", { name: "Model scorecard" });
    expect(within(board).getByText("88%")).toBeTruthy();
    expect(within(board).getByText("91.2")).toBeTruthy();
    expect(within(board).getByText("Heavy")).toBeTruthy();
  });
});
