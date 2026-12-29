import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { ProviderError, ValidationError, type ProviderSession } from "@chorus/core";

import { createAcpAdapter } from "@/infrastructure/providers/acp/acpAdapter.js";
import { sessionContractViolations } from "@tests/support/sessionContract.js";

import {
  EventLog,
  SESSION_CWD,
  agyProfile,
  agySpawn,
  createHarness,
  exitCodes,
  openOptions,
  promptTexts,
  type Harness,
  type HarnessOptions,
} from "./harness.js";

vi.setConfig({ testTimeout: 30_000 });

const harnesses: Harness[] = [];

function start(options: HarnessOptions): Harness {
  const harness = createHarness(options);
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.cleanup();
});

async function open(
  harness: Harness,
  options = openOptions(),
): Promise<{ session: ProviderSession; log: EventLog }> {
  const session = await createAcpAdapter(agyProfile(), harness.deps).open(options);
  return { session, log: new EventLog(session) };
}

async function finish(harness: Harness, session: ProviderSession, log: EventLog): Promise<void> {
  await session.close();
  await log.ended;
  expect(await exitCodes(harness)).toEqual(harness.processes.map(() => 0));
}

describe("agy over ACP: cold init and session/new", () => {
  it("opens a session on a private strict profile and reports its native id", async () => {
    const harness = start({
      transcripts: ["init-session-new"],
      spawns: [agySpawn("strict")],
      env: { GEMINI_HOME: "/home/me/.gemini", SSH_CONNECTION: "10.0.0.1 22 10.0.0.2 22" },
    });
    const { session, log } = await open(
      harness,
      openOptions({ model: { model: "gemini-4-neon", effort: "high" } }),
    );

    const profileDir = join(harness.dataDir, "agy", "agy-main", "strict");
    const [spawn] = harness.spawned;
    expect(spawn?.command).toBe("C:\\fake\\bin\\agy.EXE");
    expect(spawn?.args).toEqual([
      "acp",
      "--gemini-dir",
      profileDir,
      "--app-data-dir",
      "antigravity-acp",
    ]);
    expect(spawn?.cwd).toBe(SESSION_CWD);
    expect(spawn?.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
    expect(spawn?.env.GEMINI_HOME).toBe("/home/me/.gemini");
    expect(spawn?.env.SSH_CONNECTION).toBe("10.0.0.1 22 10.0.0.2 22");
    expect(spawn?.env.AGY_ACP_FORCE_FILE_STORAGE).toBeUndefined();
    expect(spawn?.removeEnv).toBeUndefined();
    const settings = JSON.parse(
      readFileSync(join(profileDir, "antigravity-acp", "settings.json"), "utf8"),
    ) as unknown;
    expect(settings).toEqual({ toolPermission: "strict", agentMode: "default" });

    expect(session.nativeSessionId()).toBe("d5e07d6e-76cc-4f22-9126-c4e558ca95ba");
    const ready = await log.waitFor(
      (event) => event.type === "session.updated" && event.status === "ready",
    );
    expect(ready).toMatchObject({
      nativeSessionId: "d5e07d6e-76cc-4f22-9126-c4e558ca95ba",
      model: "gemini-4-neon",
      cliVersion: "1.5.25",
    });
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 0 })).toEqual([]);
  });

  it("picks the permission profile and session mode from the Chorus mode", async () => {
    const cases = [
      { mode: "edits", level: "request-review", transcript: "init-session-new" },
      { mode: "full", level: "always-proceed", transcript: "init-session-new" },
      { mode: "auto", level: "request-review", transcript: "mode-auto" },
    ] as const;
    for (const { mode, level, transcript } of cases) {
      const harness = start({ transcripts: [transcript], spawns: [agySpawn(level)] });
      const { session, log } = await open(
        harness,
        openOptions({ mode, model: { model: "gemini-4-neon", effort: "high" } }),
      );
      await finish(harness, session, log);
      expect(sessionContractViolations(log.events, { turns: 0 })).toEqual([]);
    }
  });

  it("passes only http MCP servers to agy and logs a warning for each dropped stdio server", async () => {
    const harness = start({ transcripts: ["mcp-http-only"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(
      harness,
      openOptions({
        model: { model: "gemini-4-neon", effort: "high" },
        mcpServers: [
          { name: "ignored-stdio", transport: "stdio", command: "node", args: ["server.mjs"] },
          {
            name: "chorus-team",
            transport: "http",
            url: "http://127.0.0.1:43123/mcp/team/tok1",
            headers: { "X-Test": "1" },
          },
        ],
      }),
    );

    expect(session.capabilities.supportsMcpInjection).toBe(true);
    const warnings = harness.logs.filter((entry) => entry.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain("ignored-stdio");
    expect(warnings[0]?.fields).toMatchObject({ name: "ignored-stdio" });
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 0 })).toEqual([]);
  });
});

