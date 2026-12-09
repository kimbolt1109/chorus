import {
  DEFAULT_PREFERENCES,
  GroupSchema,
  compileGroup,
  type Group,
  type Preferences,
  type ShellSnapshot,
} from "@chorus/core";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { demoCouncilCall } from "@/features/demo/demoCouncil";
import { createDemoData } from "@/features/demo/demoData";
import { withDemoOpenCode } from "@/features/demo/demoModels";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { PreferencesContext } from "@/features/sync/usePreferences";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { TodayComposer } from "./TodayComposer";

// Each test drives menus and a scripted socket; a busy machine must not time them out.
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
  history.replaceState(null, "", "/");
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

const member = (
  id: string,
  profileId: string,
  model: string,
  seats: Group["members"][number]["seats"],
) => ({ id, ref: { profileId, model }, seats, strength: "standard" as const, lens: null });

/** Runs a council and a team: a lead, three voices, a builder and a reviewer on another tool. */
const TRIO = GroupSchema.parse({
  id: "trio",
  name: "Trio",
  policy: {},
  members: [
    member("trio-1", "claude", "opus-5.5", ["lead", "voice"]),
    member("trio-2", "codex", "gpt-6.2-sol", ["voice", "builder"]),
    member("trio-3", "agy", "gemini-4-neon-high", ["voice", "reviewer"]),
  ],
});

/** Cannot run a council (one voice) or a team (nobody to review). */
const DUO = GroupSchema.parse({
  id: "duo",
  name: "Duo",
  policy: {},
  members: [
    member("duo-1", "claude", "opus-5.5", ["lead", "voice"]),
    member("duo-2", "codex", "gpt-6.2-sol", ["builder"]),
  ],
});

const COUNCIL_REASON = "Needs at least two available voice models.";
const TEAM_REASON = "Needs an available reviewer on a different provider than a builder.";

function mountComposer(
  options: { preferences?: Partial<Preferences>; shell?: ShellSnapshot } = {},
) {
  const rig = rpcFixture();
  const newThread = vi.fn();
  const preferences: Preferences = {
    ...DEFAULT_PREFERENCES,
    groups: [TRIO, DUO],
    defaultGroupId: "trio",
    ...options.preferences,
  };
  act(() => rig.socket().open());
  render(
    <RpcProvider client={rig.client}>
      <PreferencesContext
        value={{
          preferences,
          ready: true,
          error: null,
          reload: async () => undefined,
          updatePreferences: async () => preferences,
        }}
      >
        <TodayComposer
          shell={options.shell ?? createDemoData().shell}
          newThread={newThread}
          newThreadShortcut="Mod+Alt+N"
        />
      </PreferencesContext>
    </RpcProvider>,
  );
  const requests = (method: string) =>
    rig.frames.filter((frame) => frame.t === "req" && frame.method === method);
  const lastRequest = (method: string) => {
    const request = requests(method).at(-1);
    if (request?.t !== "req") throw new Error(`No ${method} request was sent`);
    return request;
  };
  const answer = (method: string, result: unknown) => {
    const request = lastRequest(method);
    act(() => rig.socket().receive({ t: "res", id: request.id, ok: true, result }));
  };
  const fail = (method: string, message: string) => {
    const request = lastRequest(method);
    act(() =>
      rig.socket().receive({ t: "err", id: request.id, error: { code: "validation", message } }),
    );
  };
  return { ...rig, newThread, requests, lastRequest, answer, fail, user: userEvent.setup() };
}

type Mounted = ReturnType<typeof mountComposer>;

async function pick(mounted: Mounted, picker: string, option: RegExp | string) {
  await mounted.user.click(screen.getByRole("button", { name: new RegExp(`^${picker}: `) }));
  await mounted.user.click(
    within(screen.getByRole("listbox", { name: picker })).getByRole("option", { name: option }),
  );
}

async function write(mounted: Mounted, text: string) {
  await mounted.user.type(screen.getByRole("textbox", { name: "What do you want done?" }), text);
}

function shellWithProject(): ShellSnapshot {
  return createDemoData().shell;
}

