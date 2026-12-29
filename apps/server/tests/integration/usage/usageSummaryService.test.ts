import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_PREFERENCES, UsageSummarySchema, type ModelPrice } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Store } from "@/domain/persistence/store.js";
import { FolderRestores } from "@/domain/threads/folderRestores.js";
import { ThreadService } from "@/domain/threads/threadService.js";
import { ExternalUsageScanner } from "@/domain/usage/externalUsageScanner.js";
import type { ProviderSessionLedgerPort } from "@/domain/usage/usageSummaryPort.js";
import { ProviderSessionLedger, UsageSummaryService } from "@/domain/usage/usageSummaryService.js";
import { ClaudeCodeUsageReader } from "@/infrastructure/usage/claudeCodeUsageReader.js";
import { CodexUsageReader } from "@/infrastructure/usage/codexUsageReader.js";
import { fileBackend, type StoreBackend } from "@tests/support/backends.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { recordingLogger } from "@tests/support/loggers.js";

import {
  createThreadTestRig,
  type ThreadTestRig,
} from "@tests/integration/threads/threadTestRig.js";

const NOW = new Date("2026-12-09T12:00:00.000Z");
const LEDGER_TIME = "2026-12-08T09:00:00.000Z";
const PRICE: ModelPrice = { inputPerMillion: 2, outputPerMillion: 10, cachedInputPerMillion: 0.2 };

function claudeRow(id: string, usage: Record<string, number>, sessionId = "claude-session-1") {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-01T10:00:00.000Z",
    sessionId,
    cwd: "C:\\work\\demo",
    requestId: `req-${id}`,
    message: { id: `msg-${id}`, model: "demo-claude", usage },
  });
}

const codexMeta = JSON.stringify({
  timestamp: "2026-12-01T09:00:00.000Z",
  type: "session_meta",
  payload: { id: "codex-session-1", cwd: "C:\\work\\demo", originator: "codex-tui" },
});

const codexModel = JSON.stringify({
  timestamp: "2026-12-01T09:00:01.000Z",
  type: "turn_context",
  payload: { model: "made-up-model-9" },
});

function codexTotals(input: number, cached: number, output: number, reasoning: number) {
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
        },
      },
    },
  });
}

