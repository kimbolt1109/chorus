import { NotFoundError, ValidationError, type ProviderEntry, type Timer } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Store } from "@/domain/persistence/store.js";

import { memoryBackend } from "@tests/support/backends.js";
import { aProviderEntry } from "@tests/support/entities.js";
import { recordingLogger } from "@tests/support/loggers.js";

import { toIso } from "./timerRecords.js";
import { TimerService } from "./timerService.js";

const START = new Date(2026, 11, 9, 10, 0, 0, 0);
const MINUTE = 60_000;

describe("TimerService", () => {
  const backend = memoryBackend();
  let store: Store;
  let service: TimerService;
  let quota: Map<string, ProviderEntry>;

  const threads = { send: vi.fn() };
  const teams = { post: vi.fn() };
  const terminals = { input: vi.fn(), listOpenTerminals: vi.fn() };
  const consoles = { sendMessage: vi.fn(), listTerminals: vi.fn(), focusTerminal: vi.fn() };

  function makeService(): TimerService {
    let next = 0;
    return new TimerService({
      store,
      threads,
      teams,
      terminals,
      consoles,
      providers: { getEntry: (profileId) => quota.get(profileId) ?? null },
      newId: () => `timer-${(next += 1)}`,
      logger: recordingLogger().logger,
    });
  }

  function claudeEntry(resetsAt: string | null): ProviderEntry {
    return {
      ...aProviderEntry("claude-main"),
      quota: {
        profileId: "claude-main",
        readAt: toIso(Date.now()),
        source: "cli-call",
        windows: [{ id: "five-hour", label: "5 hours", usedPercent: 97, resetsAt, pool: null }],
      },
    };
  }

  function storedState(id: string): Timer["state"] | undefined {
    return store.getTimer(id)?.state;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    store = backend.open();
    quota = new Map();
    threads.send.mockReset().mockResolvedValue({ runId: "run-1" });
    teams.post.mockReset().mockResolvedValue({ ok: true });
    terminals.input.mockReset().mockReturnValue({ ok: true });
    terminals.listOpenTerminals.mockReset().mockReturnValue([]);
    consoles.sendMessage.mockReset().mockResolvedValue(undefined);
    consoles.listTerminals.mockReset().mockResolvedValue([]);
    consoles.focusTerminal.mockReset().mockResolvedValue(undefined);
    service = makeService();
  });

  afterEach(() => {
    service.stop();
    vi.useRealTimers();
    backend.dispose();
  });

  describe("scheduling", () => {
    it("stores a timer, fires it at its time and keeps it as history", async () => {
      await service.start();

      const created = await service.create({
        message: "continue",
        targets: ["thread:t-1"],
        trigger: { type: "in", delayMs: 30 * MINUTE },
      });

      expect(created).toMatchObject({
        state: "scheduled",
        fireAt: toIso(START.getTime() + 30 * MINUTE),
        deliveredAt: null,
        deliveries: [],
      });
      await vi.advanceTimersByTimeAsync(30 * MINUTE - 1);
      expect(threads.send).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);

      expect(threads.send).toHaveBeenCalledTimes(1);
      expect(threads.send).toHaveBeenCalledWith(
        { threadId: "t-1", text: "continue", attachments: [], delivery: "queue" },
        { fromOwner: true },
      );
      expect(service.list().timers).toEqual([
        {
          ...created,
          state: "sent",
          deliveredAt: toIso(START.getTime() + 30 * MINUTE),
          deliveries: [{ handle: "thread:t-1", status: "sent", error: null }],
        },
      ]);
    });

    it("fires a clock time that already passed tomorrow, by the engine's clock rule", async () => {
      await service.start();

      const created = await service.create({
        message: "morning",
        targets: ["thread:t-1"],
        trigger: { type: "at", time: "09:30" },
      });

      expect(created.fireAt).toBe(toIso(new Date(2026, 11, 10, 9, 30).getTime()));
    });

    it("sends once to a target repeated in the draft", async () => {
      await service.start();

      const created = await service.create({
        message: "once",
        targets: ["thread:t-1", "thread:t-1"],
        trigger: { type: "in", delayMs: MINUTE },
      });
      await vi.advanceTimersByTimeAsync(MINUTE);

      expect(created.targets).toEqual(["thread:t-1"]);
      expect(threads.send).toHaveBeenCalledTimes(1);
    });

    it("rejects a malformed target handle when the timer is created", async () => {
      await expect(
        service.create({
          message: "x",
          targets: ["thread:"],
          trigger: { type: "in", delayMs: MINUTE },
        }),
      ).rejects.toThrow(ValidationError);
      expect(service.list().timers).toEqual([]);
    });

    it("fires a timer that slept through a Windows sleep, once", async () => {
      await service.start();
      const created = await service.create({
        message: "wake up",
        targets: ["thread:t-1"],
        trigger: { type: "in", delayMs: 30 * MINUTE },
      });

      vi.setSystemTime(START.getTime() + 31 * MINUTE);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(storedState(created.id)).toBe("sent");
      expect(threads.send).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(60 * MINUTE);
      expect(threads.send).toHaveBeenCalledTimes(1);
    });
  });

  describe("start and stop", () => {
    it("fires a stored timer whose time passed while Uriel was closed, once, at start", async () => {
      store.saveTimer({
        id: "stored-1",
        message: "missed",
        targets: ["thread:t-1"],
        trigger: { type: "in", delayMs: MINUTE },
        state: "scheduled",
        fireAt: toIso(START.getTime() - 5 * MINUTE),
        createdAt: toIso(START.getTime() - 10 * MINUTE),
        deliveredAt: null,
        deliveries: [],
        error: null,
      });

      await service.start();
      await vi.advanceTimersByTimeAsync(10);
      await service.start();
      await vi.advanceTimersByTimeAsync(10 * MINUTE);

      expect(threads.send).toHaveBeenCalledTimes(1);
      expect(storedState("stored-1")).toBe("sent");
    });

    it("keeps a pending timer stored but disarmed after stop", async () => {
      await service.start();
      const created = await service.create({
        message: "later",
        targets: ["thread:t-1"],
        trigger: { type: "in", delayMs: 5 * MINUTE },
      });

      service.stop();
      await vi.advanceTimersByTimeAsync(10 * MINUTE);

      expect(threads.send).not.toHaveBeenCalled();
      expect(storedState(created.id)).toBe("scheduled");
    });

    it("stores a timer created before start and arms it at start", async () => {
      const created = await service.create({
        message: "early",
        targets: ["thread:t-1"],
        trigger: { type: "in", delayMs: 5 * MINUTE },
      });

      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      expect(threads.send).not.toHaveBeenCalled();

      await service.start();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(threads.send).toHaveBeenCalledTimes(1);
      expect(storedState(created.id)).toBe("sent");
    });
  });

  describe("delivery results", () => {
    it("is partial when one of two targets fails, and a retry sends only to the failed one", async () => {
      consoles.sendMessage.mockRejectedValueOnce(new Error("console closed"));
      await service.start();
      const created = await service.create({
        message: "status?",
        targets: ["thread:t-1", "universal:4242"],
        trigger: { type: "in", delayMs: MINUTE },
      });

      await vi.advanceTimersByTimeAsync(MINUTE);

      expect(store.getTimer(created.id)).toMatchObject({
        state: "partial",
        error: "universal:4242: console closed",
        deliveries: [
          { handle: "thread:t-1", status: "sent", error: null },
          { handle: "universal:4242", status: "failed", error: "console closed" },
        ],
      });

      const retried = await service.retry({ id: created.id });

      expect(threads.send).toHaveBeenCalledTimes(1);
      expect(consoles.sendMessage).toHaveBeenCalledTimes(2);
      expect(retried).toMatchObject({ state: "sent", error: null });
      expect(retried.deliveries.map((d) => d.status)).toEqual(["sent", "sent"]);
      expect(store.getTimer(created.id)).toEqual(retried);
    });

    it("is failed when every target fails and stays failed when the retry fails too", async () => {
      consoles.sendMessage.mockRejectedValue(new Error("no console"));
      await service.start();

      const result = await service.sendNow({ message: "hi", targets: ["universal:1", "term_x"] });
      const retried = await service.retry({ id: result.id });

      expect(result.state).toBe("failed");
      expect(result.deliveredAt).toBeNull();
      expect(retried.state).toBe("failed");
      expect(retried.deliveredAt).toBeNull();
      expect(consoles.sendMessage).toHaveBeenCalledTimes(4);
    });

    it("refuses to retry a timer that was sent or is still scheduled", async () => {
      const sent = await service.sendNow({ message: "hi", targets: ["thread:t-1"] });
      const scheduled = await service.create({
        message: "later",
        targets: ["thread:t-1"],
        trigger: { type: "in", delayMs: MINUTE },
      });

      await expect(service.retry({ id: sent.id })).rejects.toThrow(ValidationError);
      await expect(service.retry({ id: scheduled.id })).rejects.toThrow(ValidationError);
      await expect(service.retry({ id: "missing" })).rejects.toThrow(NotFoundError);
    });

    it("does not retry the same timer twice at once", async () => {
      consoles.sendMessage.mockRejectedValueOnce(new Error("down"));
      const failed = await service.sendNow({ message: "hi", targets: ["universal:1"] });
      let release: () => void = () => undefined;
      consoles.sendMessage.mockImplementationOnce(
        () => new Promise<void>((resolve) => (release = resolve)),
      );

      const first = service.retry({ id: failed.id });
      await expect(service.retry({ id: failed.id })).rejects.toThrow(/already being retried/);
      release();

      await expect(first).resolves.toMatchObject({ state: "sent" });
    });

    it("sends now to every kind of target and records the result as history", async () => {
      const result = await service.sendNow({
        message: "ping",
        targets: ["thread:t-1", "team:run-1", "chorus_terminal:term-1", "term_orca", "universal:7"],
      });

      expect(result.state).toBe("sent");
      expect(result.deliveredAt).not.toBeNull();
      expect(threads.send).toHaveBeenCalledTimes(1);
      expect(teams.post).toHaveBeenCalledWith({ runId: "run-1", to: "all", text: "ping" });
      expect(terminals.input).toHaveBeenCalledWith({ terminalId: "term-1", data: "ping\r" });
      expect(consoles.sendMessage.mock.calls).toEqual([
        ["term_orca", "ping"],
        ["universal:7", "ping"],
      ]);
      expect(service.list().timers.map((timer) => timer.id)).toEqual([result.id]);
    });
  });

  describe("cancelling", () => {
    it("cancels a scheduled timer so it never fires, and keeps it listed", async () => {
      await service.start();
      const created = await service.create({
        message: "never",
        targets: ["thread:t-1"],
        trigger: { type: "in", delayMs: MINUTE },
      });

      const cancelled = service.cancel({ id: created.id });
      await vi.advanceTimersByTimeAsync(5 * MINUTE);

      expect(cancelled.state).toBe("cancelled");
      expect(threads.send).not.toHaveBeenCalled();
      expect(service.list().timers).toEqual([cancelled]);
    });

    it("returns a finished timer unchanged and rejects an unknown id", async () => {
      const sent = await service.sendNow({ message: "hi", targets: ["thread:t-1"] });

      expect(service.cancel({ id: sent.id })).toEqual(sent);
      expect(() => service.cancel({ id: "missing" })).toThrow(NotFoundError);
    });

    it("cancels every scheduled timer, armed or waiting for a reset time, and counts them", async () => {
      quota.set("claude-main", claudeEntry(null));
      await service.start();
      const draft = { message: "x", targets: ["thread:t-1"] };
      await service.create({ ...draft, trigger: { type: "in", delayMs: MINUTE } });
      await service.create({ ...draft, trigger: { type: "in", delayMs: 2 * MINUTE } });
      await service.create({
        ...draft,
        trigger: { type: "limit_reset", profileId: "claude-main" },
      });
      const done = await service.sendNow(draft);

      const result = service.cancelAll();
      await vi.advanceTimersByTimeAsync(5 * MINUTE);

      expect(result).toEqual({ cancelled: 3 });
      expect(threads.send).toHaveBeenCalledTimes(1);
      expect(service.list().timers.filter((t) => t.state === "cancelled")).toHaveLength(3);
      expect(store.getTimer(done.id)?.state).toBe("sent");
    });
  });

  describe("limit reset trigger", () => {
    const profile = "claude-main";

    it("fires at the busiest limit's reset time", async () => {
      quota.set(profile, claudeEntry(toIso(START.getTime() + 2 * 60 * MINUTE)));
      await service.start();

      const created = await service.create({
        message: "continue",
        targets: ["thread:t-1"],
        trigger: { type: "limit_reset", profileId: profile },
      });
      await vi.advanceTimersByTimeAsync(2 * 60 * MINUTE - 1);
      expect(threads.send).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(created.fireAt).toBe(toIso(START.getTime() + 2 * 60 * MINUTE));
      expect(storedState(created.id)).toBe("sent");
    });

    it("waits with no fire time while the reset is unknown, then arms when providers update", async () => {
      quota.set(profile, claudeEntry(null));
      await service.start();
      const created = await service.create({
        message: "continue",
        targets: ["thread:t-1"],
        trigger: { type: "limit_reset", profileId: profile },
      });
      await vi.advanceTimersByTimeAsync(60 * MINUTE);

      expect(created).toMatchObject({ state: "scheduled", fireAt: null });
      expect(await service.refreshLimitResets()).toBe(0);
      expect(threads.send).not.toHaveBeenCalled();

      quota.set(profile, claudeEntry(toIso(Date.now() + 10 * MINUTE)));
      expect(await service.refreshLimitResets()).toBe(1);
      expect(store.getTimer(created.id)?.fireAt).toBe(toIso(Date.now() + 10 * MINUTE));
      expect(await service.refreshLimitResets()).toBe(0);
      await vi.advanceTimersByTimeAsync(10 * MINUTE);

      expect(threads.send).toHaveBeenCalledTimes(1);
      expect(storedState(created.id)).toBe("sent");
    });

    it("rejects a limit reset for a profile that does not exist", async () => {
      await expect(
        service.create({
          message: "continue",
          targets: ["thread:t-1"],
          trigger: { type: "limit_reset", profileId: "nope" },
        }),
      ).rejects.toThrow(NotFoundError);
      expect(service.list().timers).toEqual([]);
    });

    it("looks the reset up again when the service starts", async () => {
      quota.set(profile, claudeEntry(null));
      const waiting = await service.create({
        message: "continue",
        targets: ["thread:t-1"],
        trigger: { type: "limit_reset", profileId: profile },
      });
      quota.set(profile, claudeEntry(toIso(Date.now() + 5 * MINUTE)));

      await service.start();
      await vi.advanceTimersByTimeAsync(5 * MINUTE);

      expect(storedState(waiting.id)).toBe("sent");
    });
  });
});
