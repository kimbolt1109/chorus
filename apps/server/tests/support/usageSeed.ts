import type { ModelPrice } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { ClaudeLifetime } from "@/domain/usage/claudeLifetime.js";
import type { CodexThread } from "@/domain/usage/codexThreadTotals.js";
import type { ExternalUsageRow, ExternalUsageSource } from "@/domain/usage/externalUsage.js";
import { aProject } from "@tests/support/entities.js";

/** A large, repeatable usage database: every input `usage.summary` reads, built from one seed. */
export const SEED_NOW = new Date("2026-12-09T12:00:00.000Z");
export const SEED_ROWS = 111_000;

export const SEED_PRICES: Record<string, ModelPrice> = {
  "made-up-model-9": { inputPerMillion: 2, outputPerMillion: 10, cachedInputPerMillion: 0.2 },
};

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH_ROWS = 5_000;
const SOURCES: readonly ExternalUsageSource[] = ["claude_code", "codex", "opencode"];
const MODELS: Readonly<Record<ExternalUsageSource, readonly string[]>> = {
  claude_code: ["claude-opus-5-5", "claude-sonnet-5-6", "claude-fable-5-2", "made-up-claude"],
  codex: ["gpt-6.2-sol", "gpt-5.1-codex", "made-up-model-9", "unknown"],
  opencode: ["muse-ember-1.1-free", "deepseek-v4.1-flash", "made-up-opencode"],
};
const PATHS = [null, "", "C:\\work\\p1", "C:/work/p1/sub", "C:\\work\\p2", "c:/WORK/p3/x"];

export function seedLifetime(): ClaudeLifetime {
  return {
    computedThrough: "2026-10-01",
    byModel: {
      "claude-opus-5-5": {
        input: 900_000_000,
        output: 400_000_000,
        cacheRead: 9_000_000_000,
        cacheWrite: 800_000_000,
      },
      "claude-retired-1": { input: 1_000, output: 2_000, cacheRead: 3_000, cacheWrite: 4_000 },
    },
    daily: Array.from({ length: 60 }, (_, day) => ({
      date: new Date(Date.UTC(2026, 7, 1) + day * DAY_MS).toISOString().slice(0, 10),
      byModel: { "claude-opus-5-5": 1_000_000 + day, "claude-retired-1": day },
    })),
    firstSessionDate: "2026-01-05T08:00:00.000Z",
    totalSessions: 4_000,
  };
}

export function seedCodexThreads(): CodexThread[] {
  return Array.from({ length: 80 }, (_, index) => ({
    id: index % 2 === 0 ? `codex-${index}` : `deleted-${index}`,
    createdAtMs: SEED_NOW.getTime() - index * 2 * DAY_MS,
    updatedAtMs: SEED_NOW.getTime() - index * 2 * DAY_MS + 60_000,
    model: index % 5 === 0 ? null : "gpt-6.2-sol",
    cwd: index % 3 === 0 ? null : "C:\\work\\p1",
    tokens: 50_000_000 + index,
  }));
}

/** Fills `store` with `rows` external rows, the session ledger, Chorus's records and projects. */
export function seedUsageDatabase(store: Store, rows: number = SEED_ROWS): void {
  const random = randomSequence(7);
  const below = (limit: number): number => Math.floor(random() * limit);
  const pick = <T>(list: readonly T[]): T => list[below(list.length)] as T;

  let batch: ExternalUsageRow[] = [];
  for (let index = 0; index < rows; index += 1) {
    const source = pick(SOURCES);
    const cost = source === "opencode" && below(3) === 0 ? random() / 7 : null;
    batch.push({
      source,
      sessionId: `${source === "claude_code" ? "claude" : source}-${below(1_500)}`,
      messageKey: `message-${index}`,
      at:
        index % 10_007 === 0
          ? "not-a-time"
          : new Date(SEED_NOW.getTime() - below(200 * DAY_MS)).toISOString(),
      model: pick(MODELS[source]),
      projectPath: pick(PATHS),
      inputTokens: below(below(50) === 0 ? 400_000 : 4_000),
      outputTokens: below(3_000),
      cacheReadTokens: below(120_000),
      cacheWriteTokens: below(5_000),
      reasoningTokens: below(200),
      reportedCostUsd: source === "opencode" && cost === null ? 0 : cost,
      startedByChorus: below(10) === 0,
    });
    if (batch.length === BATCH_ROWS) {
      store.upsertExternalUsage(batch);
      batch = [];
    }
  }
  store.upsertExternalUsage(batch);

  for (let index = 0; index < 1_500; index += 7) {
    for (const source of SOURCES) {
      const prefix = source === "claude_code" ? "claude" : source;
      store.recordProviderSession({
        source,
        sessionId: `${prefix}-${index}`,
        threadId: `thread-${index}`,
        at: "2026-10-05T09:00:00.000Z",
      });
    }
  }

  store.transaction((tx) => {
    tx.putProject(aProject({ id: "p1", path: "C:\\work\\p1" }));
    tx.putProject(aProject({ id: "p2", path: "C:\\work\\p2\\" }));
    tx.putProject(aProject({ id: "p3", path: "c:/work/P3" }));
    for (let index = 0; index < 3_000; index += 1) {
      const antigravity = index % 4 !== 0;
      tx.putUsageRecord({
        id: `run-${index}`,
        recordedAt: new Date(SEED_NOW.getTime() - below(200 * DAY_MS)).toISOString(),
        profileId: antigravity ? "antigravity-cli" : "claude-main",
        providerKind: antigravity ? "acp" : "claude",
        model: pick(["gemini-4-neon-high", "made-up-model-9"]),
        threadId: `thread-${below(200)}`,
        runId: `run-${index}`,
        inputTokens: 5_000 + below(5_000),
        outputTokens: below(2_000),
        cachedInputTokens: below(5_000),
      });
    }
  });
}

/** mulberry32: a small seeded generator, so every run builds the same database. */
function randomSequence(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}
