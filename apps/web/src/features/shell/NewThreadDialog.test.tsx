import { DEFAULT_PREFERENCES } from "@chorus/core";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { withDemoOpenCode } from "@/features/demo/demoModels";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { PreferencesContext } from "@/features/sync/usePreferences";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { NewThreadDialog } from "./NewThreadDialog";

vi.setConfig({ testTimeout: 20_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mount() {
  const rig = rpcFixture();
  const close = vi.fn();
  act(() => rig.socket().open());
  render(
    <RpcProvider client={rig.client}>
      <PreferencesContext
        value={{
          preferences: DEFAULT_PREFERENCES,
          ready: true,
          error: null,
          reload: async () => undefined,
          updatePreferences: async () => DEFAULT_PREFERENCES,
        }}
      >
        <NewThreadDialog shell={withDemoOpenCode(createDemoData().shell)} close={close} />
      </PreferencesContext>
    </RpcProvider>,
  );
  const dialog = screen.getByRole("dialog", { name: "New thread" });
  const created = () =>
    rig.frames.filter((frame) => frame.t === "req" && frame.method === "threads.create").at(-1);
  return { dialog, created, user: userEvent.setup() };
}

describe("New thread dialog light switch", () => {
  it("starts a light thread, and says what that leaves out", async () => {
    const { dialog, created, user } = mount();
    const light = within(dialog).getByRole("switch", { name: /^Light thread/ });
    expect(light.getAttribute("aria-checked")).toBe("false");
    expect(light.closest("label")?.textContent).toContain("Leaves out your own hooks");

    await user.click(light);
    await user.click(within(dialog).getByRole("button", { name: "Create thread" }));
    expect(created()).toMatchObject({ params: { profileId: "claude", light: true } });
  });

  it("asks for a full thread unless it is on", async () => {
    const { dialog, created, user } = mount();
    await user.click(within(dialog).getByRole("button", { name: "Create thread" }));
    expect(created()).toMatchObject({ params: { profileId: "claude" } });
    expect(JSON.stringify(created())).not.toContain("light");
  });

  it("goes away with a tool that has no light mode, and is not sent for it", async () => {
    const { dialog, created, user } = mount();
    await user.click(within(dialog).getByRole("switch", { name: /^Light thread/ }));
    await user.click(within(dialog).getByRole("button", { name: /^Model/ }));
    await user.type(screen.getByRole("combobox", { name: "Search models" }), "glm");
    await user.keyboard("{Enter}");
    expect(within(dialog).queryByRole("switch", { name: /^Light thread/ })).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Create thread" }));
    expect(created()).toMatchObject({ params: { profileId: "opencode" } });
    expect(JSON.stringify(created())).not.toContain("light");
  });
});

describe("New thread dialog model field", () => {
  it("starts on the project's default model and effort", async () => {
    const { dialog, created, user } = mount();
    expect(within(dialog).getByRole("button", { name: /^Model/ }).textContent).toContain(
      "opus-5.5",
    );

    await user.click(within(dialog).getByRole("button", { name: "Create thread" }));

    expect(created()).toMatchObject({
      params: { projectId: "chorus", profileId: "claude", model: { model: "opus-5.5" } },
    });
  });

  it("offers every tool's models in one list and starts the thread on the tool of the one picked", async () => {
    const { dialog, created, user } = mount();
    expect(within(dialog).queryByLabelText("Provider")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: /^Model/ }));
    const search = screen.getByRole("combobox", { name: "Search models" });
    const listed = screen.getByRole("listbox", { name: "Models" }).textContent ?? "";
    expect(listed).toContain("opus-5.5");
    expect(listed).toContain("gpt-6.2-sol");

    await user.type(search, "glm");
    await user.keyboard("{Enter}");
    expect(within(dialog).getByRole("button", { name: /^Model/ }).textContent).toContain("glm-5");
    await user.click(within(dialog).getByRole("button", { name: "Create thread" }));

    expect(created()).toMatchObject({
      params: { profileId: "opencode", model: { model: "opencode-go/glm-5" } },
    });
  });

  it("keeps the effort chosen on the row", async () => {
    const { dialog, created, user } = mount();
    await user.click(within(dialog).getByRole("button", { name: /^Model/ }));
    await user.click(screen.getByRole("button", { name: "opus-5.5, max effort" }));
    await user.click(within(dialog).getByRole("button", { name: "Create thread" }));

    expect(created()).toMatchObject({
      params: { profileId: "claude", model: { model: "opus-5.5", effort: "max" } },
    });
  });

  it("still accepts a model name the list does not show", async () => {
    const { dialog, created, user } = mount();
    await user.click(within(dialog).getByRole("button", { name: /^Model/ }));
    await user.type(screen.getByRole("combobox", { name: "Search models" }), "opus-6-preview");
    await user.keyboard("{Enter}");
    await user.click(within(dialog).getByRole("button", { name: "Create thread" }));

    expect(created()).toMatchObject({
      params: { profileId: "claude", model: { model: "opus-6-preview" } },
    });
  });

  it("closes the picker on Escape without closing the dialog", async () => {
    const { dialog, user } = mount();
    await user.click(within(dialog).getByRole("button", { name: /^Model/ }));
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("combobox", { name: "Search models" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "New thread" })).toBeTruthy();
  });
});
