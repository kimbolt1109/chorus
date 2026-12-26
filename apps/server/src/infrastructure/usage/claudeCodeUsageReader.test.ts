import { appendFile, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ClaudeCodeUsageReader } from "./claudeCodeUsageReader.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "chorus-claude-usage-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface RowOptions {
  id?: string;
  requestId?: string | null;
  model?: string;
  sessionId?: string;
  output?: number;
  usage?: Record<string, unknown>;
}

function assistantRow(options: RowOptions = {}): string {
  const requestId = options.requestId === undefined ? "req-1" : options.requestId;
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-01T10:00:00.000Z",
    sessionId: options.sessionId ?? "sess-1",
    cwd: "C:\\work\\demo",
    ...(requestId === null ? {} : { requestId }),
    message: {
      id: options.id ?? "msg-1",
      model: options.model ?? "claude-opus-5-5",
      usage: options.usage ?? {
        input_tokens: 10,
        output_tokens: options.output ?? 20,
        cache_read_input_tokens: 300,
        cache_creation_input_tokens: 40,
      },
    },
  });
}

async function writeTranscript(relative: string, lines: string[]): Promise<string> {
  const path = join(dir, "projects", ...relative.split("/"));
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, lines.map((line) => `${line}\n`).join(""));
  return path;
}

const reader = () => new ClaudeCodeUsageReader({ configDir: dir });

