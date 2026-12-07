import type { ClientFrame, UsageHistory } from "@chorus/core";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PreferencesProvider } from "@/features/sync/PreferencesProvider";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { UsageView } from "./UsageView";

type Request = Extract<ClientFrame, { t: "req" }>;

const HISTORY: UsageHistory = {
  range: "7d",
  totalTurns: 12,
  totalInputTokens: 240_000,
  totalOutputTokens: 60_000,
  totalCachedInputTokens: 180_000,
  cacheHitRate: 0.75,
  estimatedCostUsd: 4.25,
  byModel: [
    {
      profileId: "claude",
      providerKind: "claude",
      model: "opus-5.5",
      turns: 12,
      inputTokens: 240_000,
      outputTokens: 60_000,
      cachedInputTokens: 180_000,
      estimatedCostUsd: 4.25,
    },
  ],
  byDay: [
    {
      day: "2026-12-05",
      turns: 5,
      inputTokens: 100_000,
      outputTokens: 20_000,
      cachedInputTokens: 70_000,
      estimatedCostUsd: 2,
    },
    {
      day: "2026-12-06",
      turns: 7,
      inputTokens: 140_000,
      outputTokens: 40_000,
      cachedInputTokens: 110_000,
      estimatedCostUsd: 2.25,
    },
  ],
};

async function mountUsage() {
  const fixture = rpcFixture();
  render(
    <RpcProvider client={fixture.client}>
      <PreferencesProvider>
        <ToastProvider>
          <UsageView />
        </ToastProvider>
      </PreferencesProvider>
    </RpcProvider>,
  );
  await act(async () => {
    fixture.socket().open();
  });
  const last = fixture.frames
    .filter((frame): frame is Request => frame.t === "req" && frame.method === "usage.history")
    .at(-1);
  await act(async () => {
    if (last) fixture.socket().receive({ t: "res", id: last.id, ok: true, result: HISTORY });
  });
  return { ...fixture, user: userEvent.setup() };
}

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  // The usage page reads preferences and the shell; no shell snapshot is needed here.
  vi.spyOn(window, "matchMedia").mockImplementation((media) =>
    Object.assign(new EventTarget(), {
      matches: false,
      media,
      onchange: null,
      addListener() {},
      removeListener() {},
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("UsageView", () => {
  it("renders the KPIs and daily chart for the selected range", async () => {
    await mountUsage();
    expect(await screen.findByText("Estimated cost")).toBeTruthy();
    expect(screen.getByText("$4.25")).toBeTruthy();
    expect(screen.getByText("Cache hit rate")).toBeTruthy();
    expect(screen.getByText("75%")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Daily usage" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Usage by model" })).toBeNull();
  });

  it("switches tabs from the keyboard: T shows models, L shows limits, C shows the chart", async () => {
    await mountUsage();
    await screen.findByText("Estimated cost");

    act(() => {
      fireEvent.keyDown(window, { key: "t" });
    });
    expect(screen.getByRole("button", { name: /Tokens/ }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByRole("region", { name: "Usage by model" })).toBeTruthy();

    act(() => {
      fireEvent.keyDown(window, { key: "l" });
    });
    expect(screen.getByRole("region", { name: "Provider limits" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh all" })).toBeTruthy();

    act(() => {
      fireEvent.keyDown(window, { key: "c" });
    });
    expect(screen.getByRole("region", { name: "Daily usage" })).toBeTruthy();
  });

  it("requests the 90d range when the range button is used", async () => {
    const rig = await mountUsage();
    await screen.findByText("Estimated cost");
    await rig.user.click(screen.getByRole("button", { name: "90d" }));
    const rangeReq = rig.frames
      .filter((frame) => frame.t === "req" && frame.method === "usage.history")
      .at(-1);
    expect(rangeReq?.t).toBe("req");
    if (rangeReq?.t === "req") {
      expect(rangeReq.params).toEqual({ range: "90d" });
      act(() =>
        rig.socket().receive({
          t: "res",
          id: rangeReq.id,
          ok: true,
          result: { ...HISTORY, range: "90d" },
        }),
      );
    }
    expect(
      await screen
        .findByRole("button", { name: "90d" })
        .then((button) => button.getAttribute("aria-pressed")),
    ).toBe("true");
  });
});
