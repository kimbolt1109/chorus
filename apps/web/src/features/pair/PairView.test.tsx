import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { defaultDeviceName, normalizePairingCode, PairView } from "./PairView";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, "", "/pair");
  vi.restoreAllMocks();
});

function mount(code?: string) {
  const fixture = rpcFixture();
  const setTokenSpy = vi.spyOn(fixture.client, "setToken");
  render(
    <RpcProvider client={fixture.client}>
      <ToastProvider>
        <PairView code={code} />
      </ToastProvider>
    </RpcProvider>,
  );
  return { ...fixture, setTokenSpy };
}

describe("PairView", () => {
  it("normalizes pasted codes by stripping spaces and dashes", () => {
    expect(normalizePairingCode("ab c-12 3")).toBe("ABC123");
  });

  it("picks a sensible default device name from the user agent", () => {
    expect(defaultDeviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)")).toBe("iPhone");
    expect(defaultDeviceName("Mozilla/5.0 (iPad; CPU OS 18_0)")).toBe("iPad");
    expect(defaultDeviceName("Mozilla/5.0 (Linux; Android 15; Mobile)")).toBe("Phone");
    expect(defaultDeviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("Browser");
  });

  it("pre-fills the code from the route query, posts to /api/pair, saves token and reconnects", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          token: "paired-secret-token",
          device: {
            id: "d1",
            name: "Pixel 9",
            createdAt: "2026-12-06T00:00:00Z",
            lastSeenAt: null,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const { setTokenSpy, sockets } = mount("ab-c 123");
    const user = userEvent.setup();

    const codeInput = screen.getByLabelText("Pairing code") as HTMLInputElement;
    expect(codeInput.value).toBe("ABC123");
    expect(codeInput.getAttribute("autocomplete")).toBe("one-time-code");

    const nameInput = screen.getByLabelText("Device name");
    await user.clear(nameInput);
    await user.type(nameInput, "Pixel 9");
    await user.click(screen.getByRole("button", { name: "Pair device" }));

    await waitFor(() => {
      expect(localStorage.getItem("chorus.deviceToken")).toBe("paired-secret-token");
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/pair",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ code: "ABC123", deviceName: "Pixel 9" }),
      }),
    );
    expect(setTokenSpy).toHaveBeenCalledWith("paired-secret-token");
    expect(sockets.at(-1)?.url).toContain("token=paired-secret-token");
    expect(location.pathname).toBe("/");
  });

  it("shows an inline error when the server rejects an invalid or expired code", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ error: { code: "unauthorized", message: "Pairing code expired" } }),
        { status: 401, headers: { "content-type": "application/json" } },
      ),
    );
    mount();
    const user = userEvent.setup();

    await user.type(screen.getByLabelText("Pairing code"), "zz-99 11");
    await user.click(screen.getByRole("button", { name: "Pair device" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Pairing code expired");
    expect(localStorage.getItem("chorus.deviceToken")).toBeNull();
    expect((screen.getByLabelText("Pairing code") as HTMLInputElement).value).toBe("zz-99 11");
  });

  it("validates short codes before calling the network", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    mount();
    const user = userEvent.setup();

    await user.type(screen.getByLabelText("Pairing code"), "123");
    await user.click(screen.getByRole("button", { name: "Pair device" }));

    expect(screen.getByText(/Enter the 6-character code/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
