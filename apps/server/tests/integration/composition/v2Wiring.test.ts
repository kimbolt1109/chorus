import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  CouncilSchema,
  UsageSummarySchema,
  type Council,
  type Group,
  type OpenSessionOptions,
  type UsageSummary,
} from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type {
  AuthLaunchResult,
  CommandResult,
  CommandRunner,
} from "@/domain/backends/backendPorts.js";
import type { TokenVault } from "@/domain/backends/tokenVault.js";
import { summarizeCouncil } from "@/domain/council/councilSummary.js";
import type { AdapterFactory } from "@/domain/providers/providerPorts.js";
import type {
  MessageDispatcherPort,
  TerminalFocusPort,
  TerminalInfo,
  TerminalListerPort,
} from "@/domain/timers/timerModel.js";
import { openSqliteCouncilStore } from "@/infrastructure/persistence/sqliteCouncilStore.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";
import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { createChorusApp, type ChorusApp } from "@/index.js";

import { aCouncil } from "@tests/support/councils.js";
import { createTempDir, hermeticEnv, removeTempDirs } from "@tests/support/gitRepo.js";
import { RpcSocket } from "@tests/support/rpcSocket.js";

vi.setConfig({ testTimeout: 30_000 });

const SESSION_TOKEN = "v2-wiring-session-token-0000000000";
/** A made-up backend token; no test may let it appear anywhere except a reveal result. */
const BACKEND_TOKEN = "synthetic-backend-token-4f9c1a7e";
const SILENT = (): void => undefined;

const ANSWER = [
  "Keep the cache across restarts.",
  "```uriel-answer",
  JSON.stringify({
    position: "Persist the cache",
    confidence: "high",
    keyPoints: ["Restarts are common"],
  }),
  "```",
].join("\n");
const DECISION = [
  "Persist the cache.",
  "```uriel-decision",
  JSON.stringify({
    recommendation: "Persist the cache to disk",
    reasons: ["Restarts are common"],
    agreement: "unanimous",
    dissent: [],
    confidence: "high",
    openQuestions: [],
    nextSteps: ["Write a snapshot on shutdown"],
  }),
  "```",
].join("\n");

/** The chair's prompt asks for a decision, so that scenario goes first; voices ask for an answer. */
const COUNCIL_SCENARIOS: ReplayScenario[] = [
  {
    id: "council-decision",
    title: "Chair decision",
    match: "uriel-decision",
    steps: [
      { type: "text", text: DECISION },
      { type: "tokens", inputTokens: 90, outputTokens: 40 },
    ],
  },
  {
    id: "council-answer",
    title: "Voice answer",
    match: "uriel-answer",
    steps: [
      { type: "text", text: ANSWER },
      { type: "tokens", inputTokens: 60, outputTokens: 30 },
    ],
  },
];

const GROUP: Group = {
  id: "g1",
  name: "Two accounts",
  members: [
    {
      id: "m1",
      ref: { profileId: "claude", model: "replay-fast" },
      seats: ["lead", "voice"],
      strength: "standard",
      lens: null,
    },
    {
      id: "m2",
      ref: { profileId: "codex", model: "replay-fast" },
      seats: ["voice"],
      strength: "standard",
      lens: null,
    },
  ],
  policy: {
    maxParallel: 3,
    reviewersPerTask: 1,
    maxReviewRounds: 3,
    passScore: 80,
    usageCutoffPercent: 85,
    requirePlanApproval: true,
    requireFinalApproval: true,
    reviewIsolation: "allow_isolated",
    budget: { maxAgentTurns: null, maxMinutes: null },
  },
  advancedRouting: null,
};

class FakeCommandRunner implements CommandRunner {
  readonly commands: string[] = [];
  readonly signIns: Array<{ title: string; commandLine: string }> = [];

  run(command: string, args: readonly string[]): Promise<CommandResult> {
    this.commands.push([command, ...args].join(" "));
    return Promise.resolve({ found: false, exitCode: 1, stdout: "", stderr: "" });
  }

  launchInteractiveAuth(title: string, commandLine: string): Promise<AuthLaunchResult> {
    this.signIns.push({ title, commandLine });
    return Promise.resolve({
      command: commandLine,
      launched: false,
      message: `Run "${commandLine}" in your terminal to complete login.`,
    });
  }
}

class FakeVault implements TokenVault {
  protect(plain: string): Promise<string> {
    return Promise.resolve(`sealed:${Buffer.from(plain, "utf8").toString("base64")}`);
  }
  unprotect(sealed: string): Promise<string> {
    return Promise.resolve(Buffer.from(sealed.slice("sealed:".length), "base64").toString("utf8"));
  }
}

