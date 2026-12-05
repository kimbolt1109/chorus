import { EventEmitter } from "node:events";

import { ProviderError } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import { spawnCli, type CliProcess } from "@/infrastructure/process/cliProcess.js";

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: spawnMock };
});

class ChildWithoutStdio extends EventEmitter {
  readonly pid = undefined;
  readonly stdin = null;
  readonly stdout = null;
  readonly stderr = null;
}

function failSpawnWithoutStdio(code: string): void {
  spawnMock.mockImplementationOnce(() => {
    const child = new ChildWithoutStdio();
    process.nextTick(() => {
      child.emit("error", Object.assign(new Error(`spawn ${code}`), { code }));
    });
    return child;
  });
}

function spawnFake(): CliProcess {
  return spawnCli({ command: "agent", args: [], cwd: process.cwd(), env: {} });
}

describe("spawnCli when the OS cannot create the stdio pipes", () => {
  it("rejects exited with a transport_error naming the system error code", async () => {
    failSpawnWithoutStdio("EMFILE");
    const proc = spawnFake();
    const failure: unknown = await proc.exited.catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(ProviderError);
    expect(failure).toMatchObject({
      message: "could not start agent: EMFILE",
      failure: { class: "transport_error", retryable: false },
    });
  });

  it("reports pid -1 and an empty line stream instead of throwing", async () => {
    failSpawnWithoutStdio("ENFILE");
    const proc = spawnFake();
    proc.exited.catch(() => undefined);
    expect(proc.pid).toBe(-1);
    const lines: string[] = [];
    for await (const line of proc.lines) lines.push(line);
    expect(lines).toEqual([]);
  });

  it("throws a transport_error when writing to the process that never started", () => {
    failSpawnWithoutStdio("EMFILE");
    const proc = spawnFake();
    proc.exited.catch(() => undefined);
    expect(() => proc.write("hello")).toThrow(ProviderError);
  });
});
