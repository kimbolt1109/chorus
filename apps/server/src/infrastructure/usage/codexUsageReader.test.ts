import { appendFile, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CodexUsageReader } from "./codexUsageReader.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "chorus-codex-usage-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface Totals {
  input: number;
  cached: number;
  output: number;
  reasoning: number;
  cacheWrite?: number;
}

const sessionMeta = (originator = "codex-tui", id = "cx-1") =>
  JSON.stringify({
    timestamp: "2026-12-01T09:00:00.000Z",
    type: "session_meta",
    payload: { id, cwd: "C:\\work\\demo", originator },
  });

const turnContext = (model = "gpt-6.2-sol") =>
  JSON.stringify({
    timestamp: "2026-12-01T09:00:01.000Z",
    type: "turn_context",
    payload: { model },
  });

const tokenCount = (totals: Totals, timestamp = "2026-12-01T09:00:05.000Z") =>
  JSON.stringify({
    timestamp,
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: {
          input_tokens: totals.input,
          cached_input_tokens: totals.cached,
          output_tokens: totals.output,
          reasoning_output_tokens: totals.reasoning,
          ...(totals.cacheWrite === undefined
            ? {}
            : { cache_write_input_tokens: totals.cacheWrite }),
          total_tokens: totals.input + totals.output,
        },
      },
    },
  });

const FIRST: Totals = { input: 1000, cached: 600, output: 50, reasoning: 20 };
const SECOND: Totals = { input: 1500, cached: 900, output: 80, reasoning: 30 };

async function writeRollout(relative: string, lines: string[]): Promise<string> {
  const path = join(dir, ...relative.split("/"));
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, lines.map((line) => `${line}\n`).join(""));
  return path;
}

const reader = () => new CodexUsageReader({ codexHome: dir });