describe("ClaudeCodeUsageReader", () => {
  it("reports its source", () => {
    expect(reader().source).toBe("claude_code");
  });

  it("lists every .jsonl file under projects at any depth", async () => {
    const one = await writeTranscript("a/s1.jsonl", [assistantRow()]);
    const two = await writeTranscript("a/s1/subagents/x.jsonl", [assistantRow()]);
    await writeTranscript("b/notes.txt", ["not a transcript"]);

    expect(await reader().listFiles()).toEqual([one, two].sort());
  });

  it("lists nothing when the projects folder is missing", async () => {
    expect(await reader().listFiles()).toEqual([]);
  });

  it("maps an assistant usage row to an ExternalUsageRow", async () => {
    const path = await writeTranscript("a/s1.jsonl", [assistantRow()]);

    const result = await reader().readFile(path, null);

    expect(result.rows).toEqual([
      {
        source: "claude_code",
        sessionId: "sess-1",
        messageKey: "msg-1:req-1",
        at: "2026-12-01T10:00:00.000Z",
        model: "claude-opus-5-5",
        projectPath: "C:\\work\\demo",
        inputTokens: 10,
        outputTokens: 20,
        cacheReadTokens: 300,
        cacheWriteTokens: 40,
        reasoningTokens: 0,
        reportedCostUsd: null,
        startedByChorus: false,
      },
    ]);
    expect(result.skippedLines).toBe(0);
  });

  it("keeps the last row when one message is written twice in a file", async () => {
    const path = await writeTranscript("a/s1.jsonl", [
      assistantRow({ output: 5 }),
      assistantRow({ output: 20 }),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.outputTokens).toBe(20);
  });

  it("gives a forked session's repeated message the same key in both files", async () => {
    const first = await writeTranscript("a/s1.jsonl", [assistantRow()]);
    const second = await writeTranscript("a/s2.jsonl", [assistantRow()]);

    const [one, two] = await Promise.all([
      reader().readFile(first, null),
      reader().readFile(second, null),
    ]);

    expect(one.rows[0]?.messageKey).toBe("msg-1:req-1");
    expect(two.rows[0]?.messageKey).toBe("msg-1:req-1");
  });

  it("ignores rows that are not assistant usage rows", async () => {
    const path = await writeTranscript("a/s1.jsonl", [
      JSON.stringify({ type: "user", message: { role: "user", content: "mentions usage" } }),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-01T10:00:00.000Z",
        sessionId: "sess-1",
        message: { id: "msg-2", model: "claude-opus-5-5", content: [] },
      }),
      assistantRow({ id: "msg-3", model: "<synthetic>" }),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows).toEqual([]);
    expect(result.skippedLines).toBe(0);
  });

  it("uses an empty request part when requestId is missing", async () => {
    const path = await writeTranscript("a/s1.jsonl", [assistantRow({ requestId: null })]);

    const result = await reader().readFile(path, null);

    expect(result.rows[0]?.messageKey).toBe("msg-1:");
  });

  it("counts a broken line that mentions usage as skipped and reads on", async () => {
    const path = await writeTranscript("a/s1.jsonl", [
      '{"type":"assistant","message":{"usage":',
      assistantRow(),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows).toHaveLength(1);
    expect(result.skippedLines).toBe(1);
  });

  it("reads only what was appended on the next pass", async () => {
    const path = await writeTranscript("a/s1.jsonl", [assistantRow()]);
    const first = await reader().readFile(path, null);
    expect(first.rows).toHaveLength(1);

    await appendFile(path, `${assistantRow({ id: "msg-2", requestId: "req-2" })}\n`);
    const second = await reader().readFile(path, first.cursor);

    expect(second.rows.map((row) => row.messageKey)).toEqual(["msg-2:req-2"]);
    expect(second.cursor.offset).toBe((await stat(path)).size);
    expect(second.cursor.carry).toBe(first.cursor.carry);
  });

  it("treats missing token fields as zero", async () => {
    const path = await writeTranscript("a/s1.jsonl", [
      assistantRow({ usage: { output_tokens: 7 } }),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows[0]).toMatchObject({
      inputTokens: 0,
      outputTokens: 7,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
  });

  it("leaves a half-written last line for the next pass", async () => {
    const path = await writeTranscript("a/s1.jsonl", [assistantRow()]);
    const half = assistantRow({ id: "msg-2", requestId: "req-2" });
    await appendFile(path, half.slice(0, 40));

    const first = await reader().readFile(path, null);
    expect(first.rows).toHaveLength(1);
    expect(first.skippedLines).toBe(0);

    await appendFile(path, `${half.slice(40)}\n`);
    const second = await reader().readFile(path, first.cursor);

    expect(second.rows.map((row) => row.messageKey)).toEqual(["msg-2:req-2"]);
    expect(second.skippedLines).toBe(0);
  });

  it("reads a replaced shorter file again from the start", async () => {
    const path = await writeTranscript("a/s1.jsonl", [
      assistantRow({ id: "msg-1" }),
      assistantRow({ id: "msg-2", requestId: "req-2" }),
    ]);
    const first = await reader().readFile(path, null);
    expect(first.rows).toHaveLength(2);

    await writeFile(path, `${assistantRow({ id: "msg-9", requestId: "req-9" })}\n`);
    const second = await reader().readFile(path, first.cursor);

    expect(second.rows.map((row) => row.messageKey)).toEqual(["msg-9:req-9"]);
  });

  it("counts an assistant usage row it cannot read as skipped", async () => {
    const path = await writeTranscript("a/s1.jsonl", [
      JSON.stringify({
        type: "assistant",
        timestamp: "not a date",
        sessionId: "sess-1",
        message: { id: "msg-1", model: "claude-opus-5-5", usage: { output_tokens: 1 } },
      }),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-01T10:00:00.000Z",
        sessionId: "sess-1",
        message: { model: "claude-opus-5-5", usage: { output_tokens: 1 } },
      }),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows).toEqual([]);
    expect(result.skippedLines).toBe(2);
  });

  it("names the model unknown and leaves the folder empty when the row has neither", async () => {
    const path = await writeTranscript("a/s1.jsonl", [
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-01T10:00:00.000Z",
        sessionId: "sess-1",
        message: { id: "msg-1", usage: { output_tokens: 3 } },
      }),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows[0]).toMatchObject({
      model: "unknown",
      projectPath: null,
      messageKey: "msg-1:",
    });
  });

  it("keeps how much of a cache write was for one hour", async () => {
    // The usage object as Claude Code 2.1.358 wrote it into a transcript.
    const usage = {
      input_tokens: 10,
      cache_creation_input_tokens: 1000,
      cache_read_input_tokens: 5,
      output_tokens: 5,
      service_tier: "standard",
      cache_creation: { ephemeral_1h_input_tokens: 700, ephemeral_5m_input_tokens: 300 },
      speed: "standard",
    };
    const path = await writeTranscript("a/s1.jsonl", [assistantRow({ usage })]);

    const [row] = (await reader().readFile(path, null)).rows;

    expect(row).toMatchObject({ cacheWriteTokens: 1000, cacheWrite1hTokens: 700 });
  });

  it("reads a file again once when an earlier version read it without the one-hour part", async () => {
    const path = await writeTranscript("a/s1.jsonl", [assistantRow()]);
    const { cursor } = await reader().readFile(path, null);

    const again = await reader().readFile(path, { ...cursor, carry: null });
    const after = await reader().readFile(path, again.cursor);

    expect(again.rows).toHaveLength(1);
    expect(after.rows).toEqual([]);
  });
});
