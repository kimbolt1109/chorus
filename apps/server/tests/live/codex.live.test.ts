import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProviderProfile, ProviderSession } from "@chorus/core";
import { expect, it } from "vitest";

import { spawnCli } from "@/infrastructure/process/cliProcess.js";
import { createCodexAdapter } from "@/infrastructure/providers/codex/codexAdapter.js";
import { getLogger } from "@/lib/logger.js";
import { collectEvents, sessionContractViolations } from "@tests/support/sessionContract.js";

it.skipIf(process.env.APP_LIVE_SMOKE !== "1")(
  "probes Codex, reads quota and completes a Luna turn",
  async ({ skip }) => {
    const cwd = await mkdtemp(join(tmpdir(), "chorus-codex-smoke-"));
    let session: ProviderSession | undefined;
    try {
      const profile: ProviderProfile = {
        id: "codex-smoke",
        kind: "codex",
        label: "Codex",
        binaryPath: null,
        enabled: true,
        lean: true,
        maxConcurrentSessions: 1,
      };
      const adapter = createCodexAdapter(profile, {
        env: process.env,
        dataDir: cwd,
        clock: () => new Date().toISOString(),
        newId: randomUUID,
        spawn: spawnCli,
        logger: getLogger("codexSmoke"),
      });
      const status = await adapter.probe();
      expect(status.installed, "Native Codex executable was not found").toBe(true);
      if (status.signedIn === "no") skip("Codex CLI is not signed in");
      const usage = await adapter.readQuota();
      if (usage?.windows.some(({ usedPercent }) => usedPercent >= 100))
        skip("Codex CLI is out of quota");
      const luna =
        status.models.find(({ id, efforts }) => id === "gpt-6-luna" && efforts.includes("low")) ??
        status.models.find(({ id, efforts }) => id.includes("luna") && efforts.includes("low"));
      expect(luna, "Codex did not list a Luna model with low reasoning effort").toBeDefined();
      session = await adapter.open({
        cwd,
        model: { model: luna!.id, effort: "low" },
        mode: "plan",
        signal: AbortSignal.timeout(35_000),
      });
      await session.startTurn({ text: "Reply with exactly: pong", attachments: [] });
      const events = await collectEvents(
        session.events,
        (event) => event.type === "turn.terminal",
        90_000,
      );
      const terminal = events.find((event) => event.type === "turn.terminal");
      if (terminal?.failure?.class === "usage_limit") skip("Codex CLI is out of quota");
      if (terminal?.failure?.class === "auth") skip("Codex CLI is not signed in");
      expect(terminal).toMatchObject({ status: "completed" });
      expect(
        events.some(
          (event) =>
            event.type === "item.updated" &&
            event.item.type === "assistant_message" &&
            !event.item.streaming &&
            event.item.text.includes("pong"),
        ),
      ).toBe(true);
      expect(sessionContractViolations(events, { turns: 1 })).toEqual([]);
    } finally {
      try {
        await session?.close();
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    }
  },
  240_000,
);
