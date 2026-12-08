import type { ProviderEntry, Timer } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveOutputHub } from "@/domain/streams/liveOutput.js";
import type { Store } from "@/domain/persistence/store.js";
import type { PtyHandle, PtySpawner } from "@/domain/terminals/terminalPort.js";
import { TerminalService } from "@/domain/terminals/terminalService.js";
import { toIso } from "@/domain/timers/timerRecords.js";
import { TimerService } from "@/domain/timers/timerService.js";
import type { TerminalInfo } from "@/domain/timers/timerModel.js";

import { fileBackend, type StoreBackend } from "@tests/support/backends.js";
import { aProject, aProviderEntry, aTeamRun, aThread } from "@tests/support/entities.js";
import { recordingLogger } from "@tests/support/loggers.js";

const START = new Date(2026, 11, 9, 10, 0, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A shell that records what is typed into it; no real process is started. */
class RecordingPty implements PtyHandle {
  readonly typed: string[] = [];
  constructor(readonly pid: number) {}
  write(data: string): void {
    this.typed.push(data);
  }
  resize(): void {}
  kill(): void {}
  onData(): () => void {
    return () => undefined;
  }
  onExit(): () => void {
    return () => undefined;
  }
}

class RecordingSpawner implements PtySpawner {
  readonly shells: RecordingPty[] = [];
  spawn(): PtyHandle {
    const pty = new RecordingPty(4000 + this.shells.length);
    this.shells.push(pty);
    return pty;
  }
}

describe("timers through the service and SQLite", () => {
  let backend: StoreBackend;
  let store: Store;
  let service: TimerService;
  let providers: Map<string, ProviderEntry>;
  let outsideTerminals: () => Promise<TerminalInfo[]>;

  /** Targets that stand in for the app: nothing here reaches a real console or the Orca CLI. */
  const threads = { send: vi.fn() };
  const teams = { post: vi.fn() };
  const consoles = { sendMessage: vi.fn(), listTerminals: vi.fn(), focusTerminal: vi.fn() };
  let spawner: RecordingSpawner;
  let terminalService: TerminalService;

  function bootService(): TimerService {
    return new TimerService({
      store,
      threads,
      teams,
      terminals: terminalService,
      consoles,
      providers: { getEntry: (profileId) => providers.get(profileId) ?? null },
      logger: recordingLogger().logger,
    });
  }

  /** What closing and reopening Uriel does: stop, close the database, open the same file. */
  async function restart(): Promise<void> {
    service.stop();
    backend.close(store);
    store = backend.open();
    service = bootService();
    await service.start();
  }

  function quotaEntry(resetsAt: string | null): ProviderEntry {
    return {
      ...aProviderEntry("claude-main"),
      quota: {
        profileId: "claude-main",
        readAt: toIso(Date.now()),
        source: "cli-call",
        windows: [{ id: "five-hour", label: "5 hours", usedPercent: 98, resetsAt, pool: null }],
      },
    };
  }

  function stateOf(id: string): Timer["state"] | undefined {
    return store.getTimer(id)?.state;
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    backend = fileBackend();
    store = backend.open();
    store.transaction((tx) => {
      tx.putProject(aProject({ id: "project-1", name: "Demo" }));
      tx.putThread(aThread({ id: "thread-1", title: "Fix the build" }));
      tx.putTeamRun(aTeamRun({ id: "run-1", goal: "Ship the feature", status: "running" }));
    });
    providers = new Map();
    outsideTerminals = async () => [];
    threads.send.mockReset().mockResolvedValue({ runId: "run-1" });
    teams.post.mockReset().mockResolvedValue({ ok: true });
    consoles.sendMessage.mockReset().mockResolvedValue(undefined);
    consoles.listTerminals.mockReset().mockImplementation(() => outsideTerminals());
    consoles.focusTerminal.mockReset().mockResolvedValue(undefined);
    spawner = new RecordingSpawner();
    terminalService = new TerminalService({
      spawner,
      liveOutput: new LiveOutputHub(),
      resolveCwd: () => "C:/work/demo",
      newId: () => "term-1",
      logger: recordingLogger().logger,
    });
    service = bootService();
    await service.start();
  });

  afterEach(() => {
    service.stop();
    terminalService.shutdown();
    vi.useRealTimers();
    backend.dispose();
  });

  it("creates, fires, retries a failed target and keeps the history after a restart", async () => {
    consoles.sendMessage.mockRejectedValueOnce(new Error("the console was closed"));
    const created = await service.create({
      message: "run the tests again",
      targets: ["thread:thread-1", "universal:4242"],
      trigger: { type: "in", delayMs: 30 * MINUTE },
    });
    expect(created.state).toBe("scheduled");

    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    const fired = store.getTimer(created.id);
    expect(fired).toMatchObject({
      state: "partial",
      error: "universal:4242: the console was closed",
    });

    const retried = await service.retry({ id: created.id });
    expect(retried.state).toBe("sent");
    expect(threads.send).toHaveBeenCalledTimes(1);
    expect(consoles.sendMessage).toHaveBeenCalledTimes(2);

    await restart();
    await vi.advanceTimersByTimeAsync(2 * HOUR);

    expect(service.list().timers).toEqual([retried]);
    expect(threads.send).toHaveBeenCalledTimes(1);
  });

  it("cancels one timer and then all of them, and a cancelled timer stays cancelled after a restart", async () => {
    const draft = { message: "later", targets: ["thread:thread-1"] };
    const first = await service.create({ ...draft, trigger: { type: "in", delayMs: HOUR } });
    const second = await service.create({ ...draft, trigger: { type: "in", delayMs: 2 * HOUR } });
    const third = await service.create({ ...draft, trigger: { type: "in", delayMs: 3 * HOUR } });

    expect(service.cancel({ id: first.id }).state).toBe("cancelled");
    expect(service.cancelAll()).toEqual({ cancelled: 2 });
    expect(service.cancelAll()).toEqual({ cancelled: 0 });

    await restart();
    await vi.advanceTimersByTimeAsync(4 * HOUR);

    expect(threads.send).not.toHaveBeenCalled();
    expect([first, second, third].map((timer) => stateOf(timer.id))).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
    ]);
    expect(service.list().timers).toHaveLength(3);
  });

  it("keeps a pending timer across a restart and fires it once, at its time", async () => {
    const created = await service.create({
      message: "after the restart",
      targets: ["thread:thread-1"],
      trigger: { type: "in", delayMs: HOUR },
    });
    await vi.advanceTimersByTimeAsync(20 * MINUTE);

    await restart();
    await vi.advanceTimersByTimeAsync(40 * MINUTE - 1);
    expect(threads.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(threads.send).toHaveBeenCalledTimes(1);

    await restart();
    await vi.advanceTimersByTimeAsync(3 * HOUR);

    expect(stateOf(created.id)).toBe("sent");
    expect(threads.send).toHaveBeenCalledTimes(1);
  });

  it("fires a timer whose time passed while Uriel was closed once, promptly, and never twice", async () => {
    const created = await service.create({
      message: "missed",
      targets: ["thread:thread-1"],
      trigger: { type: "in", delayMs: 30 * MINUTE },
    });
    service.stop();
    backend.close(store);

    vi.setSystemTime(START.getTime() + 3 * HOUR);
    store = backend.open();
    service = bootService();
    await service.start();
    await vi.advanceTimersByTimeAsync(10);

    expect(stateOf(created.id)).toBe("sent");
    expect(threads.send).toHaveBeenCalledTimes(1);

    await restart();
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(threads.send).toHaveBeenCalledTimes(1);
  });

  it("sends to a Chorus terminal with a carriage return and to a team run's board", async () => {
    await terminalService.open({ projectId: "project-1", cols: 80, rows: 24 });

    const result = await service.sendNow({
      message: "npm test",
      targets: ["chorus_terminal:term-1", "team:run-1"],
    });

    expect(result.state).toBe("sent");
    expect(spawner.shells[0]?.typed).toEqual(["npm test\r"]);
    expect(teams.post).toHaveBeenCalledWith({ runId: "run-1", to: "all", text: "npm test" });
  });

  it("waits for a limit's reset time, keeps waiting across a restart, then fires at the reset", async () => {
    providers.set("claude-main", quotaEntry(null));
    const created = await service.create({
      message: "continue",
      targets: ["thread:thread-1"],
      trigger: { type: "limit_reset", profileId: "claude-main" },
    });
    expect(created).toMatchObject({ state: "scheduled", fireAt: null });
    await vi.advanceTimersByTimeAsync(HOUR);
    await restart();
    expect(threads.send).not.toHaveBeenCalled();

    const resetAt = Date.now() + 3 * HOUR;
    providers.set("claude-main", quotaEntry(toIso(resetAt)));
    expect(await service.refreshLimitResets()).toBe(1);
    await restart();
    await vi.advanceTimersByTimeAsync(3 * HOUR - 1);
    expect(threads.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(threads.send).toHaveBeenCalledTimes(1);
    expect(store.getTimer(created.id)).toMatchObject({
      state: "sent",
      fireAt: toIso(resetAt),
      deliveredAt: toIso(resetAt),
    });
  });

  it("lists Chorus threads, running team runs, Chorus terminals and outside terminals", async () => {
    await terminalService.open({ projectId: "project-1", cols: 80, rows: 24 });
    outsideTerminals = async () => [
      { handle: "term_orca1", title: "claude", project: "Trim", branch: "main", source: "orca" },
      { handle: "universal:4242", title: "PowerShell", source: "universal", isCurrent: true },
    ];

    const { targets } = await service.targets();

    expect(targets.map((target) => `${target.kind} ${target.handle}`)).toEqual([
      "thread thread:thread-1",
      "team team:run-1",
      "chorus_terminal chorus_terminal:term-1",
      "orca_terminal term_orca1",
      "console universal:4242",
    ]);

    outsideTerminals = async () => {
      throw new Error("orca is not running");
    };
    expect((await service.targets()).targets).toHaveLength(3);
  });

  it("brings an outside terminal to the front through the adapter", async () => {
    await service.focusTarget({ handle: "universal:4242" });

    expect(consoles.focusTerminal).toHaveBeenCalledWith("universal:4242");
  });
});
