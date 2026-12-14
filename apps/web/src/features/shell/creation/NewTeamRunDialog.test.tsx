import {
  DEFAULT_PREFERENCES,
  TeamOptionsSchema,
  type ClientFrame,
  type ModelRef,
  type ShellSnapshot,
  type TeamOptions,
} from "@chorus/core";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { withDemoOpenCode } from "@/features/demo/demoModels";
import { PreferencesProvider } from "@/features/sync/PreferencesProvider";
import { RpcProvider } from "@/features/sync/RpcProvider";
import {
  DEFAULT_TEAM_RULES,
  setupFromOptions,
  setupToOptions,
  type TeamSetup,
} from "@/features/team-setup/teamSetup";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { NewTeamRunDialog } from "./NewTeamRunDialog";

type Request = Extract<ClientFrame, { t: "req" }>;

async function mountDialog({
  shell = createDemoData().shell,
  initialGoal,
  initialSetup,
}: { shell?: ShellSnapshot; initialGoal?: string; initialSetup?: TeamSetup } = {}) {
  const fixture = rpcFixture();
  render(
    <RpcProvider client={fixture.client}>
      <PreferencesProvider>
        <ToastProvider>
          <NewTeamRunDialog
            shell={shell}
            initialGoal={initialGoal}
            initialSetup={initialSetup}
            close={() => undefined}
          />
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
        fixture.socket().receive({ t: "res", id: entry.id, ok: true, result: DEFAULT_PREFERENCES });
      }
    }
  });
  const dialog = await screen.findByRole("dialog", { name: "New team run" });
  return { ...fixture, shell, dialog, user: userEvent.setup() };
}

function sentOptions(fixture: ReturnType<typeof rpcFixture>): TeamOptions {
  const request = fixture.frames
    .filter((frame): frame is Request => frame.t === "req" && frame.method === "teams.create")
    .at(-1);
  if (request === undefined) throw new Error("no teams.create request was sent");
  return (request.params as { options: TeamOptions }).options;
}

const createButton = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "Create team run" });

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

