import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  fakeCliCommand,
  loadTranscript,
  writeTranscript,
  type TranscriptRecord,
} from "./transcript.js";

let dir: string;

const RECORDS: TranscriptRecord[] = [
  {
    type: "transcript_start",
    provider: "codex",
    cliVersion: "0.173.0",
    scenario: "basic-turn",
    metadata: { recordedAt: "2026-12-06" },
  },
  { type: "expect_outbound", label: "initialize", frame: { id: 1, method: "initialize" } },
  { type: "emit_inbound", frame: { id: 1, result: { ok: true } } },
  { type: "emit_stderr", text: "warning\n" },
  { type: "runtime_exit", code: 3 },
];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "chorus-transcript-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeRaw(lines: string[]): string {
  const path = join(dir, "raw.ndjson");
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

const START = JSON.stringify(RECORDS[0]);

describe("writeTranscript and loadTranscript", () => {
  it("round-trips every record type", () => {
    const path = join(dir, "nested", "scenario.ndjson");
    writeTranscript(path, RECORDS);
    expect(loadTranscript(path)).toEqual(RECORDS);
  });

  it("writes one JSON record per line", () => {
    const path = join(dir, "scenario.ndjson");
    writeTranscript(path, RECORDS);
    const lines = readFileSync(path, "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(RECORDS.length);
    expect(JSON.parse(lines[1] ?? "")).toEqual(RECORDS[1]);
  });

  it("skips blank lines when loading", () => {
    const path = writeRaw([START, "", JSON.stringify(RECORDS[4])]);
    expect(loadTranscript(path)).toEqual([RECORDS[0], RECORDS[4]]);
  });

  it("rejects a line that is not JSON and names its line number", () => {
    const path = writeRaw([START, "{oops"]);
    expect(() => loadTranscript(path)).toThrow(/:2 is not valid JSON/);
  });

  it("rejects a transcript that does not start with transcript_start", () => {
    const path = writeRaw([JSON.stringify(RECORDS[4])]);
    expect(() => loadTranscript(path)).toThrow(/transcript_start must be the first record/);
  });

  it("rejects a second transcript_start", () => {
    const path = writeRaw([START, START]);
    expect(() => loadTranscript(path)).toThrow(/:2 .*appear only once/);
  });

  it("rejects an unknown record type", () => {
    const path = writeRaw([START, JSON.stringify({ type: "sleep" })]);
    expect(() => loadTranscript(path)).toThrow(/unknown record type "sleep"/);
  });

  it("rejects an unknown provider", () => {
    const start = { ...RECORDS[0], provider: "gemini" };
    expect(() => loadTranscript(writeRaw([JSON.stringify(start)]))).toThrow(/provider/);
  });

  it("rejects a frame record without a frame", () => {
    const path = writeRaw([START, JSON.stringify({ type: "emit_inbound" })]);
    expect(() => loadTranscript(path)).toThrow(/emit_inbound needs a frame/);
  });

  it("rejects a runtime_exit without an integer code", () => {
    const path = writeRaw([START, JSON.stringify({ type: "runtime_exit", code: "1" })]);
    expect(() => loadTranscript(path)).toThrow(/integer code/);
  });

  it("rejects an empty transcript", () => {
    const path = writeRaw([]);
    expect(() => loadTranscript(path)).toThrow(/contains no records/);
  });
});

describe("fakeCliCommand", () => {
  it("runs the fake CLI script with the current Node binary and the transcript", () => {
    const command = fakeCliCommand(join(dir, "scenario.ndjson"));
    expect(command.command).toBe(process.execPath);
    const [script, transcript] = command.args;
    expect(script).toMatch(/fakeCli\.mjs$/);
    expect(existsSync(script ?? "")).toBe(true);
    expect(transcript).toBe(join(dir, "scenario.ndjson"));
  });

  it("resolves a relative transcript path to an absolute one", () => {
    const [, transcript] = fakeCliCommand(join("some", "scenario.ndjson")).args;
    expect(isAbsolute(transcript ?? "")).toBe(true);
    expect(relative(process.cwd(), transcript ?? "")).toBe(join("some", "scenario.ndjson"));
  });
});
