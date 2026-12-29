import { DEFAULT_PREFERENCES, type ClientFrame, type Preferences } from "@chorus/core";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyThemePreference } from "@/features/theme/useTheme";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { PreferencesProvider } from "./PreferencesProvider";
import { RpcProvider } from "./RpcProvider";
import { usePreferences, type PreferencesContextValue } from "./usePreferences";

type Request = Extract<ClientFrame, { t: "req" }>;

const latest: { current: PreferencesContextValue | null } = { current: null };

function Capture() {
  latest.current = usePreferences();
  return null;
}

function current(): PreferencesContextValue {
  if (latest.current === null) throw new Error("The preferences provider has not rendered");
  return latest.current;
}

function requests(frames: ClientFrame[], method: string): Request[] {
  return frames.filter((frame): frame is Request => frame.t === "req" && frame.method === method);
}

async function mountConfirmed(confirmed: Preferences = DEFAULT_PREFERENCES) {
  const fixture = rpcFixture();
  render(
    <RpcProvider client={fixture.client}>
      <PreferencesProvider>
        <Capture />
      </PreferencesProvider>
    </RpcProvider>,
  );
  act(() => fixture.socket().open());
  const get = await waitFor(() => {
    const request = requests(fixture.frames, "preferences.get")[0];
    if (request === undefined) throw new Error("preferences.get has not been requested");
    return request;
  });
  act(() => fixture.socket().receive({ t: "res", id: get.id, ok: true, result: confirmed }));
  await waitFor(() => expect(current().ready).toBe(true));

  const updates = () => requests(fixture.frames, "preferences.update");
  const confirm = (request: Request, result: Preferences) =>
    act(async () => {
      fixture.socket().receive({ t: "res", id: request.id, ok: true, result });
    });
  const reject = (request: Request, message: string) =>
    act(async () => {
      fixture.socket().receive({ t: "err", id: request.id, error: { code: "INTERNAL", message } });
    });
  const topic = fixture.frames.find(
    (frame) => frame.t === "sub" && frame.topic.kind === "preferences",
  );
  /** What the server sends to every window when the settings change. */
  const stream = (data: Preferences) =>
    act(async () => {
      const sub = topic?.t === "sub" ? topic.id : -1;
      fixture.socket().receive({ t: "snap", sub, seq: 0, data });
      fixture.socket().receive({ t: "sync", sub, seq: 0 });
    });
  return { ...fixture, updates, confirm, reject, stream };
}

beforeEach(() => {
  latest.current = null;
  applyThemePreference("dark");
});

afterEach(() => {
  cleanup();
  applyThemePreference("dark");
  vi.restoreAllMocks();
});