describe("UsageSummaryService over real stores and tool folders (integration)", () => {
  let backend: StoreBackend;
  let store: Store;
  let claudeDir: string;
  let codexHome: string;
  let claudeFile: string;
  let service: UsageSummaryService;
  let ledger: ProviderSessionLedger;

  beforeEach(async () => {
    backend = fileBackend();
    store = backend.open();
    claudeDir = await mkdtemp(join(tmpdir(), "chorus-usage-claude-"));
    codexHome = await mkdtemp(join(tmpdir(), "chorus-usage-codex-"));

    claudeFile = join(claudeDir, "projects", "demo", "claude-session-1.jsonl");
    await mkdir(join(claudeFile, ".."), { recursive: true });
    await writeFile(
      claudeFile,
      [
        claudeRow("1", {
          input_tokens: 10,
          output_tokens: 20,
          cache_read_input_tokens: 300,
          cache_creation_input_tokens: 40,
        }),
        claudeRow("2", { input_tokens: 5, output_tokens: 15, cache_read_input_tokens: 100 }),
      ]
        .map((line) => `${line}\n`)
        .join(""),
    );

    const rollout = join(codexHome, "sessions", "2026", "12", "01", "rollout-demo.jsonl");
    await mkdir(join(rollout, ".."), { recursive: true });
    await writeFile(
      rollout,
      [codexMeta, codexModel, codexTotals(1000, 600, 50, 20), codexTotals(1500, 900, 80, 30)]
        .map((line) => `${line}\n`)
        .join(""),
    );

    const scanner = new ExternalUsageScanner({
      readers: [
        new ClaudeCodeUsageReader({ configDir: claudeDir }),
        new CodexUsageReader({ codexHome }),
      ],
      store,
      logger: recordingLogger().logger,
    });
    service = new UsageSummaryService({
      store,
      scanner,
      getPreferences: () => ({
        ...DEFAULT_PREFERENCES,
        customPrices: { "demo-claude": PRICE },
      }),
      now: () => NOW,
      logger: recordingLogger().logger,
    });
    ledger = new ProviderSessionLedger({ store, clock: () => LEDGER_TIME });
  });

  afterEach(async () => {
    backend.dispose();
    await rm(claudeDir, { recursive: true, force: true });
    await rm(codexHome, { recursive: true, force: true });
  });

  it("reads both tools' records and totals them", async () => {
    expect(service.summary({ range: "all" }).totals.totalTokens).toBe(0);

    const state = await service.rescan();
    const summary = service.summary({ range: "all" });

    expect(state).toEqual({ running: false, lastFinishedAt: NOW.toISOString() });
    expect(UsageSummarySchema.parse(summary)).toEqual(summary);
    // Claude: 370 + 120. Codex: the first total (400 + 600 + 50) plus its growth (200 + 300 + 30).
    expect(summary.bySource.map((entry) => [entry.source, entry.amounts.totalTokens])).toEqual([
      ["claude_code", 490],
      ["codex", 1580],
    ]);
    expect(summary.totals.totalTokens).toBe(2070);
    expect(summary.totals.sessions).toBe(2);
    expect(summary.totals.viaChorus.totalTokens).toBe(0);
    expect(summary.scan).toEqual({ running: false, lastFinishedAt: NOW.toISOString() });
    expect(summary.bySource[0]?.coverage.lastReadAt).toBe(NOW.toISOString());
  });

  it("prices the models the owner priced and lists the rest as unpriced", async () => {
    await service.rescan();

    const summary = service.summary({ range: "all" });

    // (15 * 2 + 35 * 10 + 400 * 0.2 + 40 * 2) / 1e6 for the two Claude messages.
    expect(summary.bySource[0]?.amounts.valueUsd).toBeCloseTo(0.00054, 8);
    expect(summary.unpricedModels).toEqual(["made-up-model-9"]);
  });

  it("counts only what is new when a file grows and is scanned again", async () => {
    await service.rescan();
    await appendFile(claudeFile, `${claudeRow("3", { input_tokens: 1, output_tokens: 2 })}\n`);

    await service.rescan();

    expect(service.summary({ range: "all" }).totals.totalTokens).toBe(2073);
  });

  it("counts a recorded session's rows as via Chorus", async () => {
    await service.rescan();
    ledger.note({
      threadId: "thread-1",
      nativeSessionId: "codex-session-1",
      profile: { id: "codex", kind: "codex" },
    });

    const summary = service.summary({ range: "all" });

    expect(store.listProviderSessionIds("codex")).toEqual(["codex-session-1"]);
    expect(summary.totals.viaChorus.totalTokens).toBe(1580);
    expect(summary.bySource.find((entry) => entry.source === "codex")?.viaChorus.totalTokens).toBe(
      1580,
    );
    expect(
      summary.bySource.find((entry) => entry.source === "claude_code")?.viaChorus.totalTokens,
    ).toBe(0);
    expect(summary.bySource[0]?.coverage.viaChorusExactSince).toBe(LEDGER_TIME);
  });

  it("recording the same session again changes nothing", async () => {
    const note = {
      threadId: "thread-1",
      nativeSessionId: "claude-session-1",
      profile: { id: "claude", kind: "claude" },
    } as const;
    ledger.note(note);
    ledger.note({ ...note, threadId: "thread-2" });

    expect(store.listProviderSessionIds("claude_code")).toEqual(["claude-session-1"]);
  });

  it("counts Antigravity from Chorus's own records only", async () => {
    store.transaction((tx) =>
      tx.putUsageRecord({
        id: "run-1",
        recordedAt: "2026-12-08T10:00:00.000Z",
        profileId: "agy",
        providerKind: "acp",
        model: "demo-gemini",
        threadId: "thread-9",
        runId: "run-1",
        inputTokens: 100,
        outputTokens: 7,
        cachedInputTokens: 30,
      }),
    );
    await service.rescan();

    const agy = service.summary({ range: "all" }).bySource.find((e) => e.source === "antigravity");

    expect(agy?.amounts.totalTokens).toBe(107);
    expect(agy?.viaChorus.totalTokens).toBe(107);
    expect(agy?.coverage.detail).toBe("chorus_only");
  });

  it("limits the range to the days asked for", async () => {
    await service.rescan();

    // Every fixture row is on 2026-12-01, eight days before NOW.
    expect(service.summary({ range: "7d" }).totals.totalTokens).toBe(0);
    expect(service.summary({ range: "30d" }).totals.totalTokens).toBe(2070);
  });
});