describe("agy over ACP: a plain prompt with config changes", () => {
  it("applies model and effort, streams the reply and reports tokens", async () => {
    const harness = start({
      transcripts: ["plain-prompt-and-config"],
      spawns: [agySpawn("strict")],
    });
    const { session, log } = await open(
      harness,
      openOptions({ model: { model: "gemini-4-hydrogen", effort: "low" } }),
    );
    const [prompt] = promptTexts("plain-prompt-and-config");
    await session.startTurn({ text: prompt ?? "", attachments: [] });
    const terminal = await log.terminal();

    expect(terminal).toMatchObject({ status: "completed", sessionReusable: true });
    expect(terminal.tokens).toEqual({
      inputTokens: 26612,
      outputTokens: 3,
      cachedInputTokens: 0,
      contextTokens: 26615,
      contextWindow: 1048576,
    });
    const message = log.items().find((item) => item.type === "assistant_message");
    expect(message).toMatchObject({ text: "PONG", streaming: false, status: "completed" });
    expect(log.of("tokens.updated")).toHaveLength(1);
    expect(log.of("session.updated").map((event) => event.status)).toEqual([
      "starting",
      "ready",
      "running",
      "ready",
    ]);
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 1 })).toEqual([]);
  });

  it("switches the model between turns with session/set_config_option", async () => {
    const harness = start({ transcripts: ["set-model-midsession"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(
      harness,
      openOptions({ model: { model: "gemini-4-hydrogen", effort: "low" } }),
    );
    await session.setModel({ model: "gemini-4-carbon", effort: "low" });
    await session.startTurn({
      text: promptTexts("set-model-midsession")[0] ?? "",
      attachments: [],
    });
    expect((await log.terminal()).status).toBe("completed");
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 1 })).toEqual([]);
  });

  it("refuses a model the agent does not offer and still runs the next turn", async () => {
    const harness = start({
      transcripts: ["plain-prompt-and-config"],
      spawns: [agySpawn("strict")],
    });
    const { session, log } = await open(
      harness,
      openOptions({ model: { model: "gemini-4-hydrogen", effort: "low" } }),
    );
    await expect(session.setModel({ model: "no-such-model" })).rejects.toThrow(ValidationError);

    await session.startTurn({
      text: promptTexts("plain-prompt-and-config")[0] ?? "",
      attachments: [],
    });
    expect(await log.terminal()).toMatchObject({ status: "completed", sessionReusable: true });
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 1 })).toEqual([]);
  });

  it("accepts an agy model id with the effort baked in", async () => {
    const harness = start({ transcripts: ["plain-config-only"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(
      harness,
      openOptions({ model: { model: "gemini-4-hydrogen-low" } }),
    );
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 0 })).toEqual([]);
  });

  it("rejects a model the agent does not offer and leaves no child process", async () => {
    const harness = start({
      transcripts: ["plain-prompt-and-config"],
      spawns: [agySpawn("strict")],
    });
    const adapter = createAcpAdapter(agyProfile(), harness.deps);
    await expect(adapter.open(openOptions({ model: { model: "no-such-model" } }))).rejects.toThrow(
      ValidationError,
    );
    const [proc] = harness.processes;
    expect((await proc?.exited)?.code).not.toBeUndefined();
  });
});

