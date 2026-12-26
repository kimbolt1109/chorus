import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type TranscriptProvider = "claude" | "codex" | "acp";

export interface TranscriptStart {
  type: "transcript_start";
  provider: TranscriptProvider;
  cliVersion: string;
  scenario: string;
  metadata: Record<string, unknown>;
}

/** The next line the adapter writes to stdin must match `frame` (see matchFrame placeholders). */
export interface ExpectOutbound {
  type: "expect_outbound";
  label?: string;
  frame: unknown;
}

/** One line written to the adapter's stdout. */
export interface EmitInbound {
  type: "emit_inbound";
  label?: string;
  frame: unknown;
}

export interface EmitStderr {
  type: "emit_stderr";
  text: string;
}

export interface RuntimeExit {
  type: "runtime_exit";
  code: number;
}

export type TranscriptRecord =
  TranscriptStart | ExpectOutbound | EmitInbound | EmitStderr | RuntimeExit;

const PROVIDERS: readonly string[] = ["claude", "codex", "acp"];
const FAKE_CLI_PATH = fileURLToPath(new URL("./fakeCli.mjs", import.meta.url));

export function loadTranscript(path: string): TranscriptRecord[] {
  const records: TranscriptRecord[] = [];
  const lines = readFileSync(path, "utf8").split(/\r?\n/);
  lines.forEach((text, index) => {
    if (text.trim() === "") return;
    const number = index + 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`${path}:${number} is not valid JSON`);
    }
    try {
      records.push(parseRecord(parsed, records.length === 0));
    } catch (error) {
      throw new Error(`${path}:${number} ${error instanceof Error ? error.message : error}`, {
        cause: error,
      });
    }
  });
  if (records.length === 0) throw new Error(`${path} contains no records`);
  return records;
}

export function writeTranscript(path: string, records: TranscriptRecord[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, records.map((record) => `${JSON.stringify(record)}\n`).join(""), "utf8");
}

/** A frame of a transcript with `<cwd>` replaced by the folder the session runs in. */
export function withCwd(line: string, cwd: string): string {
  return line.replaceAll("<cwd>", () => JSON.stringify(cwd).slice(1, -1));
}

/** The command that runs the fake CLI against a transcript, ready for spawnCli. */
export function fakeCliCommand(transcriptPath: string): { command: string; args: string[] } {
  return { command: process.execPath, args: [FAKE_CLI_PATH, resolve(transcriptPath)] };
}

function parseRecord(value: unknown, isFirst: boolean): TranscriptRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("record is not an object");
  }
  const record = value as Record<string, unknown>;
  if (isFirst !== (record.type === "transcript_start")) {
    throw new Error("transcript_start must be the first record and appear only once");
  }
  switch (record.type) {
    case "transcript_start":
      return parseStart(record);
    case "expect_outbound":
    case "emit_inbound":
      return parseFrameRecord(record, record.type);
    case "emit_stderr":
      if (typeof record.text !== "string") throw new Error("emit_stderr needs a text string");
      return { type: "emit_stderr", text: record.text };
    case "runtime_exit":
      if (typeof record.code !== "number" || !Number.isInteger(record.code)) {
        throw new Error("runtime_exit needs an integer code");
      }
      return { type: "runtime_exit", code: record.code };
    default:
      throw new Error(`unknown record type ${JSON.stringify(record.type)}`);
  }
}

function parseStart(record: Record<string, unknown>): TranscriptStart {
  const { provider, cliVersion, scenario, metadata } = record;
  if (typeof provider !== "string" || !PROVIDERS.includes(provider)) {
    throw new Error("transcript_start needs provider claude, codex or acp");
  }
  if (typeof cliVersion !== "string" || typeof scenario !== "string") {
    throw new Error("transcript_start needs string cliVersion and scenario");
  }
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) {
    throw new Error("transcript_start needs a metadata object");
  }
  return {
    type: "transcript_start",
    provider: provider as TranscriptProvider,
    cliVersion,
    scenario,
    metadata: metadata as Record<string, unknown>,
  };
}

function parseFrameRecord(
  record: Record<string, unknown>,
  type: "expect_outbound" | "emit_inbound",
): ExpectOutbound | EmitInbound {
  if (!Object.hasOwn(record, "frame")) throw new Error(`${type} needs a frame`);
  if (record.label !== undefined && typeof record.label !== "string") {
    throw new Error(`${type} label must be a string`);
  }
  const parsed = { type, frame: record.frame };
  return record.label === undefined ? parsed : { ...parsed, label: record.label };
}
