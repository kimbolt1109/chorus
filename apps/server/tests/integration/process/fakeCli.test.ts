import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { killTree, spawnCli, type CliProcess } from "@/infrastructure/process/cliProcess.js";

import {
  fakeCliCommand,
  writeTranscript,
  type TranscriptRecord,
} from "@tests/support/transcript.js";

vi.setConfig({ testTimeout: 30_000 });

const START: TranscriptRecord = {
  type: "transcript_start",
  provider: "codex",
  cliVersion: "0.173.0",
  scenario: "fake-cli-test",
  metadata: {},
};

let dir: string;
const started: CliProcess[] = [];

function play(records: TranscriptRecord[]): CliProcess {
  const path = join(dir, `scenario-${started.length}.ndjson`);
  writeTranscript(path, [START, ...records]);
  const proc = spawnCli({ ...fakeCliCommand(path), cwd: dir, env: {} });
  started.push(proc);
  return proc;
}

async function collect(proc: CliProcess): Promise<string[]> {
  const lines: string[] = [];
  for await (const line of proc.lines) lines.push(line);
  return lines;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "chorus-fakecli-"));
});

afterEach(async () => {
  for (const proc of started.splice(0)) {
    if (proc.pid > 0) await killTree(proc.pid);
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("fakeCli playback", () => {
  it("emits inbound frames as one JSON line each, then exits 0 once stdin ends", async () => {
    const proc = play([
      { type: "emit_inbound", frame: { method: "ready", params: { n: 1 } } },
      { type: "emit_inbound", frame: { id: 2, result: "x" } },
    ]);
    proc.closeStdin();
    expect(await collect(proc)).toEqual([
      '{"method":"ready","params":{"n":1}}',
      '{"id":2,"result":"x"}',
    ]);
    expect(await proc.exited).toEqual({ code: 0, signal: null });
  });

  it("waits for stdin to end after the last record before exiting", async () => {
    const proc = play([{ type: "emit_inbound", frame: { done: true } }]);
    const outcome = await Promise.race([
      proc.exited.then(() => "exited"),
      new Promise<string>((resolve) => setTimeout(() => resolve("still running"), 400)),
    ]);
    expect(outcome).toBe("still running");
    proc.closeStdin();
    expect(await proc.exited).toEqual({ code: 0, signal: null });
  });

  it("continues past an expected frame the adapter wrote exactly", async () => {
    const proc = play([
      { type: "expect_outbound", frame: { id: 1, method: "initialize", params: { v: 1 } } },
      { type: "emit_inbound", frame: { id: 1, result: { ok: true } } },
    ]);
    proc.write('{"id":1,"method":"initialize","params":{"v":1}}');
    proc.closeStdin();
    const [reply] = await collect(proc);
    expect(JSON.parse(reply ?? "null")).toEqual({ id: 1, result: { ok: true } });
    expect(await proc.exited).toEqual({ code: 0, signal: null });
  });

  it("matches the frame through placeholders and an allowed extra key", async () => {
    const proc = play([
      {
        type: "expect_outbound",
        label: "start turn",
        frame: {
          id: "<number>",
          method: "turn/start",
          params: { threadId: "<uuid>", text: "<string>", options: "<any>", "<rest>": true },
        },
      },
      { type: "emit_inbound", frame: { ok: true } },
    ]);
    proc.write(
      JSON.stringify({
        id: 7,
        method: "turn/start",
        params: {
          threadId: "3f2b8c1e-9d4a-4b6f-8e21-0a7c5d9e1f34",
          text: "hello",
          options: { anything: [1] },
          extra: "tolerated",
        },
      }),
    );
    proc.closeStdin();
    expect(await collect(proc)).toEqual(['{"ok":true}']);
    expect(await proc.exited).toEqual({ code: 0, signal: null });
  });

  it("exits 97 and explains the first difference when a frame does not match", async () => {
    const proc = play([
      { type: "emit_inbound", frame: { hello: 1 } },
      {
        type: "expect_outbound",
        label: "initialize request",
        frame: { id: 1, method: "initialize" },
      },
      { type: "emit_inbound", frame: { never: "sent" } },
    ]);
    proc.write('{"id":1,"method":"wrong"}');
    expect(await collect(proc)).toEqual(['{"hello":1}']);
    expect(await proc.exited).toEqual({ code: 97, signal: null });
    expect(proc.stderrTail()).toBe(
      'TRANSCRIPT MISMATCH at record 3 (initialize request): $.method: expected "initialize", got "wrong"\n',
    );
  });

  it("falls back to the record type in the mismatch message when there is no label", async () => {
    const proc = play([{ type: "expect_outbound", frame: { a: 1 } }]);
    proc.write('{"a":1,"b":2}');
    expect(await proc.exited).toEqual({ code: 97, signal: null });
    expect(proc.stderrTail()).toBe(
      'TRANSCRIPT MISMATCH at record 2 (expect_outbound): $: unexpected key "b"\n',
    );
  });

  it("exits 97 when the adapter writes something that is not JSON", async () => {
    const proc = play([{ type: "expect_outbound", frame: { a: 1 } }]);
    proc.write("not json at all");
    expect(await proc.exited).toEqual({ code: 97, signal: null });
    expect(proc.stderrTail()).toContain(
      "TRANSCRIPT MISMATCH at record 2 (expect_outbound): the line written to stdin is not JSON: not json at all",
    );
  });

  it("exits 97 when stdin ends before an expected frame arrives", async () => {
    const proc = play([{ type: "expect_outbound", label: "first", frame: { a: 1 } }]);
    proc.closeStdin();
    expect(await proc.exited).toEqual({ code: 97, signal: null });
    expect(proc.stderrTail()).toBe(
      "TRANSCRIPT MISMATCH at record 2 (first): stdin ended before the expected frame arrived\n",
    );
  });

  it("writes emit_stderr text to stderr exactly as given", async () => {
    const proc = play([
      { type: "emit_stderr", text: "booting\n" },
      { type: "emit_stderr", text: "no newline" },
    ]);
    proc.closeStdin();
    expect(await proc.exited).toEqual({ code: 0, signal: null });
    expect(proc.stderrTail()).toBe("booting\nno newline");
  });

  it("exits with the code of runtime_exit without waiting for stdin", async () => {
    const proc = play([
      { type: "emit_inbound", frame: { before: "exit" } },
      { type: "runtime_exit", code: 42 },
      { type: "emit_inbound", frame: { after: "exit" } },
    ]);
    expect(await collect(proc)).toEqual(['{"before":"exit"}']);
    expect(await proc.exited).toEqual({ code: 42, signal: null });
  });

  it("exits 2 with a message when the transcript is invalid", async () => {
    const path = join(dir, "broken.ndjson");
    writeFileSync(path, '{"type":"emit_inbound","frame":{}}\n');
    const proc = spawnCli({ ...fakeCliCommand(path), cwd: dir, env: {} });
    started.push(proc);
    expect(await proc.exited).toEqual({ code: 2, signal: null });
    expect(proc.stderrTail()).toBe(
      "TRANSCRIPT INVALID: record 1: the first record must be transcript_start\n",
    );
  });
});
