import { resolve } from "node:path";

import {
  ProviderError,
  ValidationError,
  type AdapterEvent,
  type OpenSessionOptions,
} from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { genericFlavor } from "@/infrastructure/providers/acp/acpFlavor.js";
import { AcpSession } from "@/infrastructure/providers/acp/acpSession.js";
import { DEFAULT_TIMEOUTS } from "@/infrastructure/providers/acp/acpTimeouts.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import {
  AGY_LIKE_INITIALIZE,
  SCRIPTED_START,
  ScriptedAcpAgent,
  agyLikeConfigOptions,
  type AgentFrame,
} from "@tests/support/scriptedAcpAgent.js";
import { sessionContractViolations } from "@tests/support/sessionContract.js";

const OPTIONS: OpenSessionOptions = {
  cwd: "C:\\lab",
  model: { model: "model-a", effort: "high" },
  mode: "auto",
};
const MAPPING = { level: null, sessionModes: null };
const READ_ONLY_MAPPING = { level: "read-only", sessionModes: ["plan"], readOnly: true };
const PROFILE = {
  id: "acp-main",
  kind: "acp",
  label: "Scripted",
  binaryPath: "C:\\a.exe",
  enabled: true,
  lean: false,
  maxConcurrentSessions: 1,
} as const;

interface Script {
  /** Methods whose answer the test sends itself, through `release`. */
  hold: Set<string>;
  rejectSetConfig: boolean;
  promptStopReason: string | null;
  exitAfterNew?: { code: number; stderr: string };
}

interface Rig {
  agent: ScriptedAcpAgent;
  session: AcpSession;
  script: Script;
  events: AdapterEvent[];
  held: AgentFrame[];
  release: (frame: AgentFrame | undefined) => void;
}

const sessions: AcpSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close();
});

function rig(overrides: Partial<Script> = {}): Rig {
  const script: Script = {
    hold: new Set(),
    rejectSetConfig: false,
    promptStopReason: "end_turn",
    ...overrides,
  };
  const state = { ...SCRIPTED_START };
  const held: AgentFrame[] = [];

  const answer = (frame: AgentFrame, agent: ScriptedAcpAgent): void => {
    switch (frame.method) {
      case "initialize":
        agent.reply(frame.id, AGY_LIKE_INITIALIZE);
        break;
      case "session/new":
        agent.reply(frame.id, {
          sessionId: "native-1",
          configOptions: agyLikeConfigOptions(state),
        });
        if (script.exitAfterNew !== undefined) {
          agent.stderr = script.exitAfterNew.stderr;
          agent.finish(script.exitAfterNew.code);
        }
        break;
      case "session/set_config_option": {
        if (script.rejectSetConfig) {
          agent.fail(frame.id, -32602, "Unknown model ID: model-b");
          break;
        }
        const { configId, value } = frame.params as { configId: string; value: string };
        const slot = configId === "thought_level" ? "effort" : (configId as "model" | "mode");
        state[slot] = value;
        agent.reply(frame.id, { configOptions: agyLikeConfigOptions(state) });
        break;
      }
      case "session/prompt":
        if (script.promptStopReason !== null) {
          agent.reply(frame.id, { stopReason: script.promptStopReason });
        }
        break;
    }
  };

  const agent = new ScriptedAcpAgent((frame, self) => {
    if (frame.method === undefined) return;
    if (script.hold.has(frame.method)) held.push(frame);
    else answer(frame, self);
  });
  const session = new AcpSession({
    profile: { ...PROFILE },
    deps: depsStub(),
    flavor: genericFlavor,
    proc: agent,
    timeouts: { ...DEFAULT_TIMEOUTS, requestMs: 5000 },
  });
  sessions.push(session);
  const events: AdapterEvent[] = [];
  void (async () => {
    for await (const event of session.events) events.push(event);
  })();
  return {
    agent,
    session,
    script,
    events,
    held,
    release: (frame) => {
      if (frame !== undefined) answer(frame, agent);
    },
  };
}