describe("New team run window", () => {
  it("starts from the last run's team and creates the run with it", async () => {
    const view = await mountDialog();
    const { dialog, user } = view;
    const lastRun = view.shell.teamRuns[0];
    if (lastRun === undefined) throw new Error("the demo shell has a team run");

    expect(within(dialog).getByRole("button", { name: /^Lead opus-5\.5/ })).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: /^Builder 3 gemini-4-neon-high/ }),
    ).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Goal"), "Tidy the settings page");
    await user.click(createButton(dialog));

    const options = sentOptions(view);
    expect(options).toEqual(setupToOptions(setupFromOptions(lastRun.options)));
    expect(options).toMatchObject({
      conductor: { profileId: "claude", model: "opus-5.5" },
      reviewersPerTask: 2,
      checkCommand: "pnpm run test",
    });
  });

  it("lets OpenCode build and review, picked from the full model list", async () => {
    const view = await mountDialog({ shell: withDemoOpenCode(createDemoData().shell) });
    const { dialog, user } = view;

    await user.click(within(dialog).getByRole("button", { name: "Add builder" }));
    await user.type(screen.getByRole("combobox", { name: "Search models" }), "muse");
    await user.keyboard("{Enter}");
    expect(within(dialog).getByRole("button", { name: /^Builder 4 muse-ember/ })).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Add reviewer" }));
    await user.type(screen.getByRole("combobox", { name: "Search models" }), "kimi");
    await user.keyboard("{Enter}");
    expect(within(dialog).getByRole("button", { name: /^Reviewer 4 kimi/ })).toBeTruthy();

    await user.type(within(dialog).getByLabelText("Goal"), "Use the cheap models");
    await user.click(createButton(dialog));

    const options = sentOptions(view);
    const muse: ModelRef = { profileId: "opencode", model: "opencode-go/muse-ember-1.1-free" };
    expect(options.routing.medium).toContainEqual(muse);
    expect(options.routing.reviewers.at(-1)?.profileId).toBe("opencode");
  });

  it("sends the OpenCode effort selected independently for each team role", async () => {
    const view = await mountDialog({
      shell: withDemoOpenCode(createDemoData().shell),
      initialGoal: "Review the status panel",
    });
    const { dialog, user } = view;
    const muse = { profileId: "opencode", model: "opencode-go/muse-ember-1.1-free" };
    async function pick(trigger: RegExp, level: string) {
      await user.click(within(dialog).getByRole("button", { name: trigger }));
      await user.type(screen.getByRole("combobox", { name: "Search models" }), "muse");
      const row = screen.getByRole("option", { name: /muse-ember.*OpenCode Go/i });
      await user.click(
        within(row).getByRole("button", { name: new RegExp(`\\b${level} effort`, "i") }),
      );
    }
    await pick(/^Lead /, "max");
    await pick(/^Add builder$/, "minimal");
    await pick(/^Add reviewer$/, "high");
    const lead = within(dialog).getByRole("button", {
      name: /^Lead muse-ember(?=.*OpenCode Go)(?=.*\bmax\b)/i,
    });
    expect(lead.textContent).toContain("OpenCode Go");
    expect(lead.textContent).toMatch(/max/i);
    await user.click(createButton(dialog));
    const options = TeamOptionsSchema.parse(sentOptions(view));
    expect(options.conductor).toEqual({ ...muse, effort: "max" });
    expect(options.routing.judges).toEqual([{ ...muse, effort: "max" }]);
    expect(options.routing.medium).toContainEqual({ ...muse, effort: "minimal" });
    expect(options.routing.reviewers.at(-1)).toEqual({ ...muse, effort: "high" });
  });

  it("offers a turned-off OpenCode in the reviewer list, ready to turn on", async () => {
    const shell = withDemoOpenCode(createDemoData().shell);
    const providers = shell.providers.map((entry) =>
      entry.profile.id === "opencode"
        ? { ...entry, profile: { ...entry.profile, enabled: false } }
        : entry,
    );
    const { dialog, user } = await mountDialog({ shell: { ...shell, providers } });

    await user.click(within(dialog).getByRole("button", { name: "Add reviewer" }));

    expect(screen.getByRole("option", { name: /OpenCode is turned off/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Turn on OpenCode" })).toBeTruthy();
  });

  it("will not start a team with no builder, and says why", async () => {
    const { dialog, user } = await mountDialog();
    for (let left = 3; left > 0; left -= 1) {
      await user.click(within(dialog).getByRole("button", { name: "Remove builder 1" }));
    }
    await user.type(within(dialog).getByLabelText("Goal"), "Anything");

    expect(within(dialog).getByText("Add at least one builder.")).toBeTruthy();
    expect((createButton(dialog) as HTMLButtonElement).disabled).toBe(true);
  });

  it("warns, without blocking, when no reviewer can check the work", async () => {
    const { dialog, user } = await mountDialog();
    for (let left = 3; left > 0; left -= 1) {
      await user.click(within(dialog).getByRole("button", { name: "Remove reviewer 1" }));
    }
    await user.type(within(dialog).getByLabelText("Goal"), "Anything");

    expect(within(dialog).getByText(/Add a reviewer, or set reviewers per task to 0/)).toBeTruthy();
    expect((createButton(dialog) as HTMLButtonElement).disabled).toBe(false);
  });

  it("changes this run's rules under More options", async () => {
    const view = await mountDialog();
    const { dialog, user } = view;

    expect(within(dialog).queryByLabelText("Reviewers per task")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "More options" }));
    const reviewers = within(dialog).getByLabelText("Reviewers per task");
    await user.clear(reviewers);
    await user.type(reviewers, "0");
    await user.click(within(dialog).getByRole("switch", { name: /Approve the plan first/ }));
    await user.clear(within(dialog).getByLabelText("Check command"));
    await user.type(within(dialog).getByLabelText("Check command"), "pnpm test");
    await user.type(within(dialog).getByLabelText("Goal"), "Quick fix");
    await user.click(createButton(dialog));

    expect(sentOptions(view)).toMatchObject({
      reviewersPerTask: 0,
      requirePlanApproval: false,
      checkCommand: "pnpm test",
    });
  });

  it("opens on the goal and team it was given", async () => {
    const codex = { profileId: "codex", model: "gpt-6.2-sol" };
    const { dialog } = await mountDialog({
      initialGoal: "Ship the release notes",
      initialSetup: {
        lead: codex,
        builders: [{ ref: codex, strength: "standard" }],
        reviewers: [],
        rules: DEFAULT_TEAM_RULES,
      },
    });

    expect((within(dialog).getByLabelText("Goal") as HTMLTextAreaElement).value).toBe(
      "Ship the release notes",
    );
    expect(within(dialog).getByRole("button", { name: /^Lead gpt-6\.2-sol/ })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: /^Builder 2/ })).toBeNull();
  });
});
