import { NotFoundError } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LiveOutputHub,
  type LiveOutputEndReason,
  terminalKey,
} from "@/domain/streams/liveOutput.js";
import { TerminalService } from "@/domain/terminals/terminalService.js";
import { createNodePtySpawner } from "@/infrastructure/terminals/nodePtySpawner.js";

import { recordingLogger } from "@tests/support/loggers.js";

vi.setConfig({ testTimeout: 30_000 });

const TEST_SHELL = process.platform === "win32" ? "cmd.exe" : "/bin/sh";

interface LiveCollector {
  readonly writes: Array<{ mode: "replace" | "append"; text: string }>;
  readonly ended: LiveOutputEndReason[];
  text(): string;
  waitFor(predicate: (text: string) => boolean, timeoutMs?: number): Promise<string>;
  waitForEnd(timeoutMs?: number): Promise<LiveOutputEndReason>;
  unsubscribe(): void;
}

function subscribeCollector(hub: LiveOutputHub, terminalId: string): LiveCollector {
  const writes: Array<{ mode: "replace" | "append"; text: string }> = [];
  const ended: LiveOutputEndReason[] = [];
  let buffer = "";
  const waiters: Array<() => void> = [];

  const notify = (): void => {
    for (const wake of waiters.splice(0)) wake();
  };

  const unsubscribe = hub.subscribe(terminalKey(terminalId), {
    write(mode, text) {
      writes.push({ mode, text });
      buffer = mode === "replace" ? text : buffer + text;
      notify();
    },
    end(reason) {
      ended.push(reason);
      notify();
    },
  });

  const waitUntil = (check: () => boolean, label: string, timeoutMs: number): Promise<void> => {
    if (check()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Timed out after ${timeoutMs}ms waiting for ${label}; got: ${JSON.stringify(buffer)}`,
          ),
        );
      }, timeoutMs);
      const onUpdate = (): void => {
        if (check()) {
          clearTimeout(timer);
          resolve();
        } else {
          waiters.push(onUpdate);
        }
      };
      waiters.push(onUpdate);
    });
  };

  return {
    writes,
    ended,
    text: () => buffer,
    async waitFor(predicate, timeoutMs = 10_000) {
      await waitUntil(() => predicate(buffer), "matching terminal output", timeoutMs);
      return buffer;
    },
    async waitForEnd(timeoutMs = 10_000) {
      await waitUntil(() => ended.length > 0, "terminal stream end", timeoutMs);
      return ended[0]!;
    },
    unsubscribe,
  };
}

describe("TerminalService with real node-pty", () => {
  const activeServices: TerminalService[] = [];

  afterEach(() => {
    while (activeServices.length > 0) {
      activeServices.pop()?.shutdown();
    }
  });

  function createRealService(): { service: TerminalService; liveOutput: LiveOutputHub } {
    const liveOutput = new LiveOutputHub();
    const { logger } = recordingLogger();
    const spawner = createNodePtySpawner({ env: process.env, logger });
    let id = 0;
    const service = new TerminalService({
      spawner,
      liveOutput,
      resolveCwd: () => process.cwd(),
      newId: () => `real-term-${++id}`,
      logger,
      defaultShell: TEST_SHELL,
    });
    activeServices.push(service);
    return { service, liveOutput };
  }

  it("spawns a real shell, streams echoed output, resizes, and closes the channel on exit", async () => {
    const { service, liveOutput } = createRealService();
    const { terminalId } = await service.open({ projectId: "proj-1", cols: 80, rows: 24 });
    const collector = subscribeCollector(liveOutput, terminalId);

    // Wait for the shell to emit its initial prompt before sending commands.
    await collector.waitFor((text) => text.length > 0);

    service.input({ terminalId, data: "echo CHORUS_PTY_OK\r" });
    await collector.waitFor((text) => text.includes("CHORUS_PTY_OK"));

    const lateWrites: Array<{ mode: "replace" | "append"; text: string }> = [];
    const unsubscribeLate = liveOutput.subscribe(terminalKey(terminalId), {
      write: (mode, text) => lateWrites.push({ mode, text }),
      end: () => undefined,
    });
    expect(lateWrites[0]?.mode).toBe("replace");
    expect(lateWrites[0]?.text).toContain("CHORUS_PTY_OK");
    unsubscribeLate();

    expect(service.resize({ terminalId, cols: 100, rows: 30 })).toEqual({ ok: true });

    service.input({ terminalId, data: "exit\r" });
    const endReason = await collector.waitForEnd();

    expect(endReason).toBe("removed");
    expect(liveOutput.isOpen(terminalKey(terminalId))).toBe(false);
    expect(() => service.input({ terminalId, data: "echo after\r" })).toThrow(NotFoundError);
    collector.unsubscribe();
  });

  it("kills a live shell cleanly on shutdown without hanging", async () => {
    const { service, liveOutput } = createRealService();
    const { terminalId } = await service.open({ projectId: "proj-1", cols: 80, rows: 24 });
    const collector = subscribeCollector(liveOutput, terminalId);

    await collector.waitFor((text) => text.length > 0);

    service.shutdown();

    expect(collector.ended).toEqual(["removed"]);
    expect(liveOutput.isOpen(terminalKey(terminalId))).toBe(false);
    expect(() => service.input({ terminalId, data: "echo dead\r" })).toThrow(NotFoundError);
    collector.unsubscribe();
  });
});
