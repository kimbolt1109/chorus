import {
  DEFAULT_PREFERENCES,
  type Device,
  type Preferences,
  type ProviderEntry,
  type ShellSnapshot,
} from "@chorus/core";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PreferencesProvider } from "@/features/sync/PreferencesProvider";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { applyThemePreference } from "@/features/theme/useTheme";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { SettingsView } from "./SettingsView";

function makeProviders(): ProviderEntry[] {
  return [
    {
      profile: {
        id: "claude",
        kind: "claude",
        label: "Claude",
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
        profileId: "claude",
        installed: true,
        version: "2.1.337",
        signedIn: "yes",
        binaryPath: "/usr/bin/claude",
        models: [
          {
            id: "opus-5.5",
            label: "opus-5.5",
            efforts: ["low", "high", "max"],
            defaultEffort: "high",
            quotaPool: null,
          },
        ],
        warnings: [],
        checkedAt: "2026-12-06T10:00:00.000Z",
      },
      quota: {
        profileId: "claude",
        windows: [
          {
            id: "w1",
            label: "5h window",
            usedPercent: 84,
            resetsAt: "2026-12-06T14:00:00.000Z",
            pool: null,
          },
        ],
        readAt: "2026-12-06T10:00:00.000Z",
        source: "cli-call",
      },
    },
    {
      profile: {
        id: "codex",
        kind: "codex",
        label: "Codex",
        binaryPath: null,
        enabled: true,
        lean: false,
        maxConcurrentSessions: 2,
      },
      capabilities: {
        permissionModes: ["ask", "full"],
        supportsInterrupt: true,
        supportsResume: true,
        supportsFork: false,
        supportsSteer: true,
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
        profileId: "codex",
        installed: true,
        version: "0.173.0",
        signedIn: "yes",
        binaryPath: "/usr/bin/codex",
        models: [
          {
            id: "gpt-6.2-sol",
            label: "gpt-6.2-sol",
            efforts: ["low", "medium", "high"],
            defaultEffort: "medium",
            quotaPool: null,
          },
        ],
        warnings: [],
        checkedAt: "2026-12-06T10:00:00.000Z",
      },
      quota: null,
    },
  ];
}

function makePreferences(): Preferences {
  const claude = { profileId: "claude", model: "opus-5.5" };
  const codex = { profileId: "codex", model: "gpt-6.2-sol" };
  return {
    ...DEFAULT_PREFERENCES,
    theme: "dark",
    teamDefaults: {
      conductor: claude,
      routing: {
        easy: [claude, codex],
        medium: [claude],
        hard: [codex],
        hardest: [claude],
        reviewers: [codex],
        judges: [claude],
      },
      maxParallel: 3,
      reviewersPerTask: 1,
      maxReviewRounds: 3,
      passScore: 80,
      requirePlanApproval: true,
      requireFinalApproval: true,
      checkCommand: "pnpm run test",
      usageCutoffPercent: 85,
    },
  };
}

async function mountSettings({
  prefs = makePreferences(),
  providers = makeProviders(),
  devicesResult = { ok: true as const, devices: [] as Device[] },
  section,
}: {
  prefs?: Preferences;
  providers?: ProviderEntry[];
  devicesResult?: { ok: true; devices: Device[] } | { ok: false; message: string };
  section?: string;
} = {}) {
  const fixture = rpcFixture();
  const shell: ShellSnapshot = {
    projects: [],
    threads: [],
    teamRuns: [],
    providers,
  };

  render(
    <RpcProvider client={fixture.client}>
      <PreferencesProvider>
        <ToastProvider>
          <SettingsView section={section} />
        </ToastProvider>
      </PreferencesProvider>
    </RpcProvider>,
  );

  await act(async () => {
    fixture.socket().open();
  });

  await act(async () => {
    for (const entry of fixture.frames) {
      if (entry.t === "sub" && entry.topic.kind === "shell") {
        fixture.socket().receive({ t: "snap", sub: entry.id, seq: 1, data: shell });
        fixture.socket().receive({ t: "sync", sub: entry.id, seq: 1 });
      }
      if (entry.t === "req" && entry.method === "preferences.get") {
        fixture.socket().receive({ t: "res", id: entry.id, ok: true, result: prefs });
      }
    }
  });

  await act(async () => {
    for (const entry of fixture.frames) {
      if (entry.t === "req" && entry.method === "devices.list") {
        if (devicesResult.ok) {
          fixture.socket().receive({
            t: "res",
            id: entry.id,
            ok: true,
            result: devicesResult.devices,
          });
        } else {
          fixture.socket().receive({
            t: "err",
            id: entry.id,
            error: { code: "INTERNAL", message: devicesResult.message },
          });
        }
      }
    }
  });

  return { ...fixture, user: userEvent.setup() };
}

