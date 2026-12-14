import {
  DEFAULT_PREFERENCES,
  type ModelSelection,
  type Preferences,
  type ProviderEntry,
} from "@chorus/core";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useMemo, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PreferencesContext } from "@/features/sync/usePreferences";
import { RpcContext } from "@/features/sync/useRpc";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { ModelPicker } from "./ModelPicker";
import { bigCatalogue, demoProviders } from "./modelPicker.fixtures";

vi.setConfig({ testTimeout: 20_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const NOW = Date.now();
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

function mount(
  options: {
    preferences?: Partial<Preferences>;
    failSaves?: boolean;
    value?: { profileId: string; model: ModelSelection } | null;
    providers?: ReturnType<typeof demoProviders>;
    customProfileId?: string;
    disabled?: boolean;
    profileIds?: string[];
  } = {},
) {
  const onSelect = vi.fn<(profileId: string, model: ModelSelection) => void>();
  const updates: Partial<Preferences>[] = [];
  const providers = options.providers ?? demoProviders();

  function Harness() {
    const [preferences, setPreferences] = useState<Preferences>({
      ...DEFAULT_PREFERENCES,
      ...options.preferences,
    });
    const value = useMemo(
      () => ({
        preferences,
        ready: true,
        error: null,
        reload: async () => undefined,
        updatePreferences: (patch: Partial<Preferences>) => {
          updates.push(patch);
          if (options.failSaves === true) return Promise.reject(new Error("The server is offline"));
          setPreferences((previous) => ({ ...previous, ...patch }));
          return Promise.resolve({ ...preferences, ...patch });
        },
      }),
      [preferences],
    );
    return (
      <PreferencesContext value={value}>
        <ToastProvider>
          <ModelPicker
            providers={providers}
            value={options.value ?? null}
            onSelect={onSelect}
            disabled={options.disabled}
            customProfileId={options.customProfileId}
            profileIds={options.profileIds}
            trigger={(props) => (
              <button type="button" {...props}>
                Pick a model
              </button>
            )}
          />
        </ToastProvider>
      </PreferencesContext>
    );
  }

  render(<Harness />);
  const user = userEvent.setup();
  const open = async () => {
    await user.click(screen.getByRole("button", { name: "Pick a model" }));
    return screen.getByRole("combobox", { name: "Search models" }) as HTMLInputElement;
  };
  return { onSelect, updates, user, open };
}

const options = () =>
  within(screen.getByRole("listbox", { name: "Models" })).getAllByRole("option");

describe("ModelPicker", () => {
  it("opens with the search box focused, as a combobox over a listbox", async () => {
    const { open } = mount();
    const trigger = screen.getByRole("button", { name: "Pick a model" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    const search = await open();

    expect(document.activeElement).toBe(search);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(search.getAttribute("aria-controls")).toBe(
      screen.getByRole("listbox", { name: "Models" }).id,
    );
    expect(search.getAttribute("aria-activedescendant")).toBe(options()[0]?.id);
  });

  it("shows Favourites, Recent and then every model by tool", async () => {
    const { open } = mount({
      preferences: {
        favoriteModels: [{ profileId: "claude", model: "opus-5.5" }],
        recentModels: [
          { profileId: "codex", model: "gpt-6.2-sol", lastUsedAt: hoursAgo(2), uses: 3 },
        ],
      },
    });
    await open();

    const text = screen.getByRole("listbox", { name: "Models" }).textContent ?? "";
    for (const heading of [
      "Favourites",
      "Recent",
      "All models",
      "Claude",
      "Codex",
      "Antigravity",
      "OpenCode",
    ]) {
      expect(text).toContain(heading);
    }
    expect(text.indexOf("Favourites")).toBeLessThan(text.indexOf("Recent"));
    expect(text.indexOf("Recent")).toBeLessThan(text.indexOf("All models"));
  });

  it("marks and starts on the model in use", async () => {
    const { open } = mount({ value: { profileId: "codex", model: { model: "gpt-6.2-sol" } } });
    const search = await open();

    const current = options().find((option) => option.getAttribute("aria-selected") === "true");
    expect(current?.getAttribute("aria-label")).toContain("gpt-6.2-sol");
    expect(current?.getAttribute("aria-label")).toContain("in use");
    expect(search.getAttribute("aria-activedescendant")).toBe(current?.id);
  });

  it("filters as the owner types and marks the matched letters", async () => {
    const { user, open } = mount();
    const search = await open();
    await user.type(search, "kimi");

    const shown = options();
    expect(shown[0]?.getAttribute("aria-label")).toMatch(/^kimi-k2\.5, OpenCode Go/);
    expect(screen.getAllByText("kimi", { selector: "mark" }).length).toBeGreaterThan(0);
    expect(shown.every((option) => /kimi/i.test(option.getAttribute("aria-label") ?? ""))).toBe(
      true,
    );
  });

  it("says when nothing matches", async () => {
    const { user, open } = mount();
    await user.type(await open(), "zzzzqq");
    expect(screen.getByText("No model matches “zzzzqq”.")).toBeTruthy();
  });

  it("says so when no tool lists a model", async () => {
    const { open } = mount({ providers: [] });
    await open();
    expect(screen.getByText("No tool lists a model yet.")).toBeTruthy();
  });

  it("picks the active row on Enter, closes, and returns focus to the trigger", async () => {
    const { user, onSelect, open } = mount();
    const search = await open();
    await user.type(search, "kimi");
    await user.keyboard("{Enter}");

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("opencode", { model: "opencode-go/kimi-k2.5" });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Pick a model" }));
  });

  it("remembers a pick as a recent model with one use", async () => {
    const { user, updates, open } = mount();
    await user.type(await open(), "kimi");
    await user.keyboard("{Enter}");

    const patch = updates.at(-1);
    expect(patch?.recentModels).toHaveLength(1);
    expect(patch?.recentModels?.[0]).toMatchObject({
      profileId: "opencode",
      model: "opencode-go/kimi-k2.5",
      uses: 1,
    });
  });

  it("still makes the pick when saving the recent model fails", async () => {
    const { user, onSelect, updates, open } = mount({ failSaves: true });
    await user.type(await open(), "kimi");
    await user.keyboard("{Enter}");
    await act(async () => {
      await Promise.resolve();
    });

    expect(onSelect).toHaveBeenCalledWith("opencode", { model: "opencode-go/kimi-k2.5" });
    expect(updates).toHaveLength(1);
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("closes on Escape without picking and returns focus", async () => {
    const { user, onSelect, open } = mount();
    await open();
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("combobox")).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Pick a model" }));
  });

  it("closes on a click outside", async () => {
    const { user, open } = mount();
    await open();
    await user.click(document.body);
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("opens from the trigger with the Down arrow", async () => {
    const { user } = mount();
    screen.getByRole("button", { name: "Pick a model" }).focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("combobox", { name: "Search models" })).toBeTruthy();
  });

  it("does not open a disabled trigger", async () => {
    const { user } = mount({ disabled: true });
    await user.click(screen.getByRole("button", { name: "Pick a model" }));
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("moves with the arrow keys, Home and End, wrapping at the ends", async () => {
    const { user, open } = mount();
    const search = await open();
    const all = options();
    const active = () => search.getAttribute("aria-activedescendant");

    expect(active()).toBe(all[0]?.id);
    await user.keyboard("{ArrowDown}");
    expect(active()).toBe(all[1]?.id);
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(active()).toBe(all.at(-1)?.id);
    await user.keyboard("{Home}");
    expect(active()).toBe(all[0]?.id);
    await user.keyboard("{End}");
    expect(active()).toBe(all.at(-1)?.id);
  });

  it("stars a model from its star button without choosing it", async () => {
    const { user, onSelect, updates, open } = mount();
    await user.type(await open(), "kimi");
    await user.click(screen.getAllByRole("button", { name: "Add kimi-k2.5 to favourites" })[0]!);

    expect(updates.at(-1)).toEqual({
      favoriteModels: [{ profileId: "opencode", model: "opencode-go/kimi-k2.5" }],
    });
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("combobox")).toBeTruthy();
    expect(
      screen
        .getAllByRole("button", { name: "Remove kimi-k2.5 from favourites" })[0]
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("stars and unstars the active row with Ctrl+D and with *", async () => {
    const { user, updates, open } = mount();
    const search = await open();
    await user.type(search, "kimi");

    await user.keyboard("{Control>}d{/Control}");
    expect(updates.at(-1)?.favoriteModels).toEqual([
      { profileId: "opencode", model: "opencode-go/kimi-k2.5" },
    ]);
    await user.keyboard("*");
    expect(updates.at(-1)?.favoriteModels).toEqual([]);
    expect(search.value).toBe("kimi");
  });

  it("tells the owner when a favourite could not be saved", async () => {
    const { user, open } = mount({ failSaves: true });
    await user.type(await open(), "kimi");
    await user.keyboard("{Control>}d{/Control}");

    expect(await screen.findByText("Could not save the favourite")).toBeTruthy();
    expect(screen.getByText("The server is offline")).toBeTruthy();
  });

  it("picks a model's default effort on Enter, and the effort whose chip is clicked", async () => {
    const { user, onSelect, open } = mount();
    await user.type(await open(), "opus");
    expect(
      screen
        .getAllByRole("button", { name: "opus-5.5, high effort" })[0]
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenLastCalledWith("claude", { model: "opus-5.5", effort: "high" });

    await user.type(await open(), "opus");
    await user.click(screen.getAllByRole("button", { name: "opus-5.5, low effort" })[0]!);
    expect(onSelect).toHaveBeenLastCalledWith("claude", { model: "opus-5.5", effort: "low" });
  });

  it("changes the effort of the active row with the Right arrow, then Enter picks it", async () => {
    const { user, onSelect, open } = mount();
    await user.type(await open(), "opus");
    await user.keyboard("{ArrowRight}");
    expect(
      screen
        .getAllByRole("button", { name: "opus-5.5, max effort" })[0]
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith("claude", { model: "opus-5.5", effort: "max" });
  });

  it("keeps the current effort on the model in use", async () => {
    const { user, onSelect, open } = mount({
      value: { profileId: "claude", model: { model: "opus-5.5", effort: "medium" } },
    });
    await user.type(await open(), "opus");
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith("claude", { model: "opus-5.5", effort: "medium" });
  });

  it("cycles from OpenCode Max to the provider default and clears the explicit choice", async () => {
    const model = "opencode-go/muse-ember-1.1-free";
    const { user, onSelect, open } = mount({
      value: { profileId: "opencode", model: { model, effort: "max" } },
    });
    await user.type(await open(), "muse");
    const choice = (level: string) =>
      screen.getByRole("button", { name: new RegExp(`muse-ember.*\\b${level} effort`, "i") });
    expect(choice("max").getAttribute("aria-pressed")).toBe("true");
    await user.keyboard("{ArrowRight}");
    expect(choice("default").getAttribute("aria-pressed")).toBe("true");
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenLastCalledWith("opencode", { model });
    await user.type(await open(), "muse");
    await user.click(choice("default"));
    expect(onSelect).toHaveBeenLastCalledWith("opencode", { model });
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it("distinguishes explicit None from Default and hides controls on models with no variants", async () => {
    const { user, onSelect, open } = mount();
    await user.type(await open(), "qwen3.7-plus");
    const row = within(screen.getByRole("option", { name: /qwen3\.7-plus.*OpenRouter/i }));
    expect(row.getByRole("button", { name: /default effort/i }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(row.getByRole("button", { name: /thinking effort/i })).toBeTruthy();
    await user.click(row.getByRole("button", { name: /none effort/i }));
    expect(onSelect).toHaveBeenLastCalledWith("opencode", {
      model: "openrouter/qwen/qwen3.7-plus",
      effort: "none",
    });
    await user.type(await open(), "kimi");
    const plain = screen.getByRole("option", { name: /kimi-k2\.5.*OpenCode Go/i });
    expect(within(plain).queryByRole("group", { name: "Effort" })).toBeNull();
  });

  it("keeps vendors that are not connected behind a counted row until asked", async () => {
    const { user, open } = mount();
    await open();
    expect(screen.queryByText("Alibaba Token Plan")).toBeNull();

    await user.click(
      screen.getByRole("option", { name: /Show 5 models from vendors you have not connected/ }),
    );

    const vendor = screen.getByRole("option", {
      name: /Alibaba Token Plan, 5 models, not connected/,
    });
    expect(vendor).toBeTruthy();
    expect(screen.getByRole("option", { name: /Hide 5 models/ })).toBeTruthy();
  });

  it("opens and closes a large vendor from the keyboard", async () => {
    const { user, open } = mount();
    const search = await open();
    expect(screen.queryByText("anthropic/claude-sonnet-5")).toBeNull();

    const router = screen.getByRole("option", { name: /^OpenRouter, 14 models, closed/ });
    await user.hover(router);
    expect(search.getAttribute("aria-activedescendant")).toBe(router.id);
    await user.keyboard("{Enter}");
    expect(screen.getByText("anthropic/claude-sonnet-5")).toBeTruthy();
    expect(
      screen
        .getByRole("option", { name: /^OpenRouter, 14 models, open/ })
        .getAttribute("aria-label"),
    ).toContain("Press Enter to close");
  });

  it("renders no more than 50 rows of a long vendor and says how many more", async () => {
    const { user, open } = mount({
      providers: [bigCatalogue(300, [{ id: "alpha", label: "Alpha Cloud", connected: true }])],
    });
    await open();
    await user.click(screen.getByRole("option", { name: /^Alpha Cloud, 300 models, closed/ }));

    const rows = options().filter(
      (option) => !(option.getAttribute("aria-label") ?? "").includes("models,"),
    );
    expect(rows).toHaveLength(50);
    expect(screen.getByText("250 more, keep typing")).toBeTruthy();
  });

  it("offers typed text as a model name only for a picker that allows it", async () => {
    const { user, onSelect, open } = mount({
      customProfileId: "claude",
      profileIds: ["claude"],
    });
    await user.type(await open(), "my-fine-tune");
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith("claude", { model: "my-fine-tune" });
  });

  it("offers only the tools it is limited to", async () => {
    const { open } = mount({ profileIds: ["codex"] });
    await open();
    const text = screen.getByRole("listbox", { name: "Models" }).textContent ?? "";
    expect(text).toContain("gpt-6.2-sol");
    expect(text).not.toContain("opus-5.5");
  });

  it("points to Settings for a turned-off tool when it cannot turn it on itself", async () => {
    const { open } = mount({ providers: withOpenCode({ enabled: false }) });
    await open();
    const row = screen.getByRole("option", { name: /OpenCode is turned off/ });
    expect(row.textContent).toContain("Turn it on in Settings, Providers");
    expect(within(row).queryByRole("button", { name: "Turn on OpenCode" })).toBeNull();
  });
});

function withOpenCode(change: { enabled: boolean; checked?: boolean }): ProviderEntry[] {
  return demoProviders().map((entry) =>
    entry.profile.id !== "opencode"
      ? entry
      : {
          ...entry,
          profile: { ...entry.profile, enabled: change.enabled },
          status: change.checked === false ? null : entry.status,
        },
  );
}

describe("ModelPicker with OpenCode turned off", () => {
  function mountWithServer(start: ProviderEntry[], failSave = false) {
    const calls: { method: string; params: unknown }[] = [];
    const client = {
      call: vi.fn(async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (failSave) throw new Error("The server is offline");
        return {};
      }),
    } as unknown as RpcClient;
    const control: { setProviders(next: ProviderEntry[]): void } = {
      setProviders: () => undefined,
    };

    function Harness() {
      const [providers, setProviders] = useState(start);
      control.setProviders = setProviders;
      const preferences = useMemo(
        () => ({
          preferences: DEFAULT_PREFERENCES,
          ready: true,
          error: null,
          reload: async () => undefined,
          updatePreferences: async () => DEFAULT_PREFERENCES,
        }),
        [],
      );
      const rpc = useMemo(() => ({ client, stores: {} as never }), []);
      return (
        <RpcContext value={rpc}>
          <PreferencesContext value={preferences}>
            <ToastProvider>
              <ModelPicker
                providers={providers}
                value={null}
                onSelect={() => undefined}
                trigger={(props) => (
                  <button type="button" {...props}>
                    Pick a model
                  </button>
                )}
              />
            </ToastProvider>
          </PreferencesContext>
        </RpcContext>
      );
    }

    render(<Harness />);
    const user = userEvent.setup();
    const open = async () => {
      await user.click(screen.getByRole("button", { name: "Pick a model" }));
      return screen.getByRole("combobox", { name: "Search models" }) as HTMLInputElement;
    };
    return { calls, control, user, open };
  }

  const listText = () => screen.getByRole("listbox", { name: "Models" }).textContent ?? "";

  it("lists OpenCode as turned off, turns it on, then shows its models once it is checked", async () => {
    const { calls, control, user, open } = mountWithServer(withOpenCode({ enabled: false }));
    await open();
    expect(listText()).toContain("Turned off");
    expect(listText()).not.toContain("muse-ember-1.1-free");

    await user.click(screen.getByRole("button", { name: "Turn on OpenCode" }));
    const opencode = demoProviders().find((entry) => entry.profile.id === "opencode");
    expect(calls).toEqual([
      {
        method: "providers.saveProfile",
        params: { profile: { ...opencode?.profile, enabled: true } },
      },
    ]);

    act(() => control.setProviders(withOpenCode({ enabled: true, checked: false })));
    expect(listText()).toContain("Checking OpenCode for its models…");
    expect(listText()).not.toContain("Turned off");

    act(() => control.setProviders(withOpenCode({ enabled: true })));
    expect(listText()).toContain("muse-ember-1.1-free");
    expect(listText()).not.toContain("Checking OpenCode");
  });

  it("turns the active turned-off tool on with Enter", async () => {
    const { calls, user, open } = mountWithServer(withOpenCode({ enabled: false }));
    await user.type(await open(), "opencode");
    await user.keyboard("{Enter}");
    expect(calls.map((call) => call.method)).toEqual(["providers.saveProfile"]);
  });

  it("says so when a tool could not be turned on", async () => {
    const { user, open } = mountWithServer(withOpenCode({ enabled: false }), true);
    await open();
    await user.click(screen.getByRole("button", { name: "Turn on OpenCode" }));
    expect(
      await screen.findByText("Could not turn on OpenCode: The server is offline"),
    ).toBeTruthy();
  });
});
