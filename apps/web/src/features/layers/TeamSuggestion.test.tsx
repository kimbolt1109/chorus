import {
  DEFAULT_PREFERENCES,
  recommendGroup,
  type Group,
  type ModelScorecardEntry,
  type Preferences,
  type ProviderEntry,
} from "@chorus/core";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { demoBackendCall } from "@/features/demo/demoBackends";
import { createDemoData } from "@/features/demo/demoData";
import { withDemoOpenCode } from "@/features/demo/demoModels";
import { NewTeamRunOpenerContext } from "@/features/shell/creation/useNewTeamRunOpener";
import { PreferencesContext, type PreferencesContextValue } from "@/features/sync/usePreferences";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { TeamSuggestion } from "./TeamSuggestion";

afterEach(cleanup);

const PROVIDERS = withDemoOpenCode(createDemoData().shell).providers;
const SCORECARD = (
  demoBackendCall("orchestration.scorecard", {}) as { entries: ModelScorecardEntry[] }
).entries;

type Update = (patch: Partial<Preferences>) => Promise<Preferences>;

function mount(options: {
  providers?: readonly ProviderEntry[];
  scorecard?: readonly ModelScorecardEntry[] | null;
  preferences?: Partial<Preferences>;
  update?: Update;
  openNewTeamRun?: () => void;
}) {
  const preferences = { ...DEFAULT_PREFERENCES, ...options.preferences };
  const update: Update = options.update ?? vi.fn(async (patch) => ({ ...preferences, ...patch }));
  const value: PreferencesContextValue = {
    preferences,
    ready: true,
    error: null,
    reload: async () => undefined,
    updatePreferences: update,
  };
  const tree = (providers: readonly ProviderEntry[], scorecard: typeof options.scorecard) => (
    <Wrap value={value} openNewTeamRun={options.openNewTeamRun}>
      <TeamSuggestion providers={providers} scorecard={scorecard ?? null} />
    </Wrap>
  );
  const view = render(tree(options.providers ?? PROVIDERS, options.scorecard));
  return {
    update,
    user: userEvent.setup(),
    rerender: (providers: readonly ProviderEntry[], scorecard?: readonly ModelScorecardEntry[]) =>
      view.rerender(tree(providers, scorecard)),
  };
}

function Wrap({
  value,
  children,
  openNewTeamRun,
}: {
  value: PreferencesContextValue;
  children: ReactNode;
  openNewTeamRun?: () => void;
}) {
  return (
    <PreferencesContext value={value}>
      <NewTeamRunOpenerContext value={openNewTeamRun ?? null}>
        <ToastProvider>{children}</ToastProvider>
      </NewTeamRunOpenerContext>
    </PreferencesContext>
  );
}

function suggestion(): Group {
  const { group } = recommendGroup({ providers: PROVIDERS, scorecard: SCORECARD });
  if (group === null) throw new Error("The demo providers should give a suggestion.");
  return group;
}