describe("CodexUsageReader", () => {
  it("reports its source", () => {
    expect(reader().source).toBe("codex");
  });

  it("lists rollout files under sessions and archived_sessions", async () => {
    const one = await writeRollout("sessions/2026/12/01/rollout-a.jsonl", [sessionMeta()]);
    const two = await writeRollout("archived_sessions/rollout-b.jsonl", [sessionMeta()]);
    await writeRollout("sessions/x/other.jsonl", [sessionMeta()]);
    await writeRollout("sessions/x/rollout-notes.txt", ["x"]);

    expect(await reader().listFiles()).toEqual([one, two].sort());
  });

  it("lists nothing when neither folder exists", async () => {
    expect(await reader().listFiles()).toEqual([]);
  });

  it("turns the first running total into one row", async () => {
    const lines = [sessionMeta(), turnContext(), tokenCount(FIRST)];
    const path = await writeRollout("sessions/rollout-a.jsonl", lines);

    const result = await reader().readFile(path, null);

    expect(result.rows).toEqual([
      {
        source: "codex",
        sessionId: "cx-1",
        messageKey: `cx-1:${Buffer.byteLength(`${lines[0]}\n${lines[1]}\n`)}`,
        at: "2026-12-01T09:00:05.000Z",
        model: "gpt-6.2-sol",
        projectPath: "C:\\work\\demo",
        inputTokens: 400,
        outputTokens: 50,
        cacheReadTokens: 600,
        cacheWriteTokens: 0,
        reasoningTokens: 20,
        reportedCostUsd: null,
        startedByChorus: false,
      },
    ]);
    expect(result.skippedLines).toBe(0);
  });

  it("turns a later total into the growth since the previous one", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta(),
      turnContext(),
      tokenCount(FIRST),
      tokenCount(SECOND, "2026-12-01T09:01:00.000Z"),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows).toHaveLength(2);
    expect(result.rows[1]).toMatchObject({
      at: "2026-12-01T09:01:00.000Z",
      inputTokens: 200,
      cacheReadTokens: 300,
      outputTokens: 30,
      reasoningTokens: 10,
    });
    expect(result.rows[1]?.messageKey).not.toBe(result.rows[0]?.messageKey);
  });

  it("adds nothing for a repeated total", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta(),
      turnContext(),
      tokenCount(FIRST),
      tokenCount(FIRST, "2026-12-01T09:00:06.000Z"),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows).toHaveLength(1);
  });

  it("starts a new count when a total goes down, without negative numbers", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta(),
      turnContext(),
      tokenCount(FIRST),
      tokenCount({ input: 100, cached: 0, output: 10, reasoning: 0 }, "2026-12-01T09:02:00.000Z"),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows).toHaveLength(2);
    expect(result.rows[1]).toMatchObject({
      inputTokens: 100,
      cacheReadTokens: 0,
      outputTokens: 10,
      reasoningTokens: 0,
    });
    for (const row of result.rows) {
      for (const value of [
        row.inputTokens,
        row.outputTokens,
        row.cacheReadTokens,
        row.cacheWriteTokens,
        row.reasoningTokens,
      ]) {
        expect(value).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("never lets cached growth push input below zero", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta(),
      turnContext(),
      tokenCount({ input: 100, cached: 0, output: 10, reasoning: 0 }),
      tokenCount({ input: 110, cached: 40, output: 10, reasoning: 0 }, "2026-12-01T09:01:00.000Z"),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows[1]).toMatchObject({ inputTokens: 0, cacheReadTokens: 40, outputTokens: 0 });
  });

  it("counts cache_write_input_tokens as cache write", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta(),
      turnContext(),
      tokenCount({ ...FIRST, cacheWrite: 70 }),
      tokenCount({ ...SECOND, cacheWrite: 100 }, "2026-12-01T09:01:00.000Z"),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows.map((row) => row.cacheWriteTokens)).toEqual([70, 30]);
  });

  it("skips a token_count whose info is null", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta(),
      turnContext(),
      JSON.stringify({
        timestamp: "2026-12-01T09:00:02.000Z",
        type: "event_msg",
        payload: { type: "token_count", info: null },
      }),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows).toEqual([]);
    expect(result.skippedLines).toBe(0);
  });

  it("marks sessions that Chorus started", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta("chorus"),
      turnContext(),
      tokenCount(FIRST),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows[0]?.startedByChorus).toBe(true);
  });

  it("uses the model in force when the tokens were counted", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta(),
      turnContext("model-a"),
      tokenCount(FIRST),
      turnContext("model-b"),
      tokenCount(SECOND, "2026-12-01T09:01:00.000Z"),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows.map((row) => row.model)).toEqual(["model-a", "model-b"]);
  });

  it("carries totals, model and session across passes", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta("chorus"),
      turnContext(),
      tokenCount(FIRST),
    ]);
    const first = await reader().readFile(path, null);
    expect(first.rows).toHaveLength(1);

    await appendFile(path, `${tokenCount(SECOND, "2026-12-01T09:01:00.000Z")}\n`);
    const second = await reader().readFile(path, first.cursor);

    expect(second.rows).toHaveLength(1);
    expect(second.rows[0]).toMatchObject({
      sessionId: "cx-1",
      model: "gpt-6.2-sol",
      projectPath: "C:\\work\\demo",
      startedByChorus: true,
      inputTokens: 200,
      cacheReadTokens: 300,
      outputTokens: 30,
      reasoningTokens: 10,
    });
    expect(second.cursor.offset).toBe((await stat(path)).size);
    expect(second.cursor.carry).not.toBeNull();
  });

  it("names the model unknown when no turn_context came first", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [sessionMeta(), tokenCount(FIRST)]);

    const result = await reader().readFile(path, null);

    expect(result.rows[0]?.model).toBe("unknown");
  });

  it("leaves a half-written token_count for the next pass", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta(),
      turnContext(),
      tokenCount(FIRST),
    ]);
    const half = tokenCount(SECOND, "2026-12-01T09:01:00.000Z");
    await appendFile(path, half.slice(0, 60));

    const first = await reader().readFile(path, null);
    expect(first.rows).toHaveLength(1);
    expect(first.skippedLines).toBe(0);

    await appendFile(path, `${half.slice(60)}\n`);
    const second = await reader().readFile(path, first.cursor);

    expect(second.rows).toHaveLength(1);
    expect(second.rows[0]?.inputTokens).toBe(200);
    expect(second.skippedLines).toBe(0);
  });

  it("gives the same row the same key when the file is read twice from the start", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta(),
      turnContext(),
      tokenCount(FIRST),
    ]);

    const one = await reader().readFile(path, null);
    const two = await reader().readFile(path, null);

    expect(two.rows).toEqual(one.rows);
  });

  it("starts the count over when the file was replaced by a shorter one", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta(),
      turnContext(),
      tokenCount(FIRST),
      tokenCount(SECOND, "2026-12-01T09:01:00.000Z"),
    ]);
    const first = await reader().readFile(path, null);

    await writeFile(
      path,
      [sessionMeta(), tokenCount({ input: 50, cached: 10, output: 5, reasoning: 0 })]
        .map((line) => `${line}\n`)
        .join(""),
    );
    const second = await reader().readFile(path, first.cursor);

    expect(second.rows).toHaveLength(1);
    expect(second.rows[0]).toMatchObject({
      model: "unknown",
      inputTokens: 40,
      cacheReadTokens: 10,
    });
  });

  it("reads the file from the start when the carried state is unreadable", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta(),
      turnContext(),
      tokenCount(FIRST),
    ]);
    const first = await reader().readFile(path, null);

    const second = await reader().readFile(path, { ...first.cursor, carry: "not json" });

    expect(second.rows).toEqual(first.rows);
  });

  it("counts a broken line that looks like a usage row as skipped and reads on", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta(),
      turnContext(),
      '{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":',
      tokenCount(FIRST),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows).toHaveLength(1);
    expect(result.skippedLines).toBe(1);
  });

  it("counts a token_count without a readable total as skipped", async () => {
    const path = await writeRollout("sessions/rollout-a.jsonl", [
      sessionMeta(),
      turnContext(),
      JSON.stringify({
        timestamp: "2026-12-01T09:00:02.000Z",
        type: "event_msg",
        payload: { type: "token_count", info: { last_token_usage: { input_tokens: 5 } } },
      }),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows).toEqual([]);
    expect(result.skippedLines).toBe(1);
  });

  it("falls back to the file name for the session id when there is no session_meta", async () => {
    const path = await writeRollout("sessions/rollout-2026-12-01T09-00-00-abc.jsonl", [
      turnContext(),
      tokenCount(FIRST),
    ]);

    const result = await reader().readFile(path, null);

    expect(result.rows[0]?.sessionId).toBe("rollout-2026-12-01T09-00-00-abc");
    expect(result.rows[0]?.projectPath).toBeNull();
  });
});