describe("PreferencesProvider.updatePreferences", () => {
  it("shows the change immediately, before the server answers", async () => {
    const rig = await mountConfirmed();
    expect(current().preferences.sendKey).toBe(DEFAULT_PREFERENCES.sendKey);

    let saving: Promise<Preferences> | undefined;
    act(() => {
      saving = current().updatePreferences({ sendKey: "mod-enter" });
    });
    expect(current().preferences.sendKey).toBe("mod-enter");
    await waitFor(() => expect(rig.updates()).toHaveLength(1));
    expect(rig.updates()[0]?.params).toMatchObject({ patch: { sendKey: "mod-enter" } });

    const confirmed = { ...DEFAULT_PREFERENCES, sendKey: "mod-enter" as const, panelMotionMs: 90 };
    await rig.confirm(rig.updates()[0] as Request, confirmed);
    await expect(saving).resolves.toEqual(confirmed);
    expect(current().preferences.panelMotionMs).toBe(90);
  });

  it("applies document-level preferences optimistically too", async () => {
    const rig = await mountConfirmed();
    act(() => {
      void current().updatePreferences({ colorblindDiff: true, panelMotionMs: 40 });
    });
    expect(document.documentElement.dataset.colorblindDiff).toBe("true");
    expect(document.documentElement.style.getPropertyValue("--panel-motion-ms")).toBe("40ms");
    await waitFor(() => expect(rig.updates()).toHaveLength(1));
  });

  it("rolls back to the last confirmed value and rethrows when the save fails", async () => {
    const rig = await mountConfirmed();

    let saving: Promise<Preferences> | undefined;
    act(() => {
      saving = current().updatePreferences({ sendKey: "mod-enter" });
    });
    const outcome = saving?.then(
      () => "saved",
      (error: unknown) => (error instanceof Error ? error.message : "unknown"),
    );
    expect(current().preferences.sendKey).toBe("mod-enter");
    await waitFor(() => expect(rig.updates()).toHaveLength(1));

    await rig.reject(rig.updates()[0] as Request, "disk is full");
    await expect(outcome).resolves.toBe("disk is full");
    expect(current().preferences.sendKey).toBe(DEFAULT_PREFERENCES.sendKey);
  });

  it("rolls back to the last server-confirmed state, not to the first optimistic one", async () => {
    const rig = await mountConfirmed();

    let first: Promise<Preferences> | undefined;
    act(() => {
      first = current().updatePreferences({ sendKey: "mod-enter" });
    });
    await waitFor(() => expect(rig.updates()).toHaveLength(1));
    await rig.confirm(rig.updates()[0] as Request, {
      ...DEFAULT_PREFERENCES,
      sendKey: "mod-enter",
    });
    await first;
    expect(current().preferences.sendKey).toBe("mod-enter");

    let second: Promise<Preferences> | undefined;
    act(() => {
      second = current().updatePreferences({ sendKey: "enter", streaming: "turn" });
    });
    const failure = second?.catch((error: unknown) => error);
    expect(current().preferences.streaming).toBe("turn");
    await waitFor(() => expect(rig.updates()).toHaveLength(2));
    await rig.reject(rig.updates()[1] as Request, "rejected");
    await failure;

    expect(current().preferences.sendKey).toBe("mod-enter");
    expect(current().preferences.streaming).toBe(DEFAULT_PREFERENCES.streaming);
  });

  it("sends two rapid updates one after the other, in the order they were made", async () => {
    const rig = await mountConfirmed();

    let first: Promise<Preferences> | undefined;
    let second: Promise<Preferences> | undefined;
    act(() => {
      first = current().updatePreferences({ sendKey: "mod-enter" });
      second = current().updatePreferences({ streaming: "turn" });
    });
    expect(current().preferences).toMatchObject({ sendKey: "mod-enter", streaming: "turn" });

    await waitFor(() => expect(rig.updates()).toHaveLength(1));
    await Promise.resolve();
    expect(rig.updates()).toHaveLength(1);
    expect(rig.updates()[0]?.params).toMatchObject({ patch: { sendKey: "mod-enter" } });

    await rig.confirm(rig.updates()[0] as Request, {
      ...DEFAULT_PREFERENCES,
      sendKey: "mod-enter",
    });
    await first;
    await waitFor(() => expect(rig.updates()).toHaveLength(2));
    expect(rig.updates()[1]?.params).toMatchObject({ patch: { streaming: "turn" } });
    expect(rig.updates()[1]?.params).not.toHaveProperty("patch.sendKey");
    // The first answer must not wipe the second, still-pending change from the screen.
    expect(current().preferences.streaming).toBe("turn");

    const final = {
      ...DEFAULT_PREFERENCES,
      sendKey: "mod-enter" as const,
      streaming: "turn" as const,
    };
    await rig.confirm(rig.updates()[1] as Request, final);
    await second;
    expect(current().preferences).toMatchObject({ sendKey: "mod-enter", streaming: "turn" });
  });

  it("still sends a queued update after the one before it failed", async () => {
    const rig = await mountConfirmed();

    let first: Promise<Preferences> | undefined;
    let second: Promise<Preferences> | undefined;
    act(() => {
      first = current().updatePreferences({ sendKey: "mod-enter" });
      second = current().updatePreferences({ streaming: "turn" });
    });
    const firstOutcome = first?.catch((error: unknown) => error);
    await waitFor(() => expect(rig.updates()).toHaveLength(1));
    await rig.reject(rig.updates()[0] as Request, "first failed");
    await firstOutcome;

    await waitFor(() => expect(rig.updates()).toHaveLength(2));
    await rig.confirm(rig.updates()[1] as Request, { ...DEFAULT_PREFERENCES, streaming: "turn" });
    await second;
    expect(current().preferences.sendKey).toBe(DEFAULT_PREFERENCES.sendKey);
    expect(current().preferences.streaming).toBe("turn");
  });

  it("drops the optimistic value and reloads when a failed update had no confirmed state to roll back to", async () => {
    const fixture = rpcFixture();
    render(
      <RpcProvider client={fixture.client}>
        <PreferencesProvider>
          <Capture />
        </PreferencesProvider>
      </RpcProvider>,
    );
    act(() => fixture.socket().open());
    await waitFor(() => expect(requests(fixture.frames, "preferences.get")).toHaveLength(1));
    expect(current().ready).toBe(false);

    let saving: Promise<Preferences> | undefined;
    act(() => {
      saving = current().updatePreferences({ sendKey: "mod-enter", colorblindDiff: true });
    });
    const outcome = saving?.catch((error: unknown) => error);
    expect(current().preferences.sendKey).toBe("mod-enter");
    expect(document.documentElement.dataset.colorblindDiff).toBe("true");

    const update = await waitFor(() => {
      const request = requests(fixture.frames, "preferences.update")[0];
      if (request === undefined) throw new Error("preferences.update was not sent");
      return request;
    });
    await act(async () => {
      fixture
        .socket()
        .receive({ t: "err", id: update.id, error: { code: "INTERNAL", message: "offline" } });
    });
    await outcome;

    expect(current().ready).toBe(false);
    expect(document.documentElement.dataset.colorblindDiff).toBe("false");
    await waitFor(() => expect(requests(fixture.frames, "preferences.get")).toHaveLength(2));

    const server = { ...DEFAULT_PREFERENCES, sendKey: "enter" as const, panelMotionMs: 75 };
    const reload = requests(fixture.frames, "preferences.get")[1] as Request;
    await act(async () => {
      fixture.socket().receive({ t: "res", id: reload.id, ok: true, result: server });
    });
    await waitFor(() => expect(current().ready).toBe(true));
    expect(current().preferences.sendKey).toBe("enter");
    expect(current().preferences.panelMotionMs).toBe(75);
  });
});