describe("session ledger through the thread service (integration)", () => {
  let rig: ThreadTestRig;
  let extra: ThreadService | null;

  beforeEach(() => {
    rig = createThreadTestRig();
    extra = null;
  });

  afterEach(async () => {
    await extra?.shutdown();
    await rig.close();
    removeTempDirs();
  });

  function threadServiceWith(
    providerSessions: ProviderSessionLedgerPort,
    logger = recordingLogger().logger,
  ): ThreadService {
    extra = new ThreadService({
      store: rig.store,
      unitOfWork: rig.unitOfWork,
      liveOutput: rig.liveOutput,
      providers: rig.providers,
      projects: rig.projects,
      git: rig.git,
      restores: new FolderRestores(rig.git),
      worktreesDir: rig.worktreesDir,
      scratchDir: createTempDir("chorus-scratch-"),
      providerSessions,
      logger,
    });
    return extra;
  }

  async function startThread(threads: ThreadService, profileId: string): Promise<string> {
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const thread = await threads.create({
      projectId: project.id,
      profileId,
      model: { model: "replay-fast" },
      mode: "full",
      title: "Ledger",
      worktree: null,
      message: { text: "ping", attachments: [] },
    });
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "idle");
    return thread.id;
  }

  it("records the session of a thread run on a Codex profile", async () => {
    const threads = threadServiceWith(
      new ProviderSessionLedger({ store: rig.store, clock: () => LEDGER_TIME }),
    );

    const threadId = await startThread(threads, "codex");

    const nativeId = rig.store.getThread(threadId)?.nativeSessionId;
    expect(nativeId).toBeTruthy();
    expect(rig.store.listProviderSessionIds("codex")).toEqual([nativeId]);
    expect(rig.store.earliestProviderSessionAt()).toBe(LEDGER_TIME);
  });

  it("records the session of a team worker thread too", async () => {
    const threads = threadServiceWith(
      new ProviderSessionLedger({ store: rig.store, clock: () => LEDGER_TIME }),
    );
    const project = await rig.projects.addProject({ path: createTempDir("chorus-proj-") });
    const worker = threads.createTeamThread({
      projectId: project.id,
      profileId: "codex",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Worker",
      worktree: null,
      team: { runId: "team-run-1", taskId: "task-1", role: "worker" },
    });

    const outcome = await threads.runTeamTurn(worker.id, { text: "work", attachments: [] });

    expect(outcome.status).toBe("completed");
    const nativeId = rig.store.getThread(worker.id)?.nativeSessionId;
    expect(nativeId).toBeTruthy();
    expect(rig.store.listProviderSessionIds("codex")).toEqual([nativeId]);
  });

  it("records nothing for a provider whose usage is not read from its own records", async () => {
    const threads = threadServiceWith(
      new ProviderSessionLedger({ store: rig.store, clock: () => LEDGER_TIME }),
    );

    await startThread(threads, "replay");

    expect(rig.store.earliestProviderSessionAt()).toBeNull();
  });

  it("finishes the turn and logs a warning when the ledger throws", async () => {
    const { logger, entries } = recordingLogger();
    const threads = threadServiceWith(
      {
        note: () => {
          throw new Error("ledger down");
        },
      },
      logger,
    );

    const threadId = await startThread(threads, "codex");

    const runs = rig.store.listRuns(threadId, { limit: 5 });
    expect(runs.map((run) => run.status)).toEqual(["completed"]);
    const warning = entries.find(
      (entry) => entry.message === "could not record the provider session",
    );
    expect(warning?.level).toBe("warn");
  });
});