describe("SettingsView", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    applyThemePreference("dark");
  });

  afterEach(() => {
    cleanup();
    history.replaceState(null, "", "/");
    localStorage.clear();
    applyThemePreference("dark");
    vi.restoreAllMocks();
  });

  it("wires ProviderCard Check/Quota busy states and enabled Switch", async () => {
    const providers = makeProviders();
    const { user, frames, socket, client } = await mountSettings({ providers });
    try {
      const claudeCard = screen.getByRole("article", { name: "Claude" });
      const checkBtn = within(claudeCard).getByRole("button", { name: /Check/ });
      await user.click(checkBtn);
      expect(checkBtn.getAttribute("aria-busy")).toBe("true");
      expect((checkBtn as HTMLButtonElement).disabled).toBe(true);

      const probeReq = frames.findLast((f) => f.t === "req" && f.method === "providers.probe");
      expect(probeReq?.t).toBe("req");
      if (probeReq?.t === "req") {
        act(() => socket().receive({ t: "res", id: probeReq.id, ok: true, result: providers[0]! }));
      }
      await waitFor(() => expect(checkBtn.getAttribute("aria-busy")).toBeNull());

      const quotaBtn = within(claudeCard).getByRole("button", { name: /Quota/ });
      await user.click(quotaBtn);
      expect(quotaBtn.getAttribute("aria-busy")).toBe("true");
      const quotaReq = frames.findLast(
        (f) => f.t === "req" && f.method === "providers.refreshQuota",
      );
      if (quotaReq?.t === "req") {
        act(() => socket().receive({ t: "res", id: quotaReq.id, ok: true, result: providers[0]! }));
      }
      await waitFor(() => expect(quotaBtn.getAttribute("aria-busy")).toBeNull());

      const enableSwitch = within(claudeCard).getByRole("switch", { name: "Enable Claude" });
      await user.click(enableSwitch);
      const saveReq = frames.findLast((f) => f.t === "req" && f.method === "providers.saveProfile");
      expect(saveReq?.t).toBe("req");
      if (saveReq?.t === "req") {
        expect((saveReq.params as { profile: { enabled: boolean } }).profile.enabled).toBe(false);
      }
    } finally {
      client.close();
    }
  });

  it("shows how many OpenCode vendors are connected and starts sign-in for another", async () => {
    const [claude, codex] = makeProviders();
    const opencode: ProviderEntry = {
      profile: {
        id: "opencode",
        kind: "acp",
        label: "OpenCode",
        binaryPath: null,
        enabled: true,
        flavor: "opencode",
        lean: false,
        maxConcurrentSessions: 2,
      },
      capabilities: { ...claude!.capabilities, permissionModes: ["auto", "plan"] },
      status: {
        profileId: "opencode",
        installed: true,
        version: "2.4.6",
        signedIn: "yes",
        binaryPath: "C:\\npm\\opencode.exe",
        models: [
          {
            id: "opencode-go/muse-ember-1.1-free",
            label: "muse-ember-1.1-free",
            efforts: [],
            quotaPool: null,
            group: "opencode-go",
          },
        ],
        groups: [
          { id: "opencode-go", label: "OpenCode Go", connected: true },
          { id: "deeprelay", label: "Deeprelay", connected: false },
        ],
        warnings: [],
        checkedAt: "2026-12-06T10:00:00.000Z",
      },
      quota: null,
    };
    const { user, frames, socket, client } = await mountSettings({
      providers: [claude!, codex!, opencode],
    });
    try {
      const card = screen.getByRole("article", { name: "OpenCode" });
      expect(within(card).getByText("Ready")).toBeTruthy();
      expect(within(card).getByText("1 of 2 vendors connected")).toBeTruthy();
      expect(within(card).getByText("opencode-go/muse-ember-1.1-free")).toBeTruthy();
      expect(
        within(screen.getByRole("article", { name: "Claude" })).queryByText(/vendors? connected/),
      ).toBeNull();

      await user.click(within(card).getByRole("button", { name: "Connect another" }));
      const signIn = frames.findLast((f) => f.t === "req" && f.method === "backends.signIn");
      expect(signIn?.t).toBe("req");
      if (signIn?.t === "req") {
        expect(signIn.params).toEqual({ cli: "opencode" });
        act(() =>
          socket().receive({
            t: "res",
            id: signIn.id,
            ok: true,
            result: { launched: true, message: "Opened a terminal to sign in to OpenCode." },
          }),
        );
      }
      expect(
        (await screen.findAllByText("Opened a terminal to sign in to OpenCode.")).length,
      ).toBeGreaterThan(0);
    } finally {
      client.close();
    }
  });

  it("shows a dozen model chips of a long catalogue until asked for all of them", async () => {
    const [claude, codex] = makeProviders();
    const long: ProviderEntry = {
      ...claude!,
      profile: { ...claude!.profile, id: "long", label: "Long list" },
      status: {
        ...claude!.status!,
        profileId: "long",
        models: Array.from({ length: 30 }, (_, index) => ({
          id: `model-${index + 1}`,
          label: `model-${index + 1}`,
          efforts: [],
          quotaPool: null,
        })),
      },
    };
    const { user, client } = await mountSettings({ providers: [claude!, codex!, long] });
    try {
      const card = screen.getByRole("article", { name: "Long list" });
      expect(card.querySelectorAll(".mchip")).toHaveLength(12);

      await user.click(within(card).getByRole("button", { name: "Show all 30 models" }));
      expect(card.querySelectorAll(".mchip")).toHaveLength(30);

      await user.click(within(card).getByRole("button", { name: "Show fewer models" }));
      expect(card.querySelectorAll(".mchip")).toHaveLength(12);
    } finally {
      client.close();
    }
  });

  it("supports 6-tier RoutingTableEditor reorder, add, and remove with single-item protection", async () => {
    const prefs = makePreferences();
    const { user, frames, socket, client } = await mountSettings({ prefs });
    try {
      expect(await screen.findByText(/close to the 85% cutoff/)).toBeTruthy();

      const moveLater = screen.getByRole("button", { name: "Move opus-5.5 later in Easy" });
      await user.click(moveLater);
      const reorderReq = frames.findLast((f) => f.t === "req" && f.method === "preferences.update");
      expect(reorderReq?.t).toBe("req");
      if (reorderReq?.t === "req") {
        const patch = (reorderReq.params as { patch: Partial<Preferences> }).patch;
        expect(patch.teamDefaults?.routing.easy.map((r) => r.profileId)).toEqual([
          "codex",
          "claude",
        ]);
        act(() =>
          socket().receive({
            t: "res",
            id: reorderReq.id,
            ok: true,
            result: { ...prefs, ...patch },
          }),
        );
      }

      const lastMediumRemove = screen.getByRole("button", {
        name: "Remove opus-5.5 from Medium",
      }) as HTMLButtonElement;
      expect(lastMediumRemove.disabled).toBe(true);

      const table = screen.getByRole("table", { name: "Routing table" });
      const addButtons = within(table).getAllByRole("button", { name: "Add" });
      await user.click(addButtons[1]!);
      await user.click(screen.getByRole("button", { name: "Model for Medium" }));
      await user.type(screen.getByRole("combobox", { name: "Search models" }), "gpt-6.2-sol");
      await user.keyboard("{Enter}");
      // The picker also saves the pick as a recent model; answer that save so the queued
      // team-defaults save behind it can go out.
      const recentReq = frames.findLast(
        (f) =>
          f.t === "req" &&
          f.method === "preferences.update" &&
          (f.params as { patch: Partial<Preferences> }).patch.recentModels !== undefined,
      );
      if (recentReq?.t === "req") {
        const recentPatch = (recentReq.params as { patch: Partial<Preferences> }).patch;
        act(() =>
          socket().receive({
            t: "res",
            id: recentReq.id,
            ok: true,
            result: { ...prefs, ...recentPatch },
          }),
        );
      }
      await user.click(screen.getByRole("button", { name: "Add model" }));

      const addReq = frames.findLast((f) => f.t === "req" && f.method === "preferences.update");
      expect(addReq?.t).toBe("req");
      if (addReq?.t === "req") {
        const patch = (addReq.params as { patch: Partial<Preferences> }).patch;
        expect(patch.teamDefaults?.routing.medium).toEqual([
          { profileId: "claude", model: "opus-5.5" },
          { profileId: "codex", model: "gpt-6.2-sol", effort: "medium" },
        ]);
      }
    } finally {
      client.close();
    }
  });

  it("creates and reverts a worker role difficulty routing override", async () => {
    const prefs = makePreferences();
    const { user, frames, socket, client } = await mountSettings({ prefs });
    try {
      await user.selectOptions(
        await screen.findByRole("combobox", { name: "Worker role" }),
        "research",
      );
      const easyRow = within(screen.getByRole("table", { name: "Routing table" })).getAllByRole(
        "row",
      )[0]!;
      await user.click(within(easyRow).getByRole("button", { name: "Customize" }));

      const customizeReq = frames.findLast(
        (f) => f.t === "req" && f.method === "preferences.update",
      );
      expect(customizeReq?.t).toBe("req");
      if (customizeReq?.t !== "req") throw new Error("Expected routing override save request");
      const patch = (customizeReq.params as { patch: Partial<Preferences> }).patch;
      expect(patch.teamDefaults?.routing.byKind?.research?.easy).toEqual(
        prefs.teamDefaults?.routing.easy,
      );
      act(() =>
        socket().receive({
          t: "res",
          id: customizeReq.id,
          ok: true,
          result: { ...prefs, ...patch },
        }),
      );

      await user.click(await within(easyRow).findByRole("button", { name: "Add" }));
      await user.click(within(easyRow).getByRole("button", { name: "Model for Easy" }));
      await user.type(screen.getByRole("combobox", { name: "Search models" }), "opus-5.5");
      await user.keyboard("{Enter}");
      const recentReq = frames.findLast(
        (f) =>
          f.t === "req" &&
          f.method === "preferences.update" &&
          (f.params as { patch: Partial<Preferences> }).patch.recentModels !== undefined,
      );
      if (recentReq?.t === "req") {
        const recentPatch = (recentReq.params as { patch: Partial<Preferences> }).patch;
        act(() =>
          socket().receive({
            t: "res",
            id: recentReq.id,
            ok: true,
            result: { ...prefs, ...recentPatch },
          }),
        );
      }
      await user.click(within(easyRow).getByRole("button", { name: "Add model" }));
      const addReq = frames.findLast((f) => f.t === "req" && f.method === "preferences.update");
      if (addReq?.t !== "req" || addReq.id === customizeReq.id) {
        throw new Error("Expected a request saving the added model");
      }
      const added = (addReq.params as { patch: Partial<Preferences> }).patch;
      const defaultEasy = prefs.teamDefaults?.routing.easy ?? [];
      expect(added.teamDefaults?.routing.easy).toEqual(defaultEasy);
      expect(added.teamDefaults?.routing.byKind?.research?.easy).toHaveLength(
        defaultEasy.length + 1,
      );
      act(() =>
        socket().receive({ t: "res", id: addReq.id, ok: true, result: { ...prefs, ...added } }),
      );

      await user.click(await screen.findByRole("button", { name: "Revert to inherited" }));
      const revertReq = frames.findLast((f) => f.t === "req" && f.method === "preferences.update");
      expect(revertReq?.t).toBe("req");
      if (revertReq?.t === "req") {
        const revertPatch = (revertReq.params as { patch: Partial<Preferences> }).patch;
        expect(revertPatch.teamDefaults?.routing.byKind?.research?.easy).toBeUndefined();
      }
    } finally {
      client.close();
    }
  });

  it("validates TeamDefaults numeric inputs on blur without mid-typing snapping", async () => {
    const prefs = makePreferences();
    const { user, frames, socket, client } = await mountSettings({ prefs });
    try {
      const passInput = (await screen.findByLabelText("Pass score")) as HTMLInputElement;
      await user.clear(passInput);
      expect(passInput.value).toBe("");
      expect(frames.filter((f) => f.t === "req" && f.method === "preferences.update")).toHaveLength(
        0,
      );

      await user.type(passInput, "150");
      await user.tab();
      expect(screen.getByText("Pass score must be between 0 and 100.")).toBeTruthy();
      expect(frames.filter((f) => f.t === "req" && f.method === "preferences.update")).toHaveLength(
        0,
      );

      await user.clear(passInput);
      await user.type(passInput, "92");
      await user.tab();
      const updateReq = frames.findLast((f) => f.t === "req" && f.method === "preferences.update");
      expect(updateReq?.t).toBe("req");
      if (updateReq?.t === "req") {
        const patch = (updateReq.params as { patch: Partial<Preferences> }).patch;
        expect(patch.teamDefaults?.passScore).toBe(92);
        act(() =>
          socket().receive({
            t: "res",
            id: updateReq.id,
            ok: true,
            result: { ...prefs, ...patch },
          }),
        );
      }
    } finally {
      client.close();
    }
  });

  it("picks the conductor with the model picker and saves the same patch as the old select", async () => {
    const prefs = makePreferences();
    const { user, frames, socket, client } = await mountSettings({ prefs });
    try {
      const trigger = await screen.findByRole("button", { name: /Conductor/ });
      expect(trigger.textContent).toContain("opus-5.5");
      await user.click(trigger);
      await user.type(screen.getByRole("combobox", { name: "Search models" }), "gpt-6.2-sol");
      await user.keyboard("{Enter}");

      await waitFor(() => {
        const req = frames.findLast(
          (f) =>
            f.t === "req" &&
            f.method === "preferences.update" &&
            (f.params as { patch: Partial<Preferences> }).patch.teamDefaults?.conductor
              ?.profileId === "codex",
        );
        expect(req).toBeTruthy();
      });
      const req = frames.findLast(
        (f) =>
          f.t === "req" &&
          f.method === "preferences.update" &&
          (f.params as { patch: Partial<Preferences> }).patch.teamDefaults?.conductor?.profileId ===
            "codex",
      );
      if (req?.t !== "req") throw new Error("expected a conductor save request");
      const patch = (req.params as { patch: Partial<Preferences> }).patch;
      expect(patch.teamDefaults?.conductor).toEqual({
        profileId: "codex",
        model: "gpt-6.2-sol",
      });
      act(() =>
        socket().receive({
          t: "res",
          id: req.id,
          ok: true,
          result: { ...prefs, ...patch },
        }),
      );
    } finally {
      client.close();
    }
  });

  it("updates document data-theme immediately and persists Theme preference including system", async () => {
    const prefs = makePreferences();
    const { user, frames, socket, client } = await mountSettings({ prefs });
    try {
      const lightBtn = await screen.findByRole("button", { name: "Light" });
      await user.click(lightBtn);
      expect(document.documentElement.dataset.theme).toBe("light");
      const req1 = frames.findLast((f) => f.t === "req" && f.method === "preferences.update");
      if (req1?.t === "req") {
        expect((req1.params as { patch: Partial<Preferences> }).patch.theme).toBe("light");
        act(() =>
          socket().receive({
            t: "res",
            id: req1.id,
            ok: true,
            result: { ...prefs, theme: "light" },
          }),
        );
      }

      const systemBtn = screen.getByRole("button", { name: "System" });
      await user.click(systemBtn);
      expect(document.documentElement.dataset.theme).toBeUndefined();
      expect(localStorage.getItem("chorus.theme")).toBe("system");
    } finally {
      client.close();
    }
  });

  it("surfaces devices.list errors with Retry, copies pairing code, and confirms device revoke", async () => {
    const { user, frames, socket, client } = await mountSettings({
      devicesResult: { ok: false, message: "Keyring locked" },
    });
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    try {
      expect(await screen.findByText("Keyring locked")).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "Retry" }));
      const listReq = frames.findLast((f) => f.t === "req" && f.method === "devices.list");
      expect(listReq?.t).toBe("req");
      if (listReq?.t === "req") {
        act(() =>
          socket().receive({
            t: "res",
            id: listReq.id,
            ok: true,
            result: [
              {
                id: "dev-1",
                name: "Pixel 9",
                createdAt: "2026-12-01T00:00:00.000Z",
                lastSeenAt: "2026-12-06T08:00:00.000Z",
              },
            ],
          }),
        );
      }
      expect(await screen.findByText("Pixel 9")).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "New pairing code" }));
      const pairReq = frames.findLast(
        (f) => f.t === "req" && f.method === "devices.createPairingCode",
      );
      if (pairReq?.t === "req") {
        act(() =>
          socket().receive({
            t: "res",
            id: pairReq.id,
            ok: true,
            result: {
              code: "K7Q-4XM",
              expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
              urls: ["http://100.84.12.7:4317/pair"],
            },
          }),
        );
      }
      expect(await screen.findByText("K7Q-4XM")).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "Copy code" }));
      expect(writeText).toHaveBeenCalledWith("K7Q-4XM");

      await user.click(screen.getByRole("button", { name: "Revoke" }));
      const dialog = screen.getByRole("dialog", { name: "Revoke Pixel 9?" });
      const confirm = within(dialog).getByRole("button", { name: "Revoke device" });
      expect(confirm.className).toContain("btn--danger-solid");
      await user.click(confirm);

      const revokeReq = frames.findLast((f) => f.t === "req" && f.method === "devices.revoke");
      if (revokeReq?.t === "req") {
        expect(revokeReq.params).toEqual({ deviceId: "dev-1" });
        act(() => socket().receive({ t: "res", id: revokeReq.id, ok: true, result: { ok: true } }));
      }
      await waitFor(() => expect(screen.queryByText("Pixel 9")).toBeNull());
    } finally {
      client.close();
    }
  });

  it("renders Lean team agents checked by default and saves exactly that key when switched off", async () => {
    const { user, frames, client } = await mountSettings({});
    try {
      const control = await screen.findByRole("switch", { name: /Lean team agents/ });
      expect(control.getAttribute("aria-checked")).toBe("true");
      await user.click(control);
      const req = frames.findLast(
        (f) =>
          f.t === "req" &&
          f.method === "preferences.update" &&
          (f.params as { patch: Partial<Preferences> }).patch.leanTeamAgents !== undefined,
      );
      expect(req?.t).toBe("req");
      if (req?.t === "req") {
        expect(req.params).toEqual({ patch: { leanTeamAgents: false } });
      }
    } finally {
      client.close();
    }
  });

  it("renders every settings section, updates route on click, and shows EmptyState with zero providers", async () => {
    const { user, client } = await mountSettings({ providers: [], section: "routing" });
    try {
      const nav = screen.getByRole("navigation", { name: "Settings sections" });
      const links = within(nav).getAllByRole("link");
      expect(links.map((link) => link.textContent)).toEqual([
        "Providers and backends",
        "Groups",
        "Routing",
        "Team defaults",
        "Appearance and behaviour",
        "Shortcuts",
        "Remote access",
        "Data and maintenance",
        "About and updates",
      ]);
      expect(within(nav).getByRole("link", { name: "Routing" }).getAttribute("aria-current")).toBe(
        "location",
      );
      await user.click(within(nav).getByRole("link", { name: "Remote access" }));
      expect(location.pathname).toBe("/settings/remote");
      expect(screen.getByRole("heading", { name: "No providers configured" })).toBeTruthy();
    } finally {
      client.close();
    }
  });
});
