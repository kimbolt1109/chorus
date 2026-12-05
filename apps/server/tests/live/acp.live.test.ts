import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ModelInfo, ProviderProfile, ProviderSession } from "@chorus/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { spawnCli } from "@/infrastructure/process/cliProcess.js";
import { createAcpAdapter } from "@/infrastructure/providers/acp/acpAdapter.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { getLogger } from "@/lib/logger.js";
import { collectEvents, sessionContractViolations } from "@tests/support/sessionContract.js";

const LIVE = process.env.APP_LIVE_SMOKE === "1";
const TURN_TIMEOUT_MS = 240_000;

const PROFILE: ProviderProfile = {
  id: "agy-live",
  kind: "acp",
  label: "Antigravity",
  binaryPath: null,
  enabled: true,
  flavor: "agy",
  lean: false,
  maxConcurrentSessions: 1,
};

/** The cheapest Gemini family the probe listed: hydrogen if present, else the first Gemini. */
function cheapestGemini(models: ModelInfo[]): ModelInfo | undefined {
  const gemini = models.filter((model) => model.quotaPool === "gemini");
  return gemini.find((model) => model.id.includes("hydrogen")) ?? gemini[0];
}

describe.skipIf(!LIVE)("agy over ACP (live smoke, spends a little quota)", () => {
  let dataDir: string;
  let workDir: string;
  let deps: AdapterDeps;
  let session: ProviderSession | null = null;

  beforeAll(() => {
    dataDir = mkdtempSync(join(tmpdir(), "chorus-live-data-"));
    workDir = mkdtempSync(join(tmpdir(), "chorus-live-work-"));
    deps = {
      env: { ...process.env },
      dataDir,
      clock: () => new Date().toISOString(),
      newId: () => randomUUID(),
      spawn: spawnCli,
      logger: getLogger("acp-live"),
    };
  });

  afterAll(async () => {
    await session?.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it(
    "probes, reads quota, answers one tiny turn on a cheap Gemini model and closes",
    async () => {
      const adapter = createAcpAdapter(PROFILE, deps);

      const status = await adapter.probe();
      console.info("probe:", JSON.stringify({ ...status, models: status.models.length }));
      expect(status.installed).toBe(true);
      expect(status.version).not.toBeNull();
      expect(status.models.length).toBeGreaterThan(0);

      const quota = await adapter.readQuota();
      console.info("quota:", JSON.stringify(quota?.windows));
      expect(quota?.source).toBe("cli-call");

      const model = cheapestGemini(status.models);
      expect(model).toBeDefined();
      const effort = model?.efforts.includes("low") === true ? "low" : undefined;
      session = await adapter.open({
        cwd: workDir,
        model: { model: model?.id ?? "", ...(effort === undefined ? {} : { effort }) },
        mode: "ask",
      });
      console.info("session:", session.nativeSessionId(), "model:", model?.id, "effort:", effort);

      await session.startTurn({ text: "Reply with exactly: pong", attachments: [] });
      const events = await collectEvents(
        session.events,
        (event) => event.type === "turn.terminal",
        TURN_TIMEOUT_MS,
      );
      const terminal = events.find((event) => event.type === "turn.terminal");
      console.info("terminal:", JSON.stringify(terminal));
      expect(terminal).toMatchObject({ type: "turn.terminal", status: "completed" });

      const replies = events.flatMap((event) =>
        event.type === "item.updated" && event.item.type === "assistant_message"
          ? [event.item.text]
          : [],
      );
      expect(replies.join("\n").toLowerCase()).toContain("pong");
      expect(sessionContractViolations(events, { turns: 1 })).toEqual([]);

      await session.close();
      session = null;
    },
    TURN_TIMEOUT_MS + 120_000,
  );
});