async function started(overrides: Partial<Script> = {}): Promise<Rig> {
  const test = rig(overrides);
  await test.session.start(OPTIONS, MAPPING);
  return test;
}

const turnInput = { text: "hello", attachments: [] };

function terminals(events: AdapterEvent[]) {
  return events.filter((event) => event.type === "turn.terminal");
}

describe("AcpSession.start", () => {
  it("hands out a ready session once the handshake is done", async () => {
    const { session, events } = await started();
    expect(session.nativeSessionId()).toBe("native-1");
    await vi.waitFor(() =>
      expect(events.map((event) => event.type === "session.updated" && event.status)).toEqual([
        "starting",
        "ready",
      ]),
    );
  });

  it("does not hand out a session that was aborted while session/new was in flight", async () => {
    const { agent, session, held, release, events } = rig({ hold: new Set(["session/new"]) });
    agent.holdTermination();
    const starting = session.start(OPTIONS, MAPPING);
    const outcome = starting.catch((error: unknown) => error);
    await vi.waitFor(() => expect(held).toHaveLength(1));

    const aborting = session.abort();
    release(held[0]);
    const failure = await outcome;
    agent.finishTermination();
    await aborting;

    expect(failure).toBeInstanceOf(ProviderError);
    expect((failure as ProviderError).failure.message).toMatch(/aborted/);
    expect(
      events.some((event) => event.type === "session.updated" && event.status === "ready"),
    ).toBe(false);
  });

  it("rejects with a transport error and stderr tail when the agent exits right after session/new", async () => {
    const { session, events } = rig({
      exitAfterNew: { code: 5, stderr: "fatal: died after new api_key=sk-abcdef0123456789abcdef" },
    });
    const failure = await session.start(OPTIONS, MAPPING).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ProviderError);
    const { failure: detail } = failure as ProviderError;
    expect(detail.class).toBe("transport_error");
    expect(detail.message).toContain("exit code 5");
    expect(detail.message).toContain("api_key=[redacted]");
    expect(detail.message).not.toContain("sk-abcdef");
    expect(
      events.some((event) => event.type === "session.updated" && event.status === "ready"),
    ).toBe(false);
  });
});

