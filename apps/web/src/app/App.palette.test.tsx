import { DEFAULT_PREFERENCES } from "@chorus/core";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { demo, mountWithShell, resetApp } from "./App.fixtures";

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  resetApp();
});

function answerPreferences(rig: ReturnType<typeof mountWithShell>, grokBotEnabled: boolean) {
  const request = rig.frames.find(
    (frame) => frame.t === "req" && frame.method === "preferences.get",
  );
  expect(request?.t).toBe("req");
  act(() => {
    if (request?.t === "req") {
      rig.socket().receive({
        t: "res",
        id: request.id,
        ok: true,
        result: { ...DEFAULT_PREFERENCES, grokBotEnabled },
      });
    }
  });
}

async function searchPalette(user: ReturnType<typeof mountWithShell>["user"], text: string) {
  await user.keyboard("{Control>}k{/Control}");
  const dialog = screen.getByRole("dialog", { name: "Command palette" });
  await user.type(within(dialog).getByRole("combobox"), text);
  return dialog;
}

it("offers Go to Layers in the palette while GrokBot is on and opens the page", async () => {
  const user = demo();
  await screen.findByRole("link", { name: /Replay harness/ });
  const dialog = await searchPalette(user, "layers");
  const [entry] = within(dialog).getAllByRole("option");
  expect(entry?.textContent).toContain("Go to Layers");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(location.pathname).toBe("/layers"));
});

it("leaves Go to Layers out of the palette while GrokBot is off", async () => {
  const rig = mountWithShell();
  answerPreferences(rig, false);
  await screen.findByRole("button", { name: /Search or run a command/ });
  await waitFor(() => expect(screen.queryByRole("link", { name: "Layers" })).toBeNull());

  const dialog = await searchPalette(rig.user, "layers");
  expect(within(dialog).queryByRole("option", { name: /Go to Layers/ })).toBeNull();
  expect(within(dialog).getByText("No matching results")).toBeTruthy();
});
