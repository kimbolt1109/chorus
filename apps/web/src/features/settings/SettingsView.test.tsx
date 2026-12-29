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

  it("says on each account what a lean profile does with a hook that can stop a tool", async () => {
    const { client } = await mountSettings({ providers: makeProviders() });
    try {
      const claude = within(screen.getByRole("article", { name: "Claude" }));
      const codex = within(screen.getByRole("article", { name: "Codex" }));

      expect(
        claude.getByText(/no saved allow rule counts, so an approval lasts one session/),
      ).toBeTruthy();
      expect(codex.getByText(/If a hook can stop a tool, all hooks stay/)).toBeTruthy();
      expect(codex.queryByText(/allow rule/)).toBeNull();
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

  it("connects a phone: turns phone access on, then shows a code to scan and a link that carries it", async () => {
    const prefs = makePreferences();
    const { user, frames, socket, client } = await mountSettings({ prefs, section: "remote" });
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    try {
      const pair = await screen.findByRole("group", { name: "Pair a device" });
      await user.click(within(pair).getByRole("button", { name: "Connect a phone" }));

      const save = frames.findLast((f) => f.t === "req" && f.method === "preferences.update");
      if (save?.t !== "req") throw new Error("expected phone access to be saved");
      const patch = (save.params as { patch: Partial<Preferences> }).patch;
      expect(patch).toEqual({ remote: { enabled: true, host: "0.0.0.0", port: 4317 } });
      expect(frames.some((f) => f.t === "req" && f.method === "devices.createPairingCode")).toBe(
        false,
      );
      await act(async () => {
        socket().receive({ t: "res", id: save.id, ok: true, result: { ...prefs, ...patch } });
      });

      await waitFor(() =>
        expect(frames.some((f) => f.t === "req" && f.method === "devices.createPairingCode")).toBe(
          true,
        ),
      );
      const codeReq = frames.findLast(
        (f) => f.t === "req" && f.method === "devices.createPairingCode",
      );
      if (codeReq?.t !== "req") throw new Error("expected a pairing code request");
      act(() =>
        socket().receive({
          t: "res",
          id: codeReq.id,
          ok: true,
          result: {
            code: "K7Q-4XM",
            expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
            urls: ["http://127.0.0.1:4317/pair", "http://192.168.1.20:4317/pair"],
          },
        }),
      );

      expect(
        await within(pair).findByRole("img", { name: "Pairing link for your phone, as a QR code" }),
      ).toBeTruthy();
      expect(within(pair).getByText("K7Q-4XM")).toBeTruthy();
      const link = within(pair).getByRole("link", { name: "http://192.168.1.20:4317/pair" });
      expect(link.getAttribute("href")).toBe("http://192.168.1.20:4317/pair?code=K7Q-4XM");
      expect(within(pair).queryByText(/only works on this computer/)).toBeNull();
      await user.click(within(pair).getByRole("button", { name: "Copy link" }));
      expect(writeText).toHaveBeenCalledWith("http://192.168.1.20:4317/pair?code=K7Q-4XM");
      expect(within(pair).getByRole("button", { name: "Turn off phone access" })).toBeTruthy();
    } finally {
      client.close();
    }
  });

  it("keeps phone access off and says why when it cannot be turned on", async () => {
    const { user, frames, socket, client } = await mountSettings({ section: "remote" });
    try {
      const pair = await screen.findByRole("group", { name: "Pair a device" });
      await user.click(within(pair).getByRole("button", { name: "Connect a phone" }));
      const save = frames.findLast((f) => f.t === "req" && f.method === "preferences.update");
      if (save?.t !== "req") throw new Error("expected phone access to be saved");
      await act(async () => {
        socket().receive({
          t: "err",
          id: save.id,
          error: {
            code: "INTERNAL",
            message: "Cannot enable remote access on 0.0.0.0:4317: address already in use",
          },
        });
      });

      expect((await screen.findAllByText(/address already in use/)).length).toBeGreaterThan(0);
      expect(within(pair).getByRole("button", { name: "Connect a phone" })).toBeTruthy();
      expect(frames.some((f) => f.t === "req" && f.method === "devices.createPairingCode")).toBe(
        false,
      );
    } finally {
      client.close();
    }
  });

  it("keeps a port typed while the host is still saving, then saves it", async () => {
    const prefs = makePreferences();
    const { user, frames, socket, client } = await mountSettings({ prefs, section: "remote" });
    try {
      await user.click(await screen.findByRole("button", { name: "Advanced" }));
      const host = screen.getByLabelText("Host") as HTMLInputElement;
      const port = screen.getByLabelText("Port") as HTMLInputElement;
      await user.clear(host);
      await user.type(host, "127.0.0.1");
      await user.click(port);

      const hostSave = frames.findLast((f) => f.t === "req" && f.method === "preferences.update");
      if (hostSave?.t !== "req") throw new Error("expected the host to be saved");
      expect(hostSave.params).toEqual({
        patch: { remote: { enabled: false, host: "127.0.0.1", port: 4317 } },
      });

      await user.clear(port);
      await user.type(port, "5000");
      expect(port.value).toBe("5000");
      await act(async () => {
        socket().receive({
          t: "res",
          id: hostSave.id,
          ok: true,
          result: { ...prefs, remote: { enabled: false, host: "127.0.0.1", port: 4317 } },
        });
      });
      expect(port.value).toBe("5000");

      await user.tab();
      await waitFor(() => {
        const portSave = frames.findLast((f) => f.t === "req" && f.method === "preferences.update");
        expect(portSave?.t === "req" ? portSave.params : null).toEqual({
          patch: { remote: { enabled: false, host: "127.0.0.1", port: 5000 } },
        });
      });
    } finally {
      client.close();
    }
  });

  it("surfaces devices.list errors with Retry, copies pairing code, and confirms device revoke", async () => {
    const { user, frames, socket, client } = await mountSettings({
      prefs: { ...makePreferences(), remote: { enabled: true, host: "0.0.0.0", port: 4317 } },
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
      expect(
        screen.getByText(/council voices on Claude Code and Codex start without your hooks/),
      ).toBeDefined();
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
    const { user, client } = await mountSettings({ providers: [], section: "keybindings" });
    try {
      const nav = screen.getByRole("navigation", { name: "Settings sections" });
      const links = within(nav).getAllByRole("link");
      expect(links.map((link) => link.textContent)).toEqual([
        "Providers and backends",
        "Appearance and behaviour",
        "Shortcuts",
        "Phone",
        "Data and maintenance",
        "About and updates",
      ]);
      expect(
        within(nav).getByRole("link", { name: "Shortcuts" }).getAttribute("aria-current"),
      ).toBe("location");
      await user.click(within(nav).getByRole("link", { name: "Phone" }));
      expect(location.pathname).toBe("/settings/remote");
      expect(screen.getByRole("heading", { name: "No providers configured" })).toBeTruthy();
    } finally {
      client.close();
    }
  });

  it("opens Providers for an old Groups, Routing or Team defaults link", async () => {
    const { client } = await mountSettings({ section: "groups" });
    try {
      const nav = screen.getByRole("navigation", { name: "Settings sections" });
      expect(
        within(nav)
          .getByRole("link", { name: "Providers and backends" })
          .getAttribute("aria-current"),
      ).toBe("location");
      expect(screen.queryByRole("heading", { name: "Groups" })).toBeNull();
    } finally {
      client.close();
    }
  });
});
