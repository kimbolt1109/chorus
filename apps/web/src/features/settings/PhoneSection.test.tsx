import type { DevicePermissions } from "@chorus/core";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { PhoneSection } from "./PhoneSection";

const LOOPBACK = "http://127.0.0.1:4317/pair";
const LAN = "http://192.168.1.20:4317/pair";
const TAILSCALE = "http://100.84.12.7:4317/pair";
const NOT_ENCRYPTED = /not encrypted.*shared or public Wi-Fi.*Tailscale/i;

function mountPhone() {
  const fixture = rpcFixture();
  render(
    <RpcProvider client={fixture.client}>
      <ToastProvider>
        <PhoneSection
          remote={{ enabled: true, host: "0.0.0.0", port: 4317 }}
          savingRemote={false}
          onSaveRemote={() => Promise.resolve(null)}
        />
      </ToastProvider>
    </RpcProvider>,
  );
  act(() => fixture.socket().open());

  /** Answers the newest request for a code the way the server does, and says what was asked. */
  async function answerCode(urls: string[], code = "K7Q-4XM") {
    const isCodeRequest = (frame: (typeof fixture.frames)[number]) =>
      frame.t === "req" && frame.method === "devices.createPairingCode";
    await waitFor(() => expect(fixture.frames.some(isCodeRequest)).toBe(true));
    const request = fixture.frames.findLast(isCodeRequest);
    if (request?.t !== "req") throw new Error("expected a pairing code request");
    const { permissions } = request.params as { permissions: DevicePermissions };
    await act(async () => {
      fixture.socket().receive({
        t: "res",
        id: request.id,
        ok: true,
        result: {
          code,
          expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
          urls,
          permissions,
        },
      });
    });
    return permissions;
  }

  return { ...fixture, answerCode, user: userEvent.setup() };
}

describe("PhoneSection", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("warns that others on a shared Wi-Fi can read a plain link", async () => {
    const { user, answerCode, client } = mountPhone();
    try {
      await user.click(screen.getByRole("button", { name: "New pairing code" }));
      await answerCode([LOOPBACK, LAN]);
      const pair = screen.getByRole("group", { name: "Pair a device" });
      expect(within(pair).getByText(NOT_ENCRYPTED).textContent).toMatch(/run commands/);
    } finally {
      client.close();
    }
  });

  it("offers the Tailscale address without that warning, and keeps the Wi-Fi one a tap away", async () => {
    const { user, answerCode, client } = mountPhone();
    try {
      await user.click(screen.getByRole("button", { name: "New pairing code" }));
      await answerCode([TAILSCALE, LAN]);
      const pair = screen.getByRole("group", { name: "Pair a device" });
      expect(within(pair).getByRole("link", { name: TAILSCALE })).toBeTruthy();
      expect(within(pair).queryByText(NOT_ENCRYPTED)).toBeNull();
      expect(within(pair).getByText(/phone needs Tailscale too/)).toBeTruthy();

      await user.click(within(pair).getByRole("button", { name: "192.168.1.20:4317" }));
      const link = within(pair).getByRole("link", { name: LAN });
      expect(link.getAttribute("href")).toBe(LAN + "?code=K7Q-4XM");
      expect(within(pair).getByText(NOT_ENCRYPTED)).toBeTruthy();
      expect(within(pair).getByRole("button", { name: "100.84.12.7:4317" })).toBeTruthy();
    } finally {
      client.close();
    }
  });

  it("does not warn about a link that is encrypted by https", async () => {
    const { user, answerCode, client } = mountPhone();
    try {
      await user.click(screen.getByRole("button", { name: "New pairing code" }));
      await answerCode(["https://uriel.example.com/pair"]);
      expect(screen.getByRole("link", { name: "https://uriel.example.com/pair" })).toBeTruthy();
      expect(screen.queryByText(NOT_ENCRYPTED)).toBeNull();
    } finally {
      client.close();
    }
  });

  it("lets the phone edit unless the owner picks view only", async () => {
    const { user, answerCode, client } = mountPhone();
    try {
      const access = screen.getByRole("group", { name: "What the phone may do" });
      expect(within(access).getByRole("button", { name: "Can edit", pressed: true })).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "New pairing code" }));
      expect(await answerCode([LAN])).toEqual({ filesystemWrite: true });
    } finally {
      client.close();
    }
  });

  it("makes a new code when the owner switches a shown one to view only", async () => {
    const { user, answerCode, client } = mountPhone();
    try {
      await user.click(screen.getByRole("button", { name: "New pairing code" }));
      await answerCode([LAN], "AAA-AAA");
      const pair = screen.getByRole("group", { name: "Pair a device" });
      await user.click(within(pair).getByRole("button", { name: "View only" }));
      // The code on screen still gives edit access until the new one is there.
      expect(within(pair).getByRole("button", { name: "Can edit", pressed: true })).toBeTruthy();

      expect(await answerCode([LAN], "BBB-BBB")).toEqual({ filesystemWrite: false });
      expect(within(pair).getByText("BBB-BBB")).toBeTruthy();
      expect(within(pair).queryByText("AAA-AAA")).toBeNull();
      expect(within(pair).getByRole("button", { name: "View only", pressed: true })).toBeTruthy();
      expect(within(pair).getByText(NOT_ENCRYPTED).textContent).not.toMatch(/run commands/);
    } finally {
      client.close();
    }
  });
});