describe("Today composer", () => {
  it("starts a Solo thread in the project with the first message, then opens it", async () => {
    const mounted = mountComposer();
    await write(mounted, "Fix rounding in ledger export");
    await mounted.user.click(screen.getByRole("button", { name: "Send" }));

    expect(mounted.lastRequest("threads.create").params).toEqual({
      projectId: "chorus",
      profileId: "claude",
      model: { model: "opus-5.5" },
      mode: "ask",
      title: "Fix rounding in ledger export",
      worktree: null,
      message: { text: "Fix rounding in ledger export", attachments: [] },
    });
    mounted.answer("threads.create", { ...shellWithProject().threads[0], id: "fresh thread" });
    await waitFor(() => expect(location.pathname).toBe("/t/fresh%20thread"));
  });

  it("starts Solo with the model, effort and project the owner picked", async () => {
    const mounted = mountComposer();
    await pick(mounted, "Project", /ledgerline/);
    await mounted.user.click(screen.getByRole("button", { name: /^Model: / }));
    await mounted.user.click(screen.getByRole("button", { name: "gpt-6.2-sol, high effort" }));
    await write(mounted, "Review the totals");
    await mounted.user.click(screen.getByRole("button", { name: "Send" }));

    expect(mounted.lastRequest("threads.create").params).toMatchObject({
      projectId: "ledgerline",
      profileId: "codex",
      model: { model: "gpt-6.2-sol", effort: "high" },
      worktree: null,
    });
  });

  it("finds a model from any tool by search and starts Solo on it", async () => {
    const mounted = mountComposer({ shell: withDemoOpenCode(createDemoData().shell) });
    await mounted.user.click(screen.getByRole("button", { name: /^Model: / }));
    await mounted.user.type(screen.getByRole("combobox", { name: "Search models" }), "kimi");
    await mounted.user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Model: kimi-k2.5" })).toBeTruthy();
    await write(mounted, "Summarise the changelog");
    await mounted.user.click(screen.getByRole("button", { name: "Send" }));

    expect(mounted.lastRequest("threads.create").params).toMatchObject({
      profileId: "opencode",
      model: { model: "opencode-go/kimi-k2.5" },
    });
  });

  it("starts Solo in Scratch with no project", async () => {
    const mounted = mountComposer();
    await pick(mounted, "Project", /^Scratch/);
    expect(screen.getByRole("button", { name: "Project: Scratch" })).toBeTruthy();
    await write(mounted, "Try something out");
    await mounted.user.click(screen.getByRole("button", { name: "Send" }));

    expect(mounted.lastRequest("threads.create").params).toMatchObject({
      projectId: null,
      worktree: null,
    });
  });

  it("starts a council with the question, the default group and the Council format, then opens the room", async () => {
    const mounted = mountComposer();
    await pick(mounted, "Mode", /^Council/);
    expect(screen.getByRole("button", { name: "Group: Trio" })).toBeTruthy();
    await write(mounted, "Should the event store move to WAL mode?");
    await mounted.user.click(screen.getByRole("button", { name: "Send" }));

    expect(mounted.lastRequest("councils.start").params).toEqual({
      question: "Should the event store move to WAL mode?",
      projectId: "chorus",
      groupId: "trio",
      format: "council",
    });
    mounted.answer("councils.start", {
      ...(demoCouncilCall("councils.get", { councilId: "wal" }, {}) as { council: object }).council,
      id: "fresh-council",
    });
    await waitFor(() => expect(location.pathname).toBe("/council/fresh-council"));
  });

  it("starts a team run with the goal and the group compiled to team options, then opens the run", async () => {
    const mounted = mountComposer();
    await pick(mounted, "Mode", /^Team/);
    await write(mounted, "Resume and backpressure for the event stream");
    await mounted.user.click(screen.getByRole("button", { name: "Send" }));

    expect(mounted.lastRequest("teams.create").params).toEqual({
      projectId: "chorus",
      goal: "Resume and backpressure for the event stream",
      options: compileGroup(TRIO),
    });
    const run = createDemoData().teams[0]?.run;
    mounted.answer("teams.create", { ...run, id: "fresh-run" });
    await waitFor(() => expect(location.pathname).toBe("/team/fresh-run"));
  });

  it("shows a group that cannot run the mode, disabled with its reason, and does not choose it", async () => {
    const mounted = mountComposer();
    await pick(mounted, "Mode", /^Council/);
    await mounted.user.click(screen.getByRole("button", { name: "Group: Trio" }));
    const duo = within(screen.getByRole("listbox", { name: "Group" })).getByRole("option", {
      name: /Duo/,
    });
    expect(duo.getAttribute("aria-disabled")).toBe("true");
    expect(within(duo).getByText(COUNCIL_REASON)).toBeTruthy();
    await mounted.user.click(duo);
    expect(screen.getByRole("listbox", { name: "Group" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Group: Trio" })).toBeTruthy();
  });

  it("gives a group's team reason in Team mode and falls back to the first ready group", async () => {
    const mounted = mountComposer({ preferences: { defaultGroupId: "duo" } });
    await pick(mounted, "Mode", /^Team/);
    expect(screen.getByRole("button", { name: "Group: Trio" })).toBeTruthy();
    await mounted.user.click(screen.getByRole("button", { name: "Group: Trio" }));
    const duo = within(screen.getByRole("listbox", { name: "Group" })).getByRole("option", {
      name: /Duo/,
    });
    expect(within(duo).getByText(TEAM_REASON)).toBeTruthy();
  });

  it("does not send while no group can run the mode, and says why", async () => {
    const mounted = mountComposer({ preferences: { groups: [DUO], defaultGroupId: "duo" } });
    await pick(mounted, "Mode", /^Council/);
    await write(mounted, "Which queue?");
    expect(screen.getByText(/No saved group can run a council right now/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    expect(mounted.requests("councils.start")).toHaveLength(0);
  });

  it("says no group is saved and links to Settings, Groups, and still starts with the server's defaults", async () => {
    const mounted = mountComposer({ preferences: { groups: [], defaultGroupId: null } });
    await pick(mounted, "Mode", /^Council/);
    const link = screen.getByRole("link", { name: /Settings → Groups/ });
    expect(link.getAttribute("href")).toBe("/settings/groups");
    expect(screen.getByText(/No group is saved yet/)).toBeTruthy();
    await write(mounted, "Which queue?");
    await mounted.user.click(screen.getByRole("button", { name: "Send" }));
    expect(mounted.lastRequest("councils.start").params).toEqual({
      question: "Which queue?",
      projectId: "chorus",
      groupId: null,
      format: "council",
    });
  });

  it("keeps a team run in a project: Scratch is shown but cannot be chosen", async () => {
    const mounted = mountComposer();
    await pick(mounted, "Project", /^Scratch/);
    await pick(mounted, "Mode", /^Team/);
    expect(screen.getByRole("button", { name: "Project: chorus" })).toBeTruthy();
    await mounted.user.click(screen.getByRole("button", { name: "Project: chorus" }));
    const scratch = within(screen.getByRole("listbox", { name: "Project" })).getByRole("option", {
      name: /^Scratch/,
    });
    expect(scratch.getAttribute("aria-disabled")).toBe("true");
    expect(within(scratch).getByText("A team run needs a project.")).toBeTruthy();
  });

  it("keeps the text and shows the error inline when starting fails", async () => {
    const mounted = mountComposer();
    await write(mounted, "Fix rounding");
    await mounted.user.click(screen.getByRole("button", { name: "Send" }));
    mounted.fail("threads.create", "Claude is not signed in.");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Claude is not signed in.");
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Fix rounding");
    expect(location.pathname).toBe("/");
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
  });

  it("sends on Enter and breaks the line on Shift+Enter", async () => {
    const mounted = mountComposer();
    const box = screen.getByRole("textbox", {
      name: "What do you want done?",
    }) as HTMLTextAreaElement;
    await mounted.user.type(box, "first{Shift>}{Enter}{/Shift}second");
    expect(box.value).toBe("first\nsecond");
    expect(mounted.requests("threads.create")).toHaveLength(0);

    await mounted.user.keyboard("{Enter}");
    expect(mounted.lastRequest("threads.create").params).toMatchObject({
      message: { text: "first\nsecond", attachments: [] },
    });
  });

  it("follows the send key preference: Enter is a new line and Ctrl+Enter sends", async () => {
    const mounted = mountComposer({ preferences: { sendKey: "mod-enter" } });
    const box = screen.getByRole("textbox", {
      name: "What do you want done?",
    }) as HTMLTextAreaElement;
    await mounted.user.type(box, "one{Enter}two");
    expect(box.value).toBe("one\ntwo");
    expect(mounted.requests("threads.create")).toHaveLength(0);

    await mounted.user.keyboard("{Control>}{Enter}{/Control}");
    expect(mounted.requests("threads.create")).toHaveLength(1);
  });

  it("does not send an empty request", async () => {
    const mounted = mountComposer();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    await mounted.user.type(screen.getByRole("textbox"), "   {Enter}");
    expect(mounted.requests("threads.create")).toHaveLength(0);
  });

  it("keeps the full New thread dialog one click away under More options", async () => {
    const mounted = mountComposer();
    const more = screen.getByRole("button", { name: /^More options/ });
    expect(more.getAttribute("aria-keyshortcuts")).toBe("Control+Alt+N");
    await mounted.user.click(more);
    expect(mounted.newThread).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Send later" }).getAttribute("href")).toBe("/timers");
  });
});
