import { afterEach, describe, expect, it } from "vitest";

import {
  PERMISSION_MODE_ORDER,
  ProviderError,
  ValidationError,
  type ProviderProfile,
} from "@chorus/core";

import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";

import {
  closeAndDrain,
  makeDeps,
  makeWorkspace,
  NOW,
  openHarness,
  REPLAY_PROFILE,
  removeWorkspaces,
} from "./replayHarness.js";

afterEach(() => {
  removeWorkspaces();
});

describe("replay adapter", () => {
  it("probes as installed with the two replay models and never needs a binary", async () => {
    const adapter = createReplayAdapter(REPLAY_PROFILE, makeDeps());
    const status = await adapter.probe();

    expect(status).toEqual({
      profileId: REPLAY_PROFILE.id,
      installed: true,
      version: "replay-1",
      signedIn: "yes",
      binaryPath: null,
      models: [
        expect.objectContaining({ id: "replay-fast" }),
        expect.objectContaining({ id: "replay-slow" }),
      ],
      warnings: [],
      checkedAt: NOW,
    });
  });

  it("reads a synthetic two-window quota with reset times taken from the clock", async () => {
    const adapter = createReplayAdapter(REPLAY_PROFILE, makeDeps());
    const usage = await adapter.readQuota();

    expect(usage).toEqual({
      profileId: REPLAY_PROFILE.id,
      windows: [
        {
          id: "five_hour",
          label: "5-hour window",
          usedPercent: 12,
          resetsAt: "2026-12-06T17:00:00.000Z",
          pool: null,
        },
        {
          id: "weekly",
          label: "Weekly",
          usedPercent: 30,
          resetsAt: "2026-12-13T12:00:00.000Z",
          pool: null,
        },
      ],
      readAt: NOW,
      source: "cli-call",
    });
  });

  it("advertises every capability except image input and every permission mode", () => {
    const capabilities = createReplayAdapter(REPLAY_PROFILE, makeDeps()).capabilities();

    expect(capabilities.permissionModes).toEqual(PERMISSION_MODE_ORDER);
    const flags = Object.entries(capabilities).filter(([key]) => key !== "permissionModes");
    expect(flags.filter(([, value]) => value === false)).toEqual([["supportsImages", false]]);
  });

  it("rejects a profile that is not a replay profile", () => {
    const claudeProfile: ProviderProfile = { ...REPLAY_PROFILE, kind: "claude" };
    expect(() => createReplayAdapter(claudeProfile, makeDeps())).toThrow(ValidationError);
  });

  it("rejects an invalid stepDelayMs and an invalid custom scenario", () => {
    expect(() => createReplayAdapter(REPLAY_PROFILE, makeDeps(), { stepDelayMs: -1 })).toThrow(
      ValidationError,
    );
    expect(() =>
      createReplayAdapter(REPLAY_PROFILE, makeDeps(), {
        scenarios: [{ id: "bad", title: "bad", match: "(", steps: [] }],
      }),
    ).toThrow(ValidationError);
  });

  it("reports the native session id on open and keeps the session ready", async () => {
    const harness = await openHarness({});
    const nativeId = harness.session.nativeSessionId();
    await closeAndDrain(harness);

    expect(nativeId).not.toBeNull();
    expect(harness.tap.events[0]).toEqual({
      type: "session.updated",
      status: "ready",
      nativeSessionId: nativeId,
      model: "replay-fast",
      cliVersion: "replay-1",
    });
  });

  it("rejects a relative working directory before opening anything", async () => {
    const adapter = createReplayAdapter(REPLAY_PROFILE, makeDeps(), { stepDelayMs: 0 });
    await expect(
      adapter.open({ cwd: "relative/dir", model: { model: "replay-fast" }, mode: "auto" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects an unknown model at open", async () => {
    const adapter = createReplayAdapter(REPLAY_PROFILE, makeDeps(), { stepDelayMs: 0 });
    await expect(
      adapter.open({ cwd: makeWorkspace(), model: { model: "gpt-unknown" }, mode: "auto" }),
    ).rejects.toMatchObject({ code: "validation" });
  });

  it("rejects an already-aborted start with a ProviderError and launches nothing", async () => {
    const adapter = createReplayAdapter(REPLAY_PROFILE, makeDeps(), { stepDelayMs: 0 });
    const controller = new AbortController();
    controller.abort();

    const error: unknown = await adapter
      .open({
        cwd: makeWorkspace(),
        model: { model: "replay-fast" },
        mode: "auto",
        signal: controller.signal,
      })
      .then(
        () => null,
        (caught: unknown) => caught,
      );
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ failure: { class: "transport_error", retryable: true } });
  });

  it("resumes a native session id it issued and keeps the same id", async () => {
    const adapter = createReplayAdapter(REPLAY_PROFILE, makeDeps(), { stepDelayMs: 0 });
    const first = await adapter.open({
      cwd: makeWorkspace(),
      model: { model: "replay-fast" },
      mode: "auto",
    });
    const issued = first.nativeSessionId() ?? "";
    await first.close();

    const resumed = await adapter.open({
      cwd: makeWorkspace(),
      model: { model: "replay-fast" },
      mode: "auto",
      resume: { nativeSessionId: issued, fork: false },
    });
    expect(resumed.nativeSessionId()).toBe(issued);
    await resumed.close();
  });

  it("forks a session into a new native session id", async () => {
    const adapter = createReplayAdapter(REPLAY_PROFILE, makeDeps(), { stepDelayMs: 0 });
    const source = await adapter.open({
      cwd: makeWorkspace(),
      model: { model: "replay-fast" },
      mode: "auto",
    });
    const issued = source.nativeSessionId() ?? "";
    await source.close();

    const forked = await adapter.open({
      cwd: makeWorkspace(),
      model: { model: "replay-fast" },
      mode: "auto",
      resume: { nativeSessionId: issued, fork: true },
    });
    expect(forked.nativeSessionId()).not.toBeNull();
    expect(forked.nativeSessionId()).not.toBe(issued);
    await forked.close();
  });

  it("refuses to resume a session id this process never issued", async () => {
    const adapter = createReplayAdapter(REPLAY_PROFILE, makeDeps(), { stepDelayMs: 0 });
    const error: unknown = await adapter
      .open({
        cwd: makeWorkspace(),
        model: { model: "replay-fast" },
        mode: "auto",
        resume: { nativeSessionId: "never-issued", fork: false },
      })
      .then(
        () => null,
        (caught: unknown) => caught,
      );
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ failure: { code: "unknown_session" } });
  });
});