class FakeConsoles implements MessageDispatcherPort, TerminalListerPort, TerminalFocusPort {
  readonly sent: Array<{ handle: string; message: string }> = [];
  readonly focused: string[] = [];
  readonly terminals: TerminalInfo[] = [
    { handle: "term_orca_1", title: "Orca one", project: "demo", connected: true, source: "orca" },
  ];

  listTerminals(): Promise<readonly TerminalInfo[]> {
    return Promise.resolve(this.terminals);
  }
  sendMessage(handle: string, message: string): Promise<void> {
    this.sent.push({ handle, message });
    return Promise.resolve();
  }
  focusTerminal(handle: string): Promise<void> {
    this.focused.push(handle);
    return Promise.resolve();
  }
}

interface Rig {
  app: ChorusApp;
  rpc: RpcSocket;
  baseUrl: string;
  wsUrl: string;
  homeDir: string;
  dataDir: string;
  runner: FakeCommandRunner;
  consoles: FakeConsoles;
  /** How each provider session was opened, in order. */
  opened: OpenSessionOptions[];
  close(): Promise<void>;
}

const rigs: Rig[] = [];
const sockets: RpcSocket[] = [];

async function startRig(
  options: { backgroundWork?: boolean; seed?: (dataDir: string) => void } = {},
): Promise<Rig> {
  const tempRoot = createTempDir("uriel v2 wiring ");
  const dataDir = join(tempRoot, "data");
  if (options.seed !== undefined) {
    mkdirSync(dataDir, { recursive: true });
    options.seed(dataDir);
  }
  const homeDir = join(tempRoot, "home");
  mkdirSync(homeDir, { recursive: true });
  const adapterDeps: AdapterDeps = {
    env: {},
    dataDir,
    clock: () => new Date().toISOString(),
    newId: () => randomBytes(8).toString("hex"),
    spawn: () => {
      throw new Error("the v2 wiring test never spawns a CLI");
    },
    logger: { debug: SILENT, info: SILENT, warn: SILENT, error: SILENT },
  };
  // Every profile plays through the replay adapter but keeps its own kind, so the session ledger
  // sees a Claude or Codex profile.
  const opened: OpenSessionOptions[] = [];
  const adapterFactory: AdapterFactory = (profile) => {
    const replay = createReplayAdapter({ ...profile, kind: "replay" }, adapterDeps, {
      stepDelayMs: 0,
      scenarios: COUNCIL_SCENARIOS,
    });
    return {
      ...replay,
      profile,
      open(options) {
        opened.push(options);
        return replay.open(options);
      },
    };
  };
  const runner = new FakeCommandRunner();
  const consoles = new FakeConsoles();
  const app = createChorusApp({
    config: {
      port: 0,
      host: "127.0.0.1",
      dataDir,
      logLevel: "error",
      sessionToken: SESSION_TOKEN,
      webDir: null,
      publicUrl: "http://127.0.0.1",
      env: hermeticEnv(),
    },
    adapterFactory,
    homeDir,
    commandRunner: runner,
    tokenVault: new FakeVault(),
    timerConsoles: consoles,
    startBackgroundWork: options.backgroundWork === true,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const { port } = app.server.address() as AddressInfo;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const rpc = new RpcSocket(`${wsUrl}?token=${encodeURIComponent(SESSION_TOKEN)}`);
  await rpc.ready();
  const rig: Rig = {
    app,
    rpc,
    baseUrl: `http://127.0.0.1:${port}`,
    wsUrl,
    homeDir,
    dataDir,
    runner,
    consoles,
    opened,
    async close() {
      rpc.close();
      await app.close();
    },
  };
  rigs.push(rig);
  return rig;
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  for (const rig of rigs.splice(0)) await rig.close();
  removeTempDirs();
});

async function pairedDevice(rig: Rig): Promise<RpcSocket> {
  const { code } = await rig.rpc.call("devices.createPairingCode", {});
  const response = await fetch(`${rig.baseUrl}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, deviceName: "Test phone" }),
  });
  const { token } = (await response.json()) as { token: string };
  const socket = new RpcSocket(`${rig.wsUrl}?token=${encodeURIComponent(token)}`);
  sockets.push(socket);
  await socket.ready();
  return socket;
}

function assistantRow(id: string, usage: Record<string, number>): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-01T10:00:00.000Z",
    sessionId: "claude-session-1",
    cwd: "C:\\work\\demo",
    requestId: `req-${id}`,
    message: { id: `msg-${id}`, model: "made-up-claude", usage },
  });
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error("Timed out waiting for the condition");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("usage summary through createChorusApp", () => {
  it("returns a schema-valid summary, empty before a scan and counted after one", async () => {
    const rig = await startRig();
    const projectDir = join(rig.homeDir, ".claude", "projects", "demo");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      join(projectDir, "session-1.jsonl"),
      `${assistantRow("1", {
        input_tokens: 10,
        output_tokens: 20,
        cache_read_input_tokens: 300,
        cache_creation_input_tokens: 40,
      })}\n`,
    );

    const before = UsageSummarySchema.parse(await rig.rpc.call("usage.summary", { range: "all" }));
    expect(before.totals.totalTokens).toBe(0);
    expect(before.scan.lastFinishedAt).toBeNull();

    const scan = await rig.rpc.call("usage.rescan", {});
    expect(scan.running).toBe(false);
    expect(scan.lastFinishedAt).not.toBeNull();

    const after: UsageSummary = UsageSummarySchema.parse(
      await rig.rpc.call("usage.summary", { range: "all" }),
    );
    expect(after.totals).toMatchObject({
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 300,
      cacheWriteTokens: 40,
      totalTokens: 370,
    });
    expect(after.bySource.find((entry) => entry.source === "claude_code")?.sessions).toBe(1);
    expect(after.scan.lastFinishedAt).toBe(scan.lastFinishedAt);
  });
});

describe("backends through createChorusApp", () => {
  it("saves, lists, reveals to the host only, switches and removes, with no token outside a reveal", async () => {
    const rig = await startRig();
    const results: unknown[] = [];

    const overview = await rig.rpc.call("backends.list", {});
    results.push(overview);
    expect(overview.clis.map((cli) => cli.cli)).toEqual(["claude", "codex", "opencode", "qwen"]);

    const saved = await rig.rpc.call("backends.save", {
      cli: "claude",
      draft: {
        name: "Gateway",
        baseUrl: "https://gateway.example.test",
        modelName: "example-model",
        authToken: BACKEND_TOKEN,
        maxContextLength: null,
      },
    });
    results.push(saved);
    expect(saved.hasAuthToken).toBe(true);
    expect(saved.authTokenMasked).not.toBe(BACKEND_TOKEN);

    const listed = await rig.rpc.call("backends.list", {});
    results.push(listed);
    expect(listed.clis.find((cli) => cli.cli === "claude")?.backends.map((b) => b.id)).toEqual([
      saved.id,
    ]);

    const switched = await rig.rpc.call("backends.useEverywhere", {
      cli: "claude",
      backendId: saved.id,
    });
    results.push(switched);
    expect(switched.everywhere).toEqual({ mode: "custom", backendId: saved.id });
    expect(existsSync(join(rig.homeDir, ".claude", "settings.json"))).toBe(true);

    expect(await rig.rpc.call("backends.reveal", { id: saved.id })).toEqual({
      authToken: BACKEND_TOKEN,
    });

    const phone = await pairedDevice(rig);
    await expect(phone.call("backends.reveal", { id: saved.id })).rejects.toThrow(
      "conflict: Only this computer can reveal a backend token",
    );
    results.push(await phone.call("backends.list", {}));

    results.push(await rig.rpc.call("backends.useEverywhere", { cli: "claude", backendId: null }));
    results.push(await rig.rpc.call("backends.remove", { id: saved.id }));
    const afterRemoval = await rig.rpc.call("backends.list", {});
    results.push(afterRemoval);
    expect(afterRemoval.clis.every((cli) => cli.backends.length === 0)).toBe(true);

    expect(JSON.stringify(results)).not.toContain(BACKEND_TOKEN);
  });

  it("opens a tool's own sign-in through the command runner", async () => {
    const rig = await startRig();

    const result = await rig.rpc.call("backends.signIn", { cli: "codex" });

    expect(result).toEqual({
      launched: false,
      message: 'Run "codex login" in your terminal to complete login.',
    });
    expect(rig.runner.signIns).toEqual([{ title: "Codex CLI Login", commandLine: "codex login" }]);
  });

  it("reports a missing Switchboard file instead of reading the real home folder", async () => {
    const rig = await startRig();

    await expect(rig.rpc.call("backends.importSwitchboard", {})).rejects.toThrow("not_found");
  });
});

describe("timers through createChorusApp", () => {
  it("creates, lists and cancels timers, and lists the Orca terminals as targets", async () => {
    const rig = await startRig();

    const { targets } = await rig.rpc.call("timers.targets", {});
    expect(targets.map((target) => target.handle)).toContain("term_orca_1");

    const created = await rig.rpc.call("timers.create", {
      message: "Carry on",
      targets: ["term_orca_1"],
      trigger: { type: "in", delayMs: 3_600_000 },
    });
    expect(created.state).toBe("scheduled");
    expect(created.fireAt).not.toBeNull();

    const listed = await rig.rpc.call("timers.list", {});
    expect(listed.timers.map((timer) => timer.id)).toEqual([created.id]);

    const cancelled = await rig.rpc.call("timers.cancel", { id: created.id });
    expect(cancelled.state).toBe("cancelled");
    expect((await rig.rpc.call("timers.list", {})).timers[0]?.state).toBe("cancelled");

    for (const message of ["one", "two"]) {
      await rig.rpc.call("timers.create", {
        message,
        targets: ["term_orca_1"],
        trigger: { type: "in", delayMs: 3_600_000 },
      });
    }
    expect(await rig.rpc.call("timers.cancelAll", {})).toEqual({ cancelled: 2 });
    expect(rig.consoles.sent).toEqual([]);
  });

  it("sends a message now through the console adapter", async () => {
    const rig = await startRig();

    const sent = await rig.rpc.call("timers.sendNow", {
      message: "Hello terminal",
      targets: ["term_orca_1"],
    });

    expect(sent.state).toBe("sent");
    expect(rig.consoles.sent).toEqual([{ handle: "term_orca_1", message: "Hello terminal" }]);
  });

  it("gives a limit-reset timer its fire time when a fresh quota reading arrives", async () => {
    const rig = await startRig();

    const waiting = await rig.rpc.call("timers.create", {
      message: "The limit is back",
      targets: ["term_orca_1"],
      trigger: { type: "limit_reset", profileId: "claude" },
    });
    expect(waiting.state).toBe("scheduled");
    expect(waiting.fireAt).toBeNull();

    await rig.rpc.call("providers.refreshQuota", { profileId: "claude" });

    const resolved = await waitFor(
      async () => (await rig.rpc.call("timers.list", {})).timers.find((t) => t.id === waiting.id),
      (timer) => timer?.fireAt !== null,
    );
    expect(resolved?.state).toBe("scheduled");
    expect(Date.parse(resolved?.fireAt ?? "")).toBeGreaterThan(Date.now());
  });

  it("fires a due timer once the background work has started the engine", async () => {
    const rig = await startRig({ backgroundWork: true });

    const created = await rig.rpc.call("timers.create", {
      message: "Wake up",
      targets: ["term_orca_1"],
      trigger: { type: "in", delayMs: 1_000 },
    });

    const fired = await waitFor(
      async () => (await rig.rpc.call("timers.list", {})).timers.find((t) => t.id === created.id),
      (timer) => timer?.state === "sent",
    );
    expect(fired?.deliveries).toEqual([{ handle: "term_orca_1", status: "sent", error: null }]);
    expect(rig.consoles.sent).toEqual([{ handle: "term_orca_1", message: "Wake up" }]);
  });
});

describe("councils and the gateway through createChorusApp", () => {
  async function saveGroup(rig: Rig): Promise<void> {
    await rig.rpc.call("preferences.update", { patch: { groups: [GROUP], defaultGroupId: "g1" } });
  }

  it("runs a council on the default group to decided and keeps it", async () => {
    const rig = await startRig();
    await saveGroup(rig);
    expect(existsSync(join(rig.dataDir, "council"))).toBe(true);

    const started = await rig.rpc.call("councils.start", {
      question: "Should the cache survive a restart?",
      format: "quick_poll",
    });
    expect(started.groupId).toBe("g1");

    const decided = await waitFor(
      async () => (await rig.rpc.call("councils.get", { councilId: started.id })).council,
      (council: Council) => council.status === "decided" || council.status === "failed",
    );
    expect(decided.status).toBe("decided");
    expect(decided.answers).toHaveLength(2);
    expect(decided.decision?.block.recommendation).toBe("Persist the cache to disk");

    const { councils } = await rig.rpc.call("councils.list", { limit: 50 });
    expect(councils).toEqual([summarizeCouncil(decided)]);
    // A 0.2.11 page asks for no page and refuses an answer in which one council is not whole.
    const answerFor0211 = z.object({ councils: z.array(CouncilSchema) });
    expect(answerFor0211.parse(await rig.rpc.call("councils.list", {}))).toEqual({
      councils: [decided],
    });
    await expect(rig.rpc.call("councils.get", { councilId: "no-such-council" })).rejects.toThrow(
      "not_found",
    );

    // The runner handed each provider session to the ledger, under the council's id.
    const db = new DatabaseSync(join(rig.dataDir, "chorus.sqlite"), { readOnly: true });
    try {
      const rows = db
        .prepare("SELECT source FROM provider_sessions WHERE thread_id = ? ORDER BY source")
        .all(started.id);
      expect(new Set(rows.map((row) => row["source"]))).toEqual(new Set(["claude_code", "codex"]));
    } finally {
      db.close();
    }
  });

  it("opens every council seat lean, but never without the hooks that can stop a tool", async () => {
    const rig = await startRig();
    await saveGroup(rig);
    const ask = async (): Promise<unknown[]> => {
      rig.opened.length = 0;
      const { id } = await rig.rpc.call("councils.start", { question: "Q?", format: "quick_poll" });
      await waitFor(
        async () => (await rig.rpc.call("councils.get", { councilId: id })).council,
        (council: Council) => council.status === "decided",
      );
      return rig.opened.map((options) => [
        options.lean === true,
        options.keepUserSettings === true,
        options.keepGuardHooks === true,
        options.disableHooks === true,
      ]);
    };

    expect(await ask()).toEqual(Array(3).fill([true, true, true, false]));
    await rig.rpc.call("preferences.update", { patch: { leanTeamAgents: false } });
    expect(await ask()).toEqual(Array(3).fill([false, false, false, false]));
  });

  it("ends a council the last server left unfinished", async () => {
    const council = aCouncil();
    const rig = await startRig({
      backgroundWork: true,
      seed: (dataDir) => {
        const store = openSqliteCouncilStore({ path: join(dataDir, "chorus.sqlite") });
        store.appendEvent(council.id, { type: "council.created", council }, council);
        store.close();
      },
    });

    const { council: after } = await rig.rpc.call("councils.get", { councilId: council.id });

    expect(after).toMatchObject({
      status: "failed",
      error: "The server stopped during this council",
    });
    expect(after.seats.map((seat) => seat.status)).toEqual(["absent", "absent"]);
  });

  it("starts even when a stored council cannot be read", async () => {
    const council = aCouncil();
    const rig = await startRig({
      backgroundWork: true,
      seed: (dataDir) => {
        const path = join(dataDir, "chorus.sqlite");
        const store = openSqliteCouncilStore({ path });
        store.appendEvent(council.id, { type: "council.created", council }, council);
        store.close();
        const db = new DatabaseSync(path);
        db.exec(`UPDATE councils SET state_json = '{}'`);
        db.close();
      },
    });

    expect(await rig.rpc.call("timers.list", {})).toBeDefined();
  });

  it("answers the gateway with 401 without a token and runs a council with one", async () => {
    const rig = await startRig();
    await saveGroup(rig);

    const unauthorised = await fetch(`${rig.baseUrl}/v1/models`);
    expect(unauthorised.status).toBe(401);
    const unauthorisedChat = await fetch(`${rig.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(unauthorisedChat.status).toBe(401);

    const headers = {
      authorization: `Bearer ${SESSION_TOKEN}`,
      "content-type": "application/json",
    };
    const models = (await (await fetch(`${rig.baseUrl}/v1/models`, { headers })).json()) as {
      data: Array<{ id: string }>;
    };
    expect(models.data.map((model) => model.id)).toEqual([
      "uriel/fugu",
      "uriel/council",
      "uriel/quick-poll",
      "uriel/debate",
      "uriel/group/g1",
    ]);

    const chat = await fetch(`${rig.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "uriel/quick-poll",
        uriel_group_id: "g1",
        messages: [{ role: "user", content: "Should the cache survive a restart?" }],
      }),
    });
    expect(chat.status).toBe(200);
    const body = (await chat.json()) as {
      choices: Array<{ message: { content: string }; finish_reason: string }>;
      usage: { total_tokens: number };
    };
    expect(body.choices[0]?.finish_reason).toBe("stop");
    expect(body.choices[0]?.message.content).toContain("Persist the cache to disk");
    // Two voices (60 in, 30 out each) and the chair (90 in, 40 out).
    expect(body.usage.total_tokens).toBe(2 * (60 + 30) + (90 + 40));
  });
});