describe("AcpSession approvals", () => {
  async function askedWith(options: Partial<OpenSessionOptions>, cwd: string) {
    const { agent, session, events } = rig({ promptStopReason: null });
    await session.start({ ...OPTIONS, ...options }, MAPPING);
    await session.startTurn(turnInput);
    agent.ask("perm-1", "session/request_permission", {
      sessionId: "native-1",
      toolCall: { toolCallId: "t1", kind: "execute", rawInput: { command: "npm test", cwd } },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "always", name: "Always allow", kind: "allow_always" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    return vi.waitFor(() => {
      const opened = events.find((event) => event.type === "request.opened");
      if (opened?.request.kind !== "approval") throw new Error("nothing was asked");
      return opened.request;
    });
  }

  it("offers no lasting grant in a folder that is thrown away", async () => {
    const optionsOf = async (options: Partial<OpenSessionOptions>) =>
      (await askedWith(options, "C:\\lab")).options.map(({ id }) => id);
    expect(await optionsOf({ sessionGrantsOnly: true })).toEqual(["allow", "deny"]);
    expect(await optionsOf({})).toEqual(["allow", "always", "deny"]);
  });

  it("names the folder of a command only when it is not the session's own", async () => {
    const cwd = resolve("/lab");
    expect((await askedWith({ cwd }, "../other")).cwd).toBe(resolve("/other"));
    expect(await askedWith({ cwd }, cwd)).not.toHaveProperty("cwd");
  });
});

describe("AcpSession tool calls", () => {
  it("shows a path inside the session's folder relative to it", async () => {
    const { agent, session, events } = await started({ promptStopReason: null });
    await session.startTurn(turnInput);
    agent.notify("session/update", {
      sessionId: "native-1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "read",
        kind: "read",
        rawInput: { path: "C:\\lab\\src\\a.ts" },
      },
    });
    await vi.waitFor(() =>
      expect(events.find((event) => event.type === "item.updated")).toMatchObject({
        item: { id: "t1", type: "tool_call", title: "src\\a.ts" },
      }),
    );
  });
});

describe("AcpSession.interrupt", () => {
  it("stops a turn that is still being prepared, without sending the prompt", async () => {
    const test = await started();
    const { agent, session, script, held, release, events } = test;
    script.hold.add("session/set_config_option");

    const switching = session.setModel({ model: "model-b" });
    await vi.waitFor(() => expect(held).toHaveLength(1));
    const starting = session.startTurn(turnInput);
    await session.interrupt();
    script.hold.clear();
    release(held[0]);
    await Promise.all([switching, starting]);

    expect(agent.requests("session/prompt")).toHaveLength(0);
    await vi.waitFor(() => expect(terminals(events)).toHaveLength(1));
    expect(terminals(events)[0]).toMatchObject({ status: "interrupted", sessionReusable: true });

    await session.startTurn(turnInput);
    await vi.waitFor(() => expect(terminals(events)).toHaveLength(2));
    expect(terminals(events)[1]).toMatchObject({ status: "completed" });
    expect(agent.requests("session/prompt")).toHaveLength(1);
    expect(sessionContractViolations(events, { turns: 2 })).toEqual([]);
  });

  it("does nothing when no turn is running or starting", async () => {
    const { session, events } = await started();
    await session.interrupt();
    expect(terminals(events)).toEqual([]);
  });

  it("answers a permission request that arrives after the interrupt as cancelled", async () => {
    const { agent, session, events } = await started({ promptStopReason: null });
    await session.startTurn(turnInput);
    await session.interrupt();
    agent.ask("perm-1", "session/request_permission", {
      sessionId: "native-1",
      toolCall: { toolCallId: "t1", kind: "execute", rawInput: { command: "ls" } },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    await vi.waitFor(() => expect(agent.sent.some((frame) => frame.id === "perm-1")).toBe(true));

    expect(agent.sent.find((frame) => frame.id === "perm-1")).toMatchObject({
      result: { outcome: { outcome: "cancelled" } },
    });
    expect(events.some((event) => event.type === "request.opened")).toBe(false);

    const prompt = agent.requests("session/prompt")[0];
    agent.reply(prompt?.id, { stopReason: "cancelled" });
    await vi.waitFor(() => expect(terminals(events)).toHaveLength(1));
    expect(terminals(events)[0]).toMatchObject({ status: "interrupted", sessionReusable: true });
    expect(sessionContractViolations(events, { turns: 1 })).toEqual([]);
  });
});

describe("AcpSession model changes", () => {
  it("reports a refusal from the agent as a ProviderError and stays usable", async () => {
    const { agent, session, script, events } = await started();
    script.rejectSetConfig = true;
    const failure = await session.setModel({ model: "model-b" }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ProviderError);
    expect((failure as ProviderError).failure.message).toMatch(
      /^session\/set_config_option failed: Unknown model ID/,
    );

    script.rejectSetConfig = false;
    await session.startTurn(turnInput);
    await vi.waitFor(() => expect(terminals(events)).toHaveLength(1));
    expect(terminals(events)[0]).toMatchObject({ status: "completed" });
    expect(agent.requests("session/set_config_option")).toHaveLength(1);
  });

  it("reports a refusal that surfaces when the next turn starts as a ProviderError", async () => {
    const { agent, session, script, events } = await started({ promptStopReason: null });
    await session.startTurn(turnInput);
    await session.setModel({ model: "model-b" });
    expect(agent.requests("session/set_config_option")).toHaveLength(0);
    agent.reply(agent.requests("session/prompt")[0]?.id, { stopReason: "end_turn" });
    await vi.waitFor(() => expect(terminals(events)).toHaveLength(1));

    script.rejectSetConfig = true;
    const failure = await session.startTurn(turnInput).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProviderError);
    expect(agent.requests("session/prompt")).toHaveLength(1);

    script.rejectSetConfig = false;
    script.promptStopReason = "end_turn";
    await session.startTurn(turnInput);
    await vi.waitFor(() => expect(terminals(events)).toHaveLength(2));
    expect(agent.requests("session/prompt")).toHaveLength(2);
    expect(agent.requests("session/set_config_option")).toHaveLength(1);
  });

  it("refuses a model the agent does not offer, even mid-turn, and the next turn is unaffected", async () => {
    const { agent, session, script, events } = await started({ promptStopReason: null });
    await session.startTurn(turnInput);
    await expect(session.setModel({ model: "typo" })).rejects.toThrow(ValidationError);

    script.promptStopReason = "end_turn";
    agent.reply(agent.requests("session/prompt")[0]?.id, { stopReason: "end_turn" });
    await vi.waitFor(() => expect(terminals(events)).toHaveLength(1));
    await session.startTurn(turnInput);
    await vi.waitFor(() => expect(terminals(events)).toHaveLength(2));
    expect(terminals(events)[1]).toMatchObject({ status: "completed" });
    expect(agent.requests("session/set_config_option")).toHaveLength(0);
  });
});

describe("AcpSession read-only mapping", () => {
  const offered = [
    { optionId: "allow", name: "Allow", kind: "allow_once" },
    { optionId: "deny", name: "Deny", kind: "reject_once" },
  ];

  async function readOnlyTurn() {
    const test = rig({ promptStopReason: null });
    await test.session.start(OPTIONS, READ_ONLY_MAPPING);
    await test.session.startTurn(turnInput);
    return test;
  }

  it("selects the plan session mode and declines an edit the agent asks about", async () => {
    const { agent, events } = await readOnlyTurn();
    expect(agent.requests("session/set_config_option")).toMatchObject([
      { params: { configId: "mode", value: "plan" } },
    ]);
    agent.ask("perm-1", "session/request_permission", {
      sessionId: "native-1",
      toolCall: { toolCallId: "t1", kind: "edit", rawInput: { path: "pwned.txt" } },
      options: offered,
    });
    await vi.waitFor(() => expect(agent.sent.some((frame) => frame.id === "perm-1")).toBe(true));
    expect(agent.sent.find((frame) => frame.id === "perm-1")).toMatchObject({
      result: { outcome: { outcome: "selected", optionId: "deny" } },
    });
    expect(events.some((event) => event.type === "request.opened")).toBe(false);
  });

  it("still puts a read the agent asks about in front of the user", async () => {
    const { agent, events } = await readOnlyTurn();
    agent.ask("perm-2", "session/request_permission", {
      sessionId: "native-1",
      toolCall: { toolCallId: "t2", kind: "read", rawInput: { path: "notes.txt" } },
      options: offered,
    });
    await vi.waitFor(() =>
      expect(events.some((event) => event.type === "request.opened")).toBe(true),
    );
    expect(agent.sent.some((frame) => frame.id === "perm-2")).toBe(false);
  });

  it("asks about an edit in a mapping that is not read-only", async () => {
    const test = rig({ promptStopReason: null });
    await test.session.start(OPTIONS, MAPPING);
    await test.session.startTurn(turnInput);
    test.agent.ask("perm-3", "session/request_permission", {
      sessionId: "native-1",
      toolCall: { toolCallId: "t3", kind: "edit", rawInput: { path: "a.txt" } },
      options: offered,
    });
    await vi.waitFor(() =>
      expect(test.events.some((event) => event.type === "request.opened")).toBe(true),
    );
  });
});
