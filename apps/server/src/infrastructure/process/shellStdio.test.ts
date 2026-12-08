import { PassThrough } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import {
  attachShellStdio,
  formatShellOutbound,
  parseShellInbound,
} from "@/infrastructure/process/shellStdio.js";

function attach(): {
  input: PassThrough;
  output: PassThrough;
  onShutdown: ReturnType<typeof vi.fn<(reason: "requested" | "closed") => void>>;
  onWindowFocus: ReturnType<typeof vi.fn<(focused: boolean) => void>>;
  shell: ReturnType<typeof attachShellStdio>;
} {
  const input = new PassThrough();
  const output = new PassThrough();
  const onShutdown = vi.fn<(reason: "requested" | "closed") => void>();
  const onWindowFocus = vi.fn<(focused: boolean) => void>();
  const shell = attachShellStdio({ input, output, onShutdown, onWindowFocus });
  return { input, output, onShutdown, onWindowFocus, shell };
}

describe("parseShellInbound", () => {
  it("parses a shutdown request", () => {
    expect(parseShellInbound('{"type":"chorus.shutdown"}')).toEqual({ type: "chorus.shutdown" });
  });

  it("parses a window focus change", () => {
    expect(parseShellInbound('{"type":"chorus.window","focused":true}')).toEqual({
      type: "chorus.window",
      focused: true,
    });
  });

  it.each([
    "",
    "not json",
    "{}",
    '{"type":"other"}',
    '{"type":"chorus.window"}',
    '{"type":"chorus.window","focused":"yes"}',
    "[1]",
    "null",
  ])("returns null for %j", (line) => {
    expect(parseShellInbound(line)).toBeNull();
  });
});

describe("formatShellOutbound", () => {
  it("formats a message as one line of JSON", () => {
    expect(formatShellOutbound({ type: "chorus.ready", port: 4321 })).toBe(
      '{"type":"chorus.ready","port":4321}\n',
    );
  });

  it("keeps a notification with line breaks in its text on one line", () => {
    const line = formatShellOutbound({
      type: "chorus.notify",
      id: "n1",
      title: "Needs you",
      body: "first\nsecond",
      route: "/threads/t1",
    });

    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    expect(JSON.parse(line)).toMatchObject({ body: "first\nsecond" });
  });
});

describe("attachShellStdio", () => {
  it("calls onShutdown('requested') for a shutdown line", () => {
    const { input, onShutdown } = attach();

    input.write('{"type":"chorus.shutdown"}\n');

    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect(onShutdown).toHaveBeenCalledWith("requested");
  });

  it("calls onShutdown('closed') once when the input ends", async () => {
    const { input, onShutdown } = attach();

    input.end();
    await nextTurn();

    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect(onShutdown).toHaveBeenCalledWith("closed");
  });

  it("does not call onShutdown twice when a shutdown line is followed by the end of input", async () => {
    const { input, onShutdown } = attach();

    input.write('{"type":"chorus.shutdown"}\n');
    input.end();
    await nextTurn();

    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect(onShutdown).toHaveBeenCalledWith("requested");
  });

  it("treats a failing input as the shell having gone away", async () => {
    const { input, onShutdown } = attach();

    input.destroy(new Error("read ECONNRESET"));
    await nextTurn();

    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect(onShutdown).toHaveBeenCalledWith("closed");
  });

  it("treats a failing output as the shell having gone away", async () => {
    const { output, onShutdown } = attach();

    output.destroy(new Error("write EPIPE"));
    await nextTurn();

    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect(onShutdown).toHaveBeenCalledWith("closed");
  });

  it("calls onWindowFocus with the given value", () => {
    const { input, onWindowFocus } = attach();

    input.write('{"type":"chorus.window","focused":true}\n');
    input.write('{"type":"chorus.window","focused":false}\n');

    expect(onWindowFocus.mock.calls).toEqual([[true], [false]]);
  });

  it("handles two messages arriving in one chunk and one message split over two chunks", () => {
    const { input, onShutdown, onWindowFocus } = attach();

    input.write(
      '{"type":"chorus.window","focused":true}\n{"type":"chorus.window","focused":false}\n',
    );
    expect(onWindowFocus.mock.calls).toEqual([[true], [false]]);

    input.write('{"type":"chorus.sh');
    expect(onShutdown).not.toHaveBeenCalled();
    input.write('utdown"}\n');
    expect(onShutdown).toHaveBeenCalledWith("requested");
  });

  it("removes a carriage return before the line break", () => {
    const { input, onShutdown } = attach();

    input.write('{"type":"chorus.shutdown"}\r\n');

    expect(onShutdown).toHaveBeenCalledWith("requested");
  });

  it("reads a multi-byte character split across two chunks", () => {
    const { input, onWindowFocus } = attach();
    const bytes = Buffer.from('{"type":"chorus.window","focused":true,"note":"é"}\n', "utf8");
    const split = bytes.indexOf(0xc3) + 1;

    input.write(bytes.subarray(0, split));
    input.write(bytes.subarray(split));

    expect(onWindowFocus).toHaveBeenCalledWith(true);
  });

  it("acts on a final line that has no line break when the input ends", async () => {
    const { input, onShutdown } = attach();

    input.write('{"type":"chorus.shutdown"}');
    input.end();
    await nextTurn();

    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect(onShutdown).toHaveBeenCalledWith("requested");
  });

  it("ignores a malformed line and keeps reading", () => {
    const { input, onShutdown, onWindowFocus } = attach();

    input.write('not json\n{"type":"unknown"}\n{"type":"chorus.window","focused":true}\n');

    expect(onShutdown).not.toHaveBeenCalled();
    expect(onWindowFocus).toHaveBeenCalledWith(true);
  });

  it("writes each outbound message with a single write call", () => {
    const { output, shell } = attach();
    const write = vi.spyOn(output, "write");

    shell.send({ type: "chorus.ready", port: 4321 });
    shell.send({ type: "chorus.busy", working: 2 });

    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[0]?.[0]).toBe('{"type":"chorus.ready","port":4321}\n');
    expect(write.mock.calls[1]?.[0]).toBe('{"type":"chorus.busy","working":2}\n');
  });

  it("stops calling back after close()", async () => {
    const { input, onShutdown, onWindowFocus, shell } = attach();

    shell.close();
    input.write('{"type":"chorus.window","focused":true}\n');
    input.write('{"type":"chorus.shutdown"}\n');
    input.end();
    await nextTurn();

    expect(onWindowFocus).not.toHaveBeenCalled();
    expect(onShutdown).not.toHaveBeenCalled();
  });

  it("does not end the streams on close()", () => {
    const { input, output, shell } = attach();

    shell.close();

    expect(input.readableEnded).toBe(false);
    expect(input.destroyed).toBe(false);
    expect(output.writableEnded).toBe(false);
    expect(output.destroyed).toBe(false);
  });
});
