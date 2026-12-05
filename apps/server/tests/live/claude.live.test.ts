import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { spawnCli } from "@/infrastructure/process/cliProcess.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { ClaudeConnection } from "@/infrastructure/providers/claude/claudeConnection.js";
import { claudeEnv, passiveArgs } from "@/infrastructure/providers/claude/claudeLaunch.js";
import {
  parseWireLine,
  wireObject,
  wireString,
} from "@/infrastructure/providers/claude/claudeWire.js";
import { getLogger } from "@/lib/logger.js";
import { collectEvents, sessionContractViolations } from "@tests/support/sessionContract.js";

async function settingsSummary(binary: string, lean: boolean, deps: AdapterDeps) {
  const child = new ClaudeConnection(
    deps.spawn({
      command: binary,
      args: passiveArgs(lean),
      cwd: deps.dataDir,
      env: claudeEnv(deps.env),
    }),
    deps,
  );
  try {
    await child.request({ subtype: "initialize" });
    const response = wireObject(await child.request({ subtype: "get_settings" }));
    const sources = response?.sources;
    const sourceNames = Array.isArray(sources)
      ? sources.flatMap(
          (entry: unknown) => wireString(entry) ?? wireString(wireObject(entry)?.source) ?? [],
        )
      : Object.keys(wireObject(sources) ?? {});
    const settings = wireObject(response?.effective ?? response?.settings);
    const hooks = wireObject(settings?.hooks);
    const plugins = wireObject(settings?.enabledPlugins);
    return {
      userSettingsIncluded: sourceNames.length === 0 ? null : sourceNames.includes("userSettings"),
      hookGroups: settings === undefined ? null : Object.keys(hooks ?? {}).length,
      enabledPlugins:
        settings === undefined
          ? null
          : Object.values(plugins ?? {}).filter((value) => value === true).length,
    };
  } finally {
    await child.terminate();
  }
}

it.skipIf(process.env.APP_LIVE_SMOKE !== "1")(
  "probes Claude, reads quota, and completes a Haiku turn",
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "chorus-claude-live-"));
    let loadedPlugins: number | undefined;
    const deps: AdapterDeps = {
      env: process.env,
      dataDir,
      newId: randomUUID,
      clock: () => new Date().toISOString(),
      logger: getLogger("claudeLive"),
      spawn(options) {
        const child = spawnCli(options);
        if (!options.args.includes("--forward-subagent-text")) return child;
        return {
          pid: child.pid,
          exited: child.exited,
          write: (line) => child.write(line),
          closeStdin: () => child.closeStdin(),
          stderrTail: () => child.stderrTail(),
          terminate: (grace) => child.terminate(grace),
          lines: (async function* () {
            for await (const line of child.lines) {
              const frame = parseWireLine(line);
              if (
                frame?.type === "system" &&
                frame.subtype === "init" &&
                Array.isArray(frame.plugins)
              ) {
                loadedPlugins = frame.plugins.length;
              }
              yield line;
            }
          })(),
        };
      },
    };

    try {
      const adapter = createClaudeAdapter(
        {
          id: "claude-live",
          kind: "claude",
          label: "Claude",
          enabled: true,
          binaryPath: null,
          lean: true,
          maxConcurrentSessions: 1,
        },
        deps,
      );
      const status = await adapter.probe();
      expect(status.installed, "Claude CLI could not be probed.").toBe(true);
      expect(status.signedIn, "Claude CLI did not report a signed-in account.").toBe("yes");
      expect(status.models.some((model) => model.id === "haiku")).toBe(true);
      const quota = await adapter.readQuota();
      console.info(
        "Claude",
        status.version,
        "quota windows",
        quota?.windows.length ?? "unavailable",
      );

      const session = await adapter.open({ cwd: dataDir, mode: "ask", model: { model: "haiku" } });
      try {
        await session.startTurn({ text: "Reply with exactly: pong", attachments: [] });
        const events = await collectEvents(
          session.events,
          (event) => event.type === "turn.terminal",
          60_000,
        );
        const terminal = events.find((event) => event.type === "turn.terminal");
        expect(terminal?.status, terminal?.failure?.message).toBe("completed");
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
        await session.close();
      }

      if (status.binaryPath === null) throw new Error("Claude probe did not return a binary path");
      const settings = await Promise.allSettled([
        settingsSummary(status.binaryPath, false, deps),
        settingsSummary(status.binaryPath, true, deps),
      ]);
      const [standard, lean] = settings.map((entry) =>
        entry.status === "fulfilled" ? entry.value : "unverified",
      );
      console.info("Claude lean settings", {
        standard,
        lean,
        loadedPlugins: loadedPlugins ?? "unverified",
      });
    } finally {
      await rm(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  },
  180_000,
);
