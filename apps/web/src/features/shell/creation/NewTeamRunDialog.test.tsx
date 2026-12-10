import {
  compileGroup,
  DEFAULT_PREFERENCES,
  GroupPolicySchema,
  type ClientFrame,
  type Group,
  type Preferences,
  type TeamOptions,
} from "@chorus/core";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { PreferencesProvider } from "@/features/sync/PreferencesProvider";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { NewTeamRunDialog } from "./NewTeamRunDialog";

const CLAUDE = { profileId: "claude", model: "opus-5.5" };
const CODEX = { profileId: "codex", model: "gpt-6.2-sol" };

function group(id: string, name: string, leadProfileId: string): Group {
  return {
    id,
    name,
    members: [
      {
        id: `${id}-lead`,
        ref: { profileId: leadProfileId, model: "opus-5.5" },
        seats: ["lead", "builder"],
        strength: "standard",
        lens: null,
      },
      { id: `${id}-reviewer`, ref: CODEX, seats: ["reviewer"], strength: "standard", lens: null },
    ],
    policy: GroupPolicySchema.parse({}),
    advancedRouting: null,
  };
}

const RUNNABLE = group("g1", "Mine", "claude");
const BROKEN = group("g2", "Broken", "ghost");

const TEAM_DEFAULTS: TeamOptions = {
  conductor: CLAUDE,
  routing: {
    easy: [CLAUDE],
    medium: [CLAUDE],
    hard: [CLAUDE],
    hardest: [CLAUDE],
    reviewers: [CODEX],
    judges: [CLAUDE],
  },
  maxParallel: 3,
  reviewersPerTask: 1,
  maxReviewRounds: 3,
  passScore: 80,
  requirePlanApproval: true,
  requireFinalApproval: true,
  checkCommand: "pnpm run build",
  usageCutoffPercent: 85,
};

function preferencesFixture(): Preferences {
  return {
    ...DEFAULT_PREFERENCES,
    groups: [RUNNABLE, BROKEN],
    defaultGroupId: "g1",
    teamDefaults: TEAM_DEFAULTS,
  };
}

type Request = Extract<ClientFrame, { t: "req" }>;

async function mountDialog() {
  const fixture = rpcFixture();
  const shell = createDemoData().shell;
  render(
    <RpcProvider client={fixture.client}>
      <PreferencesProvider>
        <ToastProvider>
          <NewTeamRunDialog shell={shell} close={() => undefined} />
        </ToastProvider>
      </PreferencesProvider>
    </RpcProvider>,
  );
  await act(async () => {
    fixture.socket().open();
  });
  await act(async () => {
    for (const entry of fixture.frames) {
      if (entry.t === "req" && entry.method === "preferences.get") {
        fixture
          .socket()
          .receive({ t: "res", id: entry.id, ok: true, result: preferencesFixture() });
      }
    }
  });
  const dialog = await screen.findByRole("dialog", { name: "New team run" });
  return { ...fixture, shell, dialog, user: userEvent.setup() };
}

function teamsCreateRequest(fixture: ReturnType<typeof rpcFixture>): Request {
  const request = fixture.frames
    .filter((frame): frame is Request => frame.t === "req" && frame.method === "teams.create")
    .at(-1);
  if (request === undefined) throw new Error("no teams.create request was sent");
  return request;
}

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

describe("NewTeamRunDialog team choice", () => {
  it("preselects the default group", async () => {
    const { dialog } = await mountDialog();
    const team = within(dialog).getByLabelText("Team") as HTMLSelectElement;
    await waitFor(() => expect(team.value).toBe("g1"));
  });

  it("shows a group reason and disables Start until a runnable team is picked", async () => {
    const { dialog, user } = await mountDialog();
    await user.selectOptions(within(dialog).getByLabelText("Team"), "g2");
    expect(within(dialog).getByText("Needs an available lead model.")).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Goal"), "Ship it");
    expect(
      (within(dialog).getByRole("button", { name: "Create team run" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    await user.selectOptions(within(dialog).getByLabelText("Team"), "g1");
    expect(screen.queryByText("Needs an available lead model.")).toBeNull();
    expect(
      (within(dialog).getByRole("button", { name: "Create team run" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("sends the compiled group with the team defaults check command", async () => {
    const rig = await mountDialog();
    const template = rig.shell.teamRuns[0];
    if (template === undefined) throw new Error("the demo shell has no team run");
    await rig.user.type(within(rig.dialog).getByLabelText("Goal"), "Ship it");
    await rig.user.click(within(rig.dialog).getByRole("button", { name: "Create team run" }));

    const request = teamsCreateRequest(rig);
    expect(request.params).toEqual({
      projectId: "chorus",
      goal: "Ship it",
      options: { ...compileGroup(RUNNABLE), checkCommand: "pnpm run build" },
    });
    act(() =>
      rig.socket().receive({
        t: "res",
        id: request.id,
        ok: true,
        result: { ...template, id: "new-run" },
      }),
    );
    await waitFor(() => expect(location.pathname).toBe("/team/new-run"));
  });

  it("sends exactly the old request for Team defaults", async () => {
    const rig = await mountDialog();
    const template = rig.shell.teamRuns[0];
    if (template === undefined) throw new Error("the demo shell has no team run");
    await rig.user.selectOptions(within(rig.dialog).getByLabelText("Team"), "team-defaults");
    await rig.user.type(within(rig.dialog).getByLabelText("Goal"), "Ship it");
    await rig.user.click(within(rig.dialog).getByRole("button", { name: "Create team run" }));

    const request = teamsCreateRequest(rig);
    expect(request.params).toEqual({ projectId: "chorus", goal: "Ship it" });
    act(() =>
      rig.socket().receive({
        t: "res",
        id: request.id,
        ok: true,
        result: { ...template, id: "defaults-run" },
      }),
    );
    await waitFor(() => expect(location.pathname).toBe("/team/defaults-run"));
  });
});
