import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

const SCRIPT = fileURLToPath(
  new URL("../../../../../scripts/check-usage-totals.mjs", import.meta.url),
);
const SERVER_ENTRY = fileURLToPath(new URL("../../../dist/index.js", import.meta.url));
const KINDS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const;
const TIMEOUT_MS = 120_000;

interface Pair {
  tool: string;
  kind: string;
  recomputedLow: number;
  recomputedHigh: number;
  app: number;
  offBy: number;
  match: boolean;
}

interface Report {
  ok: boolean;
  homeChangedDuringCheck: boolean;
  pairs: Pair[];
  allTimePairs: Pair[];
  skipped: string[];
  notes: { codex: { sessionsWithCounterReset: number }; appWarnings: number };
  reported: unknown;
}

type Counts = readonly [input: number, output: number, cacheRead: number, cacheWrite: number];
type PairFigures = [tool: string, kind: string, low: number, high: number, app: number];

function claudeRow(
  id: string,
  usage: Record<string, number>,
  options: { sessionId?: string; model?: string } = {},
): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-01T10:00:00.000Z",
    sessionId: options.sessionId ?? "claude-session-1",
    cwd: "C:\\work\\demo",
    requestId: `req-${id}`,
    message: { id: `msg-${id}`, model: options.model ?? "demo-claude", usage },
  });
}

function codexMeta(sessionId: string): string {
  return JSON.stringify({
    timestamp: "2026-12-01T09:00:00.000Z",
    type: "session_meta",
    payload: { id: sessionId, cwd: "C:\\work\\demo", originator: "codex-tui" },
  });
}

const CODEX_MODEL = JSON.stringify({
  timestamp: "2026-12-01T09:00:01.000Z",
  type: "turn_context",
  payload: { model: "made-up-model-9" },
});

function codexTotals(
  input: number,
  cached: number,
  output: number,
  reasoning: number,
  cacheWrite?: number,
): string {
  return JSON.stringify({
    timestamp: "2026-12-01T09:00:05.000Z",
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: {
          input_tokens: input,
          cached_input_tokens: cached,
          output_tokens: output,
          reasoning_output_tokens: reasoning,
          ...(cacheWrite === undefined ? {} : { cache_write_input_tokens: cacheWrite }),
        },
      },
    },
  });
}

const CODEX_NO_INFO = JSON.stringify({
  timestamp: "2026-12-01T09:00:02.000Z",
  type: "event_msg",
  payload: { type: "token_count", info: null },
});

async function writeLines(path: string, lines: readonly string[]): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, lines.map((line) => `${line}\n`).join(""));
}

/** Two Claude files, the second a fork that repeats one message of the first. */
async function writeClaudeFiles(home: string): Promise<void> {
  const projects = join(home, ".claude", "projects", "demo");
  await writeLines(join(projects, "a.jsonl"), [
    claudeRow("1", {
      input_tokens: 10,
      output_tokens: 20,
      cache_read_input_tokens: 300,
      cache_creation_input_tokens: 40,
    }),
    claudeRow("2", { input_tokens: 5, output_tokens: 15, cache_read_input_tokens: 100 }),
    '{"type":"assistant","message":{"id":"msg-broken","usage":{"input_tok',
    JSON.stringify({ type: "user", message: { content: "the word usage in a user row" } }),
    claudeRow("synthetic", { input_tokens: 999, output_tokens: 999 }, { model: "<synthetic>" }),
    // The same message again, as a streaming update: the last row wins.
    claudeRow("1", {
      input_tokens: 10,
      output_tokens: 25,
      cache_read_input_tokens: 300,
      cache_creation_input_tokens: 40,
    }),
  ]);
  await writeLines(join(projects, "b.jsonl"), [
    claudeRow(
      "2",
      { input_tokens: 5, output_tokens: 15, cache_read_input_tokens: 100 },
      { sessionId: "claude-session-2" },
    ),
    claudeRow(
      "4",
      { input_tokens: 7, output_tokens: 3, cache_creation_input_tokens: 11 },
      { sessionId: "claude-session-2" },
    ),
  ]);
}

function expectedPairs(
  totals: Record<"claude_code" | "codex" | "opencode", Counts>,
): PairFigures[] {
  return (["claude_code", "codex", "opencode"] as const).flatMap((tool) =>
    KINDS.map((kind, index): PairFigures => {
      const count = totals[tool][index] ?? 0;
      return [tool, kind, count, count, count];
    }),
  );
}

function run(home: string, ...flags: string[]) {
  return spawnSync(process.execPath, [SCRIPT, "--home", home, ...flags], {
    encoding: "utf8",
    timeout: TIMEOUT_MS,
  });
}

