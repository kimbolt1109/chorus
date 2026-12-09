import { DEFAULT_PREFERENCES, type Preferences } from "@chorus/core";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { bigCatalogue } from "@/features/models/modelPicker.fixtures";
import { PreferencesContext } from "@/features/sync/usePreferences";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { CommandPalette } from "./CommandPalette";

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const NOW = Date.now();

function open(models: number, preferences: Partial<Preferences> = {}) {
  const { shell } = createDemoData();
  const onSelectModel = vi.fn();
  const close = vi.fn();
  const user = userEvent.setup();
  const value = {
    preferences: { ...DEFAULT_PREFERENCES, ...preferences },
    ready: true,
    error: null,
    reload: async () => undefined,
    updatePreferences: () => Promise.resolve(DEFAULT_PREFERENCES),
  };
  render(
    <PreferencesContext value={value}>
      <ToastProvider>
        <CommandPalette
          shell={{ ...shell, providers: [bigCatalogue(models)] }}
          actions={[]}
          onSelectModel={onSelectModel}
          close={close}
        />
      </ToastProvider>
    </PreferencesContext>,
  );
  const dialog = screen.getByRole("dialog", { name: "Command palette" });
  return { user, dialog, onSelectModel, search: within(dialog).getByRole("combobox") };
}

const titles = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("option")
    .map((option) => option.querySelector(".palette__title")?.textContent);

it("draws 50 model rows and says how many more there are, keeping the full count on its tab", async () => {
  const { user, dialog } = open(460);
  await user.click(within(dialog).getByRole("button", { name: /^Models/ }));

  expect(within(dialog).getAllByRole("option")).toHaveLength(50);
  expect(within(dialog).getByText("410 more, keep typing")).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: /^Models/ }).textContent).toBe("Models460");
  expect(dialog.textContent).toContain("Models, 50 results, 410 more models not shown");
});

it("never lets the more row be selected: Up from the first row wraps to the fiftieth model", async () => {
  const { user, dialog, search, onSelectModel } = open(460);
  await user.click(within(dialog).getByRole("button", { name: /^Models/ }));
  await user.click(search);
  await user.keyboard("{ArrowUp}");

  const options = within(dialog).getAllByRole("option");
  const last = options.at(-1);
  expect(last?.getAttribute("aria-selected")).toBe("true");
  expect(search.getAttribute("aria-activedescendant")).toBe(last?.id);
  await user.keyboard("{Enter}");
  expect(onSelectModel).toHaveBeenCalledTimes(1);
  expect(onSelectModel).toHaveBeenCalledWith("opencode", { model: "beta/model-049-qwen" });
});

it("keeps the ranking inside the cap: starred models, then recent ones, then the rest as listed", async () => {
  const { user, dialog } = open(460, {
    favoriteModels: [{ profileId: "opencode", model: "alpha/model-300" }],
    recentModels: [
      {
        profileId: "opencode",
        model: "beta/model-301-qwen",
        lastUsedAt: new Date(NOW - 60_000).toISOString(),
        uses: 1,
      },
    ],
  });
  await user.click(within(dialog).getByRole("button", { name: /^Models/ }));

  expect(titles(dialog).slice(0, 4)).toEqual([
    "Switch this thread to model-300",
    "Switch this thread to model-301-qwen",
    "Switch this thread to model-000-qwen",
    "Switch this thread to model-001",
  ]);
  expect(within(dialog).getAllByRole("option")).toHaveLength(50);
});

it("still searches the whole catalogue: a model past the cap is found by name", async () => {
  const { user, dialog, search } = open(460);
  await user.click(within(dialog).getByRole("button", { name: /^Models/ }));
  await user.type(search, "model-459");

  expect(titles(dialog)).toEqual(["Switch this thread to model-459"]);
  expect(within(dialog).queryByText(/keep typing/)).toBeNull();
});

it("counts what a query leaves beyond the cap", async () => {
  const { user, dialog, search } = open(460);
  await user.click(within(dialog).getByRole("button", { name: /^Models/ }));
  // Every seventh model is a "-qwen" one: 66 of the 460.
  await user.type(search, "qwen");

  expect(within(dialog).getAllByRole("option")).toHaveLength(50);
  expect(within(dialog).getByText("16 more, keep typing")).toBeTruthy();
});

it("shows no more row when every model fits", async () => {
  const { user, dialog } = open(12);
  await user.click(within(dialog).getByRole("button", { name: /^Models/ }));

  expect(within(dialog).getAllByRole("option")).toHaveLength(12);
  expect(within(dialog).queryByText(/keep typing/)).toBeNull();
});