describe("Suggest a team", () => {
  it("shows only the notes when no connected provider has a model", () => {
    mount({ providers: [] });
    const card = screen.getByRole("region", { name: /^Suggest a team/ });
    expect(within(card).getByText("Nothing to suggest yet")).toBeTruthy();
    expect(within(card).getByText("No connected provider lists a model yet.")).toBeTruthy();
    expect(within(card).queryByRole("table")).toBeNull();
    expect(within(card).queryByRole("button")).toBeNull();
    expect(within(card).queryByText("Why")).toBeNull();
    expect(within(card).queryByText(/Ready for/)).toBeNull();
  });

  it("lists the suggested seats, why, and what the team can run", () => {
    mount({ scorecard: SCORECARD });
    const card = screen.getByRole("region", { name: /^Suggest a team/ });
    expect(within(card).getByText("4 models from your connected tools")).toBeTruthy();

    const table = within(card).getByRole("table", { name: "Suggested seats" });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(5);
    const lead = rows[1] as HTMLElement;
    expect(within(lead).getByText("opus-5.5")).toBeTruthy();
    expect(within(lead).getByText(/^Claude/)).toBeTruthy();
    expect(within(lead).getByText("Lead")).toBeTruthy();
    expect(within(lead).getByText("Builder")).toBeTruthy();
    expect(within(lead).getByText("Heavy")).toBeTruthy();
    const codex = rows.find(
      (row) => within(row).queryByText("gpt-6.2-sol") !== null,
    ) as HTMLElement;
    for (const seat of ["Reviewer", "Judge", "Voice"]) {
      expect(within(codex).getByText(seat)).toBeTruthy();
    }
    // A third provider builds, so the provider that reviews is not also a builder.
    expect(within(codex).queryByText("Builder")).toBeNull();

    const why = within(card).getByRole("list", { name: "Why this team" });
    expect(within(why).getAllByRole("listitem").length).toBeGreaterThanOrEqual(4);
    expect(within(why).getByText(/Lead and builder: opus-5.5 on Claude/)).toBeTruthy();
    expect(within(card).getByText("Ready for a team run, a council and fugu.")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Use this team" })).toBeTruthy();
  });

  it("weighs past scores once the scorecard arrives, and again when a provider goes", () => {
    const view = mount({ scorecard: null });
    const why = () => screen.getByRole("list", { name: "Why this team" }).textContent ?? "";
    expect(why()).not.toContain("scores 91 on past tasks");

    view.rerender(PROVIDERS, SCORECARD);
    expect(why()).toContain("scores 91 on past tasks");

    view.rerender(
      PROVIDERS.filter((entry) => entry.profile.id !== "codex"),
      SCORECARD,
    );
    expect(why()).not.toContain("gpt-6.2-sol");
    expect(screen.getByRole("table", { name: "Suggested seats" }).textContent).not.toContain(
      "gpt-6.2-sol",
    );
  });

  it("leaves out a tool that is at its usage limit and says why", () => {
    const atLimit = (entry: ProviderEntry): ProviderEntry =>
      entry.quota === null
        ? entry
        : {
            ...entry,
            quota: {
              ...entry.quota,
              windows: entry.quota.windows.map((window) => ({ ...window, usedPercent: 100 })),
            },
          };
    mount({
      scorecard: SCORECARD,
      providers: PROVIDERS.map((entry) => (entry.profile.id === "codex" ? atLimit(entry) : entry)),
    });
    const card = screen.getByRole("region", { name: /^Suggest a team/ });

    const why = within(card).getByRole("list", { name: "Why this team" });
    expect(
      within(why).getByText("Codex is at 100% of its Weekly window, so it is left out."),
    ).toBeTruthy();
    const table = within(card).getByRole("table", { name: "Suggested seats" });
    expect(table.textContent).not.toContain("Codex");
    expect(table.textContent).not.toContain("gpt-6.2-sol");
    expect(within(table).getByText("opus-5.5")).toBeTruthy();
  });

  it("saves the group and makes it the default when you use the team", async () => {
    const existing = { ...suggestion(), id: "mine", name: "Mine" };
    existing.members = existing.members.slice(0, 1);
    const view = mount({
      scorecard: SCORECARD,
      preferences: { groups: [existing], defaultGroupId: "mine" },
    });

    await view.user.click(screen.getByRole("button", { name: "Use this team" }));

    expect(view.update).toHaveBeenCalledTimes(1);
    const patch = (view.update as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Pick<
      Preferences,
      "groups" | "defaultGroupId"
    >;
    expect(Object.keys(patch).sort()).toEqual(["defaultGroupId", "groups"]);
    expect(patch.groups).toHaveLength(2);
    expect(patch.groups[0]).toEqual(existing);
    const saved = patch.groups[1] as Group;
    expect(saved.name).toBe("Chief's suggestion");
    expect(saved.id).not.toBe("chief-suggestion");
    expect(patch.defaultGroupId).toBe(saved.id);
    const wanted = suggestion();
    expect(saved.members.map((member) => [member.ref, member.seats, member.strength])).toEqual(
      wanted.members.map((member) => [member.ref, member.seats, member.strength]),
    );
    expect(saved.policy).toEqual(wanted.policy);
    expect(new Set(saved.members.map((member) => member.id)).size).toBe(saved.members.length);

    expect(await screen.findByText("Chief's suggestion saved")).toBeTruthy();
    expect(screen.getByText("It is now your default team.")).toBeTruthy();
  });

  it("says In use instead of the button when a saved group already has these models and seats", () => {
    const saved = { ...suggestion(), id: "saved-twin", name: "Renamed in Settings" };
    mount({ scorecard: SCORECARD, preferences: { groups: [saved], defaultGroupId: "saved-twin" } });
    const card = screen.getByRole("region", { name: /^Suggest a team/ });
    expect(within(card).getByText("In use")).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Use this team" })).toBeNull();
    expect(within(card).getByRole("table", { name: "Suggested seats" })).toBeTruthy();
  });

  it("keeps the card and offers the button again when the save fails", async () => {
    const update = vi.fn<Update>().mockRejectedValueOnce(new Error("Disk is full"));
    const view = mount({ scorecard: SCORECARD, update });

    await view.user.click(screen.getByRole("button", { name: "Use this team" }));

    expect(await screen.findByText("Could not save the team")).toBeTruthy();
    expect(screen.getByText("Disk is full")).toBeTruthy();
    expect(screen.getByRole("table", { name: "Suggested seats" })).toBeTruthy();
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Use this team" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(screen.queryByText("In use")).toBeNull();
  });

  it("opens a new team run next to In use", async () => {
    const openNewTeamRun = vi.fn();
    const saved = { ...suggestion(), id: "saved-twin", name: "Renamed in Settings" };
    const view = mount({
      scorecard: SCORECARD,
      preferences: { groups: [saved], defaultGroupId: "saved-twin" },
      openNewTeamRun,
    });
    const card = screen.getByRole("region", { name: /^Suggest a team/ });
    expect(within(card).getByText("In use")).toBeTruthy();
    await view.user.click(within(card).getByRole("button", { name: "Start a team run" }));
    expect(openNewTeamRun).toHaveBeenCalledTimes(1);
  });
});
