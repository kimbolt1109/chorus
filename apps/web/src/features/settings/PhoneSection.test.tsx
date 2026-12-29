import type { Device, DevicePermissions } from "@chorus/core";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { PhoneSection } from "./PhoneSection";

const LOOPBACK = "http://127.0.0.1:4317/pair";
const LAN = "http://192.168.1.20:4317/pair";
const TAILSCALE = "http://100.84.12.7:4317/pair";
const NOT_ENCRYPTED = /not encrypted.*shared or public Wi-Fi.*Tailscale/i;

function Phone() {
  const [remote, setRemote] = useState({ enabled: true, host: "0.0.0.0", port: 4317 });
  return (
    <PhoneSection
      remote={remote}
      savingRemote={false}
      onSaveRemote={(next) => {
        setRemote(next);
        return Promise.resolve(null);
      }}
    />
  );
}

function mountPhone() {
  const fixture = rpcFixture();
  render(
    <RpcProvider client={fixture.client}>
      <ToastProvider>
        <Phone />
      </ToastProvider>
    </RpcProvider>,
  );
  act(() => fixture.socket().open());

  /** Waits for a request nobody has answered yet, answers it and returns what was asked. */
  const answered = new Set<number>();
  async function answer(method: string, result: (params: unknown) => unknown): Promise<unknown> {
    const open = () =>
      fixture.frames.find(
        (frame) => frame.t === "req" && frame.method === method && !answered.has(frame.id),
      );
    await waitFor(() => expect(open(), method).toBeDefined());
    const request = open();
    if (request?.t !== "req") throw new Error(`expected a ${method} request`);
    answered.add(request.id);
    await act(async () => {
      fixture
        .socket()
        .receive({ t: "res", id: request.id, ok: true, result: result(request.params) });
    });
    return request.params;
  }

  /** Answers a request for a code the way the server does, and says what access was asked for. */
  async function answerCode(urls: string[], code = "K7Q-4XM") {
    const params = await answer("devices.createPairingCode", (asked) => ({
      code,
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      urls,
      permissions: (asked as { permissions: DevicePermissions }).permissions,
    }));
    return (params as { permissions: DevicePermissions }).permissions;
  }

  const answerDevices = (devices: Device[]) => answer("devices.list", () => devices);

  return { ...fixture, answerCode, answerDevices, user: userEvent.setup() };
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

  it("does not promise encryption for an address that only looks like Tailscale's", async () => {
    const { user, answerCode, client } = mountPhone();
    try {
      await user.click(screen.getByRole("button", { name: "New pairing code" }));
      // Some Wi-Fi networks and carriers hand out addresses from the range Tailscale uses.
      await answerCode(["http://100.70.1.5:4317/pair"]);
      const pair = screen.getByRole("group", { name: "Pair a device" });
      const note = within(pair).getByText(/Tailscale address/).textContent;
      expect(note).toMatch(/looks like/);
      expect(note).toMatch(/do not use Tailscale, others on this network can read/);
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

  it("makes the first code view only when the owner picks that before it", async () => {
    const { user, answerCode, client } = mountPhone();
    try {
      const pair = screen.getByRole("group", { name: "Pair a device" });
      await user.click(within(pair).getByRole("button", { name: "View only" }));
      await user.click(within(pair).getByRole("button", { name: "New pairing code" }));
      expect(await answerCode([LAN])).toEqual({ filesystemWrite: false });
      expect(within(pair).getByRole("button", { name: "View only", pressed: true })).toBeTruthy();
    } finally {
      client.close();
    }
  });

  it("stays view only for the next code, also after phone access was off", async () => {
    const { user, answerCode, client } = mountPhone();
    try {
      const pair = screen.getByRole("group", { name: "Pair a device" });
      await user.click(within(pair).getByRole("button", { name: "New pairing code" }));
      await answerCode([LAN], "AAA-AAA");
      await user.click(within(pair).getByRole("button", { name: "View only" }));
      await answerCode([LAN], "BBB-BBB");

      await user.click(within(pair).getByRole("button", { name: "New pairing code" }));
      expect(await answerCode([LAN], "CCC-CCC")).toEqual({ filesystemWrite: false });

      await user.click(within(pair).getByRole("button", { name: "Turn off phone access" }));
      await user.click(within(pair).getByRole("button", { name: "Connect a phone" }));
      expect(await answerCode([LAN], "DDD-DDD")).toEqual({ filesystemWrite: false });
    } finally {
      client.close();
    }
  });

  it("shows a phone that paired before the switch with the access it kept", async () => {
    const { user, answerCode, answerDevices, client } = mountPhone();
    try {
      await answerDevices([]);
      await user.click(screen.getByRole("button", { name: "New pairing code" }));
      await answerCode([LAN], "AAA-AAA");
      await answerDevices([]);

      const pair = screen.getByRole("group", { name: "Pair a device" });
      await user.click(within(pair).getByRole("button", { name: "View only" }));
      await answerCode([LAN], "BBB-BBB");
      await answerDevices([
        {
          id: "dev-1",
          name: "Pixel 9",
          createdAt: "2026-12-27T00:00:00.000Z",
          lastSeenAt: null,
          permissions: { filesystemWrite: true },
        },
      ]);

      expect(screen.getByText("Pixel 9")).toBeTruthy();
      const canEditFiles = screen.getByRole("switch", { name: /Can edit files/ });
      expect(canEditFiles.getAttribute("aria-checked")).toBe("true");
      expect(within(pair).getByText(/already paired keeps its access/)).toBeTruthy();
    } finally {
      client.close();
    }
  });
});
