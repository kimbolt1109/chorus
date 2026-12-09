import { DEFAULT_PREFERENCES, type ClientFrame } from "@chorus/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { PreferencesProvider } from "@/features/sync/PreferencesProvider";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { GrokBotSetting } from "./GrokBotSetting";

type Request = Extract<ClientFrame, { t: "req" }>;

async function mountSetting(grokBotEnabled: boolean) {
  const rig = rpcFixture();
  render(
    <RpcProvider client={rig.client}>
      <PreferencesProvider>
        <ToastProvider>
          <GrokBotSetting />
        </ToastProvider>
      </PreferencesProvider>
    </RpcProvider>,
  );
  await act(async () => {
    rig.socket().open();
  });
  const get = rig.frames.findLast(
    (frame): frame is Request => frame.t === "req" && frame.method === "preferences.get",
  );
  await act(async () => {
    if (get)
      rig.socket().receive({
        t: "res",
        id: get.id,
        ok: true,
        result: { ...DEFAULT_PREFERENCES, grokBotEnabled },
      });
  });
  return { rig, user: userEvent.setup() };
}

function updates(rig: Awaited<ReturnType<typeof mountSetting>>["rig"]) {
  return rig.frames.filter(
    (frame): frame is Request => frame.t === "req" && frame.method === "preferences.update",
  );
}

afterEach(() => {
  cleanup();
});

describe("GrokBotSetting", () => {
  it("reflects the saved preference", async () => {
    await mountSetting(false);
    const control = await screen.findByRole("switch", { name: /GrokBot layers/ });
    expect(control.getAttribute("aria-checked")).toBe("false");
  });

  it("saves grokBotEnabled through preferences.update when it is switched", async () => {
    const { rig, user } = await mountSetting(true);
    const control = await screen.findByRole("switch", { name: /GrokBot layers/ });
    expect(control.getAttribute("aria-checked")).toBe("true");

    await user.click(control);

    const request = updates(rig).at(-1);
    expect(request?.params).toEqual({ patch: { grokBotEnabled: false } });
    expect(control.getAttribute("aria-checked")).toBe("false");
  });

  it("puts the switch back and says so when the server refuses the change", async () => {
    const { rig, user } = await mountSetting(true);
    const control = await screen.findByRole("switch", { name: /GrokBot layers/ });
    await user.click(control);
    const request = updates(rig).at(-1);
    await act(async () => {
      if (request)
        rig.socket().receive({
          t: "err",
          id: request.id,
          error: { code: "internal", message: "Disk is full." },
        });
    });

    expect(await screen.findByText("Could not turn GrokBot off")).toBeTruthy();
    expect(screen.getByText("Disk is full.")).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: /GrokBot layers/ }).getAttribute("aria-checked"),
    ).toBe("true");
  });
});