describe("settings changed in another window", () => {
  const unbound = { ...DEFAULT_PREFERENCES, keybindings: { "usage.open": null } };

  it("show here at once, theme and all", async () => {
    const rig = await mountConfirmed();
    await rig.stream({ ...DEFAULT_PREFERENCES, terminalJoin: true, colorblindDiff: true });
    expect(current().preferences.terminalJoin).toBe(true);
    expect(document.documentElement.dataset.colorblindDiff).toBe("true");
  });

  it("are shown when a change made here meanwhile was refused", async () => {
    const rig = await mountConfirmed();
    let saving: Promise<unknown> | undefined;
    act(() => {
      saving = current()
        .updatePreferences({ sendKey: "mod-enter" })
        .catch(() => undefined);
    });
    await waitFor(() => expect(rig.updates()).toHaveLength(1));
    await rig.stream(unbound);
    expect(current().preferences.sendKey).toBe("mod-enter");

    await rig.reject(rig.updates()[0] as Request, "disk is full");
    await saving;
    expect(current().preferences).toEqual(unbound);
  });

  it("stay when the answer to an older change made here comes after them", async () => {
    const rig = await mountConfirmed();
    act(() => {
      void current().updatePreferences({ sendKey: "mod-enter" });
    });
    await waitFor(() => expect(rig.updates()).toHaveLength(1));
    const mine = { ...DEFAULT_PREFERENCES, sendKey: "mod-enter" as const };
    await rig.stream(mine);
    await rig.stream({ ...unbound, sendKey: "mod-enter" });

    await rig.confirm(rig.updates()[0] as Request, mine);
    expect(current().preferences).toEqual({ ...unbound, sendKey: "mod-enter" });
  });

  it("are not undone by settings that were asked for before them", async () => {
    const rig = await mountConfirmed();
    act(() => void current().reload());
    const asked = await waitFor(() => {
      const request = requests(rig.frames, "preferences.get")[1];
      if (request === undefined) throw new Error("preferences.get was not sent again");
      return request;
    });
    await rig.stream(unbound);
    await rig.confirm(asked, DEFAULT_PREFERENCES);
    expect(current().preferences).toEqual(unbound);
  });
});