describe("agy over ACP: resume, fork and close", () => {
  it("resumes with session/resume, re-applies the stored model and keeps the context", async () => {
    const harness = start({ transcripts: ["resume-and-prompt"], spawns: [agySpawn("strict")] });
    const nativeSessionId = "d2f7bfb4-25d7-4626-a54e-415c79977069";
    const { session, log } = await open(
      harness,
      openOptions({ resume: { nativeSessionId, fork: false } }),
    );
    expect(session.nativeSessionId()).toBe(nativeSessionId);
    await session.startTurn({ text: promptTexts("resume-and-prompt")[0] ?? "", attachments: [] });
    expect((await log.terminal()).status).toBe("completed");
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 1 })).toEqual([]);
  });

  it("forks a session into a new native session", async () => {
    const harness = start({ transcripts: ["fork-session"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(
      harness,
      openOptions({
        model: { model: "gemini-4-neon", effort: "high" },
        resume: { nativeSessionId: "d2f7bfb4-25d7-4626-a54e-415c79977069", fork: true },
      }),
    );
    expect(session.nativeSessionId()).toBe("c99e9e0f-574b-4ee2-b3f3-c95edbe63e29");
    expect(session.capabilities.supportsFork).toBe(true);
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 0 })).toEqual([]);
  });

  it("fails open as a lost session, with the agent's error, when the session id is unknown", async () => {
    const harness = start({
      transcripts: ["resume-unknown-session"],
      spawns: [agySpawn("strict")],
    });
    const adapter = createAcpAdapter(agyProfile(), harness.deps);
    const attempt = adapter.open(
      openOptions({
        model: { model: "gemini-4-neon", effort: "high" },
        resume: { nativeSessionId: "00000000-0000-4000-8000-000000000000", fork: false },
      }),
    );
    await expect(attempt).rejects.toBeInstanceOf(ProviderError);
    await expect(attempt).rejects.toThrow(/Failed to read session/);
    await expect(attempt).rejects.toMatchObject({ failure: { code: "resume_target_not_found" } });
    expect((await harness.processes[0]?.exited)?.code).toBe(0);
  });

  it("closes more than once without error and ends the events", async () => {
    const harness = start({ transcripts: ["init-session-new"], spawns: [agySpawn("strict")] });
    const { session, log } = await open(
      harness,
      openOptions({ model: { model: "gemini-4-neon", effort: "high" } }),
    );
    await Promise.all([session.close(), session.close()]);
    await session.close();
    await log.ended;
    expect(log.of("session.updated").at(-1)?.status).toBe("stopped");
    expect(sessionContractViolations(log.events, { turns: 0 })).toEqual([]);
  });
});

describe("agy over ACP: concurrent sessions and the system prompt append", () => {
  it("runs two sessions in separate processes and appends the role prompt to one", async () => {
    const harness = start({
      transcripts: ["concurrent-session-with-system-prompt", "concurrent-session-plain"],
      spawns: [agySpawn("strict"), agySpawn("strict")],
    });
    const adapter = createAcpAdapter(agyProfile(), harness.deps);
    const [first, second] = await Promise.all([
      adapter.open(
        openOptions({
          systemPromptAppend: "End every reply with the exact token ZED42 on its own line.",
        }),
      ),
      adapter.open(openOptions()),
    ]);
    const firstLog = new EventLog(first);
    const secondLog = new EventLog(second);
    const [prompt] = promptTexts("concurrent-session-plain");
    await Promise.all([
      first.startTurn({ text: prompt ?? "", attachments: [] }),
      second.startTurn({ text: prompt ?? "", attachments: [] }),
    ]);
    await Promise.all([firstLog.terminal(), secondLog.terminal()]);

    const lastText = (log: EventLog): string => {
      const message = log
        .items()
        .filter((item) => item.type === "assistant_message")
        .at(-1);
      return message?.type === "assistant_message" ? message.text : "";
    };
    expect(lastText(firstLog)).toMatch(/ZED42$/);
    expect(lastText(secondLog)).not.toContain("ZED42");
    expect(first.nativeSessionId()).not.toBe(second.nativeSessionId());
    await Promise.all([first.close(), second.close()]);
    await Promise.all([firstLog.ended, secondLog.ended]);
    expect(await exitCodes(harness)).toEqual([0, 0]);
    expect(sessionContractViolations(firstLog.events, { turns: 1 })).toEqual([]);
    expect(sessionContractViolations(secondLog.events, { turns: 1 })).toEqual([]);
  });
});

describe("agy over ACP: quota exhausted as chat text", () => {
  it("turns the in-band quota message into a usage_limit failure with a reset time", async () => {
    const harness = start({
      transcripts: ["quota-exhausted-gemini"],
      spawns: [agySpawn("strict")],
    });
    const { session, log } = await open(
      harness,
      openOptions({ model: { model: "gemini-4-hydrogen", effort: "low" } }),
    );
    await session.startTurn({
      text: promptTexts("quota-exhausted-gemini")[0] ?? "",
      attachments: [],
    });
    const terminal = await log.terminal();

    expect(terminal.status).toBe("failed");
    expect(terminal.sessionReusable).toBe(true);
    expect(terminal.failure).toMatchObject({
      class: "usage_limit",
      retryable: true,
      resetsAt: "2026-12-08T16:37:54.000Z",
    });
    expect(terminal.failure?.message).toContain("Individual quota reached");
    expect(log.of("quota.updated")[0]?.usage).toMatchObject({
      profileId: "agy-main",
      source: "live-event",
      windows: [
        {
          id: "gemini-reported",
          pool: "gemini",
          usedPercent: 100,
          resetsAt: "2026-12-08T16:37:54.000Z",
        },
      ],
    });
    expect(log.items().find((item) => item.type === "assistant_message")).toMatchObject({
      status: "failed",
      streaming: false,
    });
    await finish(harness, session, log);
    expect(sessionContractViolations(log.events, { turns: 1 })).toEqual([]);
  });
});
