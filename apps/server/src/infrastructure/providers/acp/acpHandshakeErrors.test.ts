import { ProviderError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";
import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import { explainStartupFailure, sendRequest } from "@/infrastructure/providers/acp/acpHandshake.js";

describe("sendRequest", () => {
  it("returns the agent's result", async () => {
    await expect(sendRequest(() => Promise.resolve({ ok: 1 }), "m", {}, 5)).resolves.toEqual({
      ok: 1,
    });
  });

  it("turns an error answer into a ProviderError that names the method and keeps the code", async () => {
    const failure = await sendRequest(
      () => Promise.reject(new JsonRpcError(-32602, "Unknown model ID: x")),
      "session/set_config_option",
      {},
      5,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProviderError);
    expect((failure as ProviderError).failure).toMatchObject({
      message: "session/set_config_option failed: Unknown model ID: x",
      code: "-32602",
    });
  });

  it("redacts secrets in the agent's message", async () => {
    const failure = await sendRequest(
      () => Promise.reject(new JsonRpcError(-32603, "denied api_key=sk-abcdef0123456789abcdef")),
      "session/new",
      {},
      5,
    ).catch((error: unknown) => error);
    expect((failure as ProviderError).failure.message).not.toContain("sk-abcdef");
  });

  it("passes any other error through unchanged", async () => {
    const timeout = new ProviderError({
      class: "transport_error",
      message: "timed out",
      retryable: true,
    });
    await expect(sendRequest(() => Promise.reject(timeout), "m", {}, 5)).rejects.toBe(timeout);
  });
});

describe("explainStartupFailure", () => {
  function fakeProcess(overrides: Partial<CliProcess> & { tail?: string }): CliProcess {
    return {
      pid: 123,
      lines: (async function* () {})(),
      write: () => undefined,
      closeStdin: () => undefined,
      stderrTail: () => overrides.tail ?? "",
      exited: new Promise<CliExit>(() => undefined),
      terminate: () => Promise.resolve({ code: 0, signal: null }),
      ...overrides,
    };
  }

  const transport = new ProviderError({
    class: "transport_error",
    message: "initialize failed: the process ended",
    retryable: true,
  });

  it("returns the launch failure of a process that never started", async () => {
    const launch = new ProviderError({
      class: "transport_error",
      message: "could not start agy",
      retryable: false,
    });
    const proc = fakeProcess({ pid: -1, exited: Promise.reject(launch) });
    await expect(explainStartupFailure(transport, { proc, authLinkSeen: false })).resolves.toBe(
      launch,
    );
  });

  it("calls a printed sign-in link an auth failure", async () => {
    const proc = fakeProcess({});
    const failure = await explainStartupFailure(transport, { proc, authLinkSeen: true });
    expect(failure).toBeInstanceOf(ProviderError);
    expect((failure as ProviderError).failure.class).toBe("auth");
  });

  it("adds the redacted stderr tail to a transport failure", async () => {
    const proc = fakeProcess({ tail: "panic: boom api_key=sk-abcdef0123456789abcdef\n" });
    const failure = (await explainStartupFailure(transport, {
      proc,
      authLinkSeen: false,
    })) as ProviderError;
    expect(failure.failure.message).toContain("panic: boom");
    expect(failure.failure.message).not.toContain("sk-abcdef");
  });

  it("passes any other error through", async () => {
    const proc = fakeProcess({});
    const other = new Error("odd");
    await expect(explainStartupFailure(other, { proc, authLinkSeen: false })).resolves.toBe(other);
  });
});
