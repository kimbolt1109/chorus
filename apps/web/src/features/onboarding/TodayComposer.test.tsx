import {
  DEFAULT_PREFERENCES,
  type Council,
  type CouncilSeat,
  type ModelRef,
  type Preferences,
  type ShellSnapshot,
} from "@chorus/core";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { demoCouncilCall } from "@/features/demo/demoCouncil";
import { createDemoData } from "@/features/demo/demoData";
import { withDemoOpenCode } from "@/features/demo/demoModels";
import {
  NewTeamRunOpenerContext,
  type OpenNewTeamRun,
} from "@/features/shell/creation/useNewTeamRunOpener";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { PreferencesContext } from "@/features/sync/usePreferences";
import { setupFromOptions, setupToOptions } from "@/features/team-setup/teamSetup";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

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

const CLAUDE = { profileId: "claude", model: "opus-5.5" };
const AGY = { profileId: "agy", model: "gemini-4-neon-high" };

/** A past council that sat the given voices, the first one chairing. */
function pastCouncil(voices: ModelRef[]): Council {
  const seat = (role: CouncilSeat["role"], model: ModelRef, label: string): CouncilSeat => ({
    seatId: `seat-${label}`,
    label,
    role,
    model,
    lens: null,
    threadId: null,
    status: "done",
    absentReason: null,
  });
  const base = (demoCouncilCall("councils.get", { councilId: "wal" }, {}) as { council: Council })
    .council;
  return {
    ...base,
    createdAt: "2026-12-12T09:00:00Z",
    seats: [
      ...voices.map((voice, index) => seat("voice", voice, String.fromCharCode(65 + index))),
      seat("chair", voices[0] ?? CLAUDE, "chair"),
    ],
  };
}

function mountComposer(
  options: {
    preferences?: Partial<Preferences>;
    shell?: ShellSnapshot;
    openTeamRun?: OpenNewTeamRun;
  } = {},
) {
  const rig = rpcFixture();
  const newThread = vi.fn();
  const preferences: Preferences = { ...DEFAULT_PREFERENCES, ...options.preferences };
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
        <ToastProvider>
          <NewTeamRunOpenerContext value={options.openTeamRun ?? null}>
            <TodayComposer
              shell={options.shell ?? createDemoData().shell}
              newThread={newThread}
              newThreadShortcut="Mod+Alt+N"
            />
          </NewTeamRunOpenerContext>
        </ToastProvider>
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

  it("starts a council on the last council's seats, in the Council format, then opens the room", async () => {
    const mounted = mountComposer();
    mounted.answer("councils.list", { councils: [pastCouncil([AGY, CLAUDE])] });
    await pick(mounted, "Mode", /^Council/);
    expect(
      screen.getByRole("button", {
        name: "Council: 2 voices · chair Gemini 4 Neon High. Change the seats",
      }),
    ).toBeTruthy();
    await write(mounted, "Should the event store move to WAL mode?");
    await mounted.user.click(screen.getByRole("button", { name: "Send" }));

    expect(mounted.lastRequest("councils.start").params).toEqual({
      question: "Should the event store move to WAL mode?",
      projectId: "chorus",
      format: "council",
      voices: [{ model: AGY }, { model: CLAUDE }],
      chair: AGY,
    });
    mounted.answer("councils.start", {
      ...(demoCouncilCall("councils.get", { councilId: "wal" }, {}) as { council: object }).council,
      id: "fresh-council",
    });
    await waitFor(() => expect(location.pathname).toBe("/council/fresh-council"));
  });

  it("starts a team run with the last run's team, then opens the run", async () => {
    const mounted = mountComposer();
    await pick(mounted, "Mode", /^Team/);
    expect(screen.getByRole("button", { name: /^Team: Lead Opus 5\.5 · 3 builders/ })).toBeTruthy();
    await write(mounted, "Resume and backpressure for the event stream");
    await mounted.user.click(screen.getByRole("button", { name: "Send" }));

    const lastRun = createDemoData().shell.teamRuns[0];
    if (lastRun === undefined) throw new Error("the demo shell has a team run");
    expect(mounted.lastRequest("teams.create").params).toEqual({
      projectId: "chorus",
      goal: "Resume and backpressure for the event stream",
      options: setupToOptions(setupFromOptions(lastRun.options)),
    });
    const run = createDemoData().teams[0]?.run;
    mounted.answer("teams.create", { ...run, id: "fresh-run" });
    await waitFor(() => expect(location.pathname).toBe("/team/fresh-run"));
  });

  it("opens the New team run window with the goal, project and team to change who works", async () => {
    const openTeamRun = vi.fn();
    const mounted = mountComposer({ openTeamRun });
    await pick(mounted, "Mode", /^Team/);
    await write(mounted, "Ship the release notes");
    await mounted.user.click(screen.getByRole("button", { name: /^Team: .*Change the team$/ }));

    const lastRun = createDemoData().shell.teamRuns[0];
    if (lastRun === undefined) throw new Error("the demo shell has a team run");
    expect(openTeamRun).toHaveBeenCalledWith({
      projectId: "chorus",
      goal: "Ship the release notes",
      setup: setupFromOptions(lastRun.options),
    });
  });

  it("opens the New council sheet with the question to change the seats", async () => {
    const mounted = mountComposer();
    await pick(mounted, "Mode", /^Council/);
    await write(mounted, "Which queue?");
    await mounted.user.click(screen.getByRole("button", { name: /^Council: .*Change the seats$/ }));

    const sheet = screen.getByRole("dialog", { name: "New council" });
    expect((within(sheet).getByLabelText("Question") as HTMLTextAreaElement).value).toBe(
      "Which queue?",
    );
  });

  it("does not send a council while a seat cannot answer, and says why", async () => {
    const shell = createDemoData().shell;
    const providers = shell.providers.map((entry) =>
      entry.profile.id === "agy"
        ? { ...entry, profile: { ...entry.profile, enabled: false } }
        : entry,
    );
    const mounted = mountComposer({ shell: { ...shell, providers } });
    mounted.answer("councils.list", { councils: [pastCouncil([CLAUDE, AGY])] });
    await pick(mounted, "Mode", /^Council/);
    await write(mounted, "Which queue?");

    expect(
      screen.getByText(
        "Voice 2 can't answer: Antigravity is turned off. Change the seats to start.",
      ),
    ).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    expect(mounted.requests("councils.start")).toHaveLength(0);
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