function figuresOf(report: Report): PairFigures[] {
  return report.pairs.map((pair) => [
    pair.tool,
    pair.kind,
    pair.recomputedLow,
    pair.recomputedHigh,
    pair.app,
  ]);
}

describe.skipIf(!existsSync(SERVER_ENTRY))(
  "usage totals proof script (needs apps/server/dist: run `pnpm run build` first)",
  () => {
    afterEach(() => {
      removeTempDirs();
    });

    it(
      "recomputes the same totals as the app from synthetic Claude Code and Codex files",
      async () => {
        const home = createTempDir("chorus-usage-proof-");
        await writeClaudeFiles(home);
        const sessions = join(home, ".codex", "sessions", "2026", "12", "01");
        await writeLines(join(sessions, "rollout-one.jsonl"), [
          codexMeta("codex-session-1"),
          CODEX_MODEL,
          CODEX_NO_INFO,
          codexTotals(1000, 600, 50, 20),
          codexTotals(1500, 900, 80, 30),
          codexTotals(1500, 900, 80, 30),
          codexTotals(2200, 1300, 120, 45),
        ]);
        await writeLines(join(sessions, "rollout-two.jsonl"), [
          codexMeta("codex-session-2"),
          CODEX_MODEL,
          codexTotals(100, 0, 10, 0, 5),
        ]);

        const result = run(home, "--json");

        expect(result.status, result.stderr).toBe(0);
        const report = JSON.parse(result.stdout) as Report;
        // Claude: messages 1 (last row), 2 (repeated in a second file) and 4; the broken line, the
        // user row and the <synthetic> row add nothing. Codex: each file's final running total.
        expect(figuresOf(report)).toEqual(
          expectedPairs({
            claude_code: [22, 43, 400, 51],
            codex: [1000, 130, 1300, 5],
            opencode: [0, 0, 0, 0],
          }),
        );
        expect(report.ok).toBe(true);
        expect(report.pairs.every((pair) => pair.match && pair.offBy === 0)).toBe(true);
        expect(report.homeChangedDuringCheck).toBe(false);
        expect(report.skipped).toEqual(["antigravity"]);
        expect(report.notes.appWarnings).toBe(0);
      },
      TIMEOUT_MS,
    );

    describe("Claude Code's older history from stats-cache.json", () => {
      /** Two models with rows on 2026-12-01, which is before the cache's last day. */
      async function writeRows(home: string): Promise<void> {
        await writeLines(join(home, ".claude", "projects", "demo", "a.jsonl"), [
          claudeRow("1", {
            input_tokens: 10,
            output_tokens: 20,
            cache_read_input_tokens: 300,
            cache_creation_input_tokens: 40,
          }),
          claudeRow("2", { input_tokens: 5, output_tokens: 15, cache_read_input_tokens: 100 }),
          claudeRow("3", { input_tokens: 50 }, { model: "small-claude" }),
        ]);
      }

      function allTimeFigures(report: Report): PairFigures[] {
        return report.allTimePairs.map((pair) => [
          pair.tool,
          pair.kind,
          pair.recomputedLow,
          pair.recomputedHigh,
          pair.app,
        ]);
      }

      function cacheOf(overrides: Record<string, unknown> = {}): string {
        return JSON.stringify({
          version: 5,
          lastComputedDate: "2026-12-08",
          dailyModelTokensVersion: 5,
          dailyModelTokens: [{ date: "2026-11-01", tokensByModel: { "demo-claude": 999 } }],
          modelUsage: {
            "demo-claude": {
              inputTokens: 100,
              outputTokens: 200,
              cacheReadInputTokens: 1000,
              cacheCreationInputTokens: 500,
            },
            // Fewer than the rows hold: the rows win, as they do in the app.
            "small-claude": { inputTokens: 20 },
            "file-only-claude": { inputTokens: 7, outputTokens: 1 },
          },
          ...overrides,
        });
      }

      it(
        "proves the all-time total from the cache and the rows, and the rows alone per message",
        async () => {
          const home = createTempDir("chorus-usage-proof-cache-");
          await writeRows(home);
          await writeFile(join(home, ".claude", "stats-cache.json"), cacheOf());

          const result = run(home, "--json");

          expect(result.status, result.stderr).toBe(0);
          const report = JSON.parse(result.stdout) as Report;
          // Per message: the rows only, even though the app's all-time total holds more.
          expect(figuresOf(report).slice(0, 4)).toEqual([
            ["claude_code", "inputTokens", 65, 65, 65],
            ["claude_code", "outputTokens", 35, 35, 35],
            ["claude_code", "cacheReadTokens", 400, 400, 400],
            ["claude_code", "cacheWriteTokens", 40, 40, 40],
          ]);
          // All time, per model the larger of the lifetime and the rows: demo-claude 100/200/1000/500,
          // small-claude 50 (its 50 rows beat its 20), and file-only-claude 7/1.
          expect(allTimeFigures(report)).toEqual([
            ["claude_code", "inputTokens", 157, 157, 157],
            ["claude_code", "outputTokens", 201, 201, 201],
            ["claude_code", "cacheReadTokens", 1000, 1000, 1000],
            ["claude_code", "cacheWriteTokens", 500, 500, 500],
          ]);
          expect(report.ok).toBe(true);
          expect(report.allTimePairs.every((pair) => pair.match && pair.offBy === 0)).toBe(true);
        },
        TIMEOUT_MS,
      );

      it(
        "counts rows from the cache's last day on in full",
        async () => {
          const home = createTempDir("chorus-usage-proof-cache-newer-");
          await writeRows(home);
          await writeLines(join(home, ".claude", "projects", "demo", "b.jsonl"), [
            JSON.stringify({
              type: "assistant",
              timestamp: "2026-12-08T12:00:00.000Z",
              sessionId: "claude-session-2",
              requestId: "req-new",
              message: {
                id: "msg-new",
                model: "demo-claude",
                usage: { input_tokens: 1000, output_tokens: 2000 },
              },
            }),
          ]);
          await writeFile(join(home, ".claude", "stats-cache.json"), cacheOf());

          const result = run(home, "--json");

          expect(result.status, result.stderr).toBe(0);
          const report = JSON.parse(result.stdout) as Report;
          expect(allTimeFigures(report).map((entry) => entry[4])).toEqual([1157, 2201, 1000, 500]);
          expect(report.ok).toBe(true);
        },
        TIMEOUT_MS,
      );

      it(
        "adds nothing for a cache in a layout the app does not read",
        async () => {
          const home = createTempDir("chorus-usage-proof-cache-version-");
          await writeRows(home);
          await writeFile(join(home, ".claude", "stats-cache.json"), cacheOf({ version: 6 }));

          const result = run(home, "--json");

          expect(result.status, result.stderr).toBe(0);
          const report = JSON.parse(result.stdout) as Report;
          expect(allTimeFigures(report).map((entry) => entry[4])).toEqual([65, 35, 400, 40]);
          expect(report.ok).toBe(true);
        },
        TIMEOUT_MS,
      );

      it(
        "prints the all-time rows beside the cache's own lifetime in the table",
        async () => {
          const home = createTempDir("chorus-usage-proof-cache-table-");
          await writeRows(home);
          await writeFile(join(home, ".claude", "stats-cache.json"), cacheOf());

          const result = run(home);

          expect(result.status, result.stderr).toBe(0);
          expect(result.stdout).toContain("claude_code all time: per model, the larger of");
          // The cache's own input lifetime is 100 + 20 + 7 across its three models.
          expect(result.stdout).toMatch(/^input\s+157\s+157\s+0\s+127\s*$/m);
          expect(result.stdout).toContain("3 models in stats-cache.json, 3 rows before 2026-12-08");
          expect(result.stdout).toContain("result: every pair matches");
        },
        TIMEOUT_MS,
      );
    });

    it(
      "prints zeros and exits 0 for a home with no tool folders",
      () => {
        const home = createTempDir("chorus-usage-proof-empty-");

        const result = run(home, "--json");

        expect(result.status, result.stderr).toBe(0);
        const report = JSON.parse(result.stdout) as Report;
        expect(figuresOf(report)).toEqual(
          expectedPairs({
            claude_code: [0, 0, 0, 0],
            codex: [0, 0, 0, 0],
            opencode: [0, 0, 0, 0],
          }),
        );
        expect(report.reported).toBeNull();
      },
      TIMEOUT_MS,
    );

    it(
      "prints a table of numbers and exits 1 when the two routes differ",
      async () => {
        const home = createTempDir("chorus-usage-proof-reset-");
        // The running total falls, so Codex started counting again: the app adds the new count to
        // the old one, while the final total alone is only the new count. The script must say so.
        await writeLines(join(home, ".codex", "sessions", "rollout-reset.jsonl"), [
          codexMeta("codex-session-reset"),
          CODEX_MODEL,
          codexTotals(1000, 600, 50, 20),
          codexTotals(300, 100, 10, 5),
        ]);

        const result = run(home);

        expect(result.status, result.stderr).toBe(1);
        // Input 200 against 600, output 10 against 60 and cache read 100 against 700.
        expect(result.stdout).toContain("result: 3 pair(s) differ");
        expect(result.stdout).toMatch(/^codex\s+input\s+200\s+600\s+400\s*$/m);
        expect(result.stdout).toContain("1 with a counter reset");
      },
      TIMEOUT_MS,
    );
  },
);
