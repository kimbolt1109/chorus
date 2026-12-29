import type { RuntimeRequest } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import { ClaudeRequests, toolDecision, toolRequest } from "./claudeRequests.js";

const OPENED_AT = "2026-12-06T00:00:00.000Z";
const PLAN = { tool_name: "ExitPlanMode", input: { plan: "A plan" }, tool_use_id: "plan-1" };

describe("Claude request mapping", () => {
  it("offers always-allow only when the tool request carries permission suggestions", () => {
    const request = toolRequest(PLAN, "request-1", OPENED_AT);
    if (request === undefined) throw new Error("Expected a tool request");
    expect(request.request).toMatchObject({
      subject: "plan_exit",
      options: [{ id: "allow_once" }, { id: "reject_once" }],
    });
    expect(() => toolDecision(request, { type: "option", optionId: "allow_always" })).toThrow(
      "Invalid Claude request decision",
    );
    expect(toolDecision(request, { type: "decline" })).toMatchObject({
      behavior: "deny",
      toolUseID: "plan-1",
    });
    expect(toolRequest({ ...PLAN, tool_name: "AskUserQuestion" }, "bad", "")).toBeUndefined();
  });

  it("keeps an always-allow to the session when the folder is thrown away", () => {
    const send = vi.fn();
    const emit = vi.fn();
    const requests = new ClaudeRequests(send, emit, () => OPENED_AT, { sessionGrantsOnly: true });
    const rules = [{ toolName: "Bash", ruleContent: "npm test:*" }];
    requests.open(
      {
        request_id: "request-1",
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "npm test" },
          tool_use_id: "tool-1",
          permission_suggestions: [
            { type: "addRules", behavior: "allow", rules, destination: "localSettings" },
          ],
        },
      },
      true,
    );
    expect(emit.mock.calls[0]?.[0]).toMatchObject({
      request: {
        options: [{}, { label: "Allow Bash(npm test:*) for this session" }, {}],
      },
    });
    requests.respond("request-1", { type: "option", optionId: "allow_always" });
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      response: { response: { updatedPermissions: [{ destination: "session", rules }] } },
    });
  });

  it.each([
    ["localSettings", "Always allow Bash(npm test:*) in this project"],
    ["projectSettings", "Always allow Bash(npm test:*) in this project, for everyone who uses it"],
    ["userSettings", "Always allow Bash(npm test:*) in every project"],
    ["session", "Allow Bash(npm test:*) for this session"],
  ])(
    "says where a rule in %s counts, and keeps it to a session on demand",
    (destination, label) => {
      const rules = [{ toolName: "Bash", ruleContent: "npm test:*" }];
      const frame = {
        request_id: "request-1",
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "npm test" },
          tool_use_id: "tool-1",
          permission_suggestions: [{ type: "addRules", behavior: "allow", rules, destination }],
        },
      };
      const optionsOf = (sessionGrantsOnly: boolean) => {
        const emit = vi.fn();
        const requests = new ClaudeRequests(vi.fn(), emit, () => OPENED_AT, { sessionGrantsOnly });
        requests.open(frame, true);
        return emit.mock.calls[0]?.[0].request.options[1];
      };
      expect(optionsOf(false)).toMatchObject({ label });
      expect(optionsOf(true)).toMatchObject({ label: "Allow Bash(npm test:*) for this session" });
    },
  );

  it("ignores duplicate frames for answered and cancelled request ids", () => {
    const send = vi.fn();
    const emit = vi.fn();
    const requests = new ClaudeRequests(send, emit, () => OPENED_AT);
    const frame = { request_id: "request-1", request: { subtype: "can_use_tool", ...PLAN } };
    const other = { ...frame, request_id: "request-2" };
    expect(requests.open(frame, true)).toBe(true);
    expect(requests.open(frame, true)).toBe(true);
    requests.respond("request-1", { type: "option", optionId: "allow_once" });
    expect(requests.open(frame, true)).toBe(true);
    expect(requests.open(other, true)).toBe(true);
    requests.cancel("request-2");
    expect(requests.open(other, true)).toBe(true);
    requests.cancelAll();
    expect(send).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls.map(([event]) => event.type)).toEqual([
      "request.opened",
      "request.resolved",
      "request.opened",
      "request.resolved",
    ]);
  });

  it("keeps what an agent asks when the main agent's requests end with its turn", () => {
    const emit = vi.fn();
    const requests = new ClaudeRequests(vi.fn(), emit, () => OPENED_AT);
    const request = { subtype: "can_use_tool", ...PLAN };
    requests.open({ request_id: "main", request }, true);
    requests.open({ request_id: "agent", request: { ...request, agent_id: "task-1" } }, true);

    requests.cancelAllButAgents();

    expect(emit).toHaveBeenLastCalledWith({
      type: "request.resolved",
      requestId: "main",
      outcome: "cancelled",
    });
    expect(() => requests.respond("main", { type: "decline" })).toThrow("no longer answerable");
    expect(requests.respond("agent", { type: "decline" })).toBe("plan-1");
  });

  it("shows what an Edit changes", () => {
    const input = { file_path: "a.ts", old_string: "x", new_string: "y" };
    const request = toolRequest(
      { tool_name: "Edit", tool_use_id: "t", input },
      "r",
      OPENED_AT,
    )?.request;
    expect(request).toMatchObject({ detail: "a.ts", diff: expect.stringContaining("+y") });
  });

  it("asks about a Write once it is known what it replaces, unless it was cancelled by then", async () => {
    const emit = vi.fn();
    const writeDiff = vi.fn(async (path: string, content: string) => `${path}: ${content}`);
    const requests = new ClaudeRequests(vi.fn(), emit, () => OPENED_AT, { writeDiff });
    const input = { file_path: "ci.yml", content: "run" };
    const request = { subtype: "can_use_tool", tool_name: "Write", tool_use_id: "t", input };
    requests.open({ request_id: "gone", request }, true);
    requests.open({ request_id: "kept", request }, true);
    requests.cancel("gone");
    await vi.waitFor(() => expect(emit).toHaveBeenCalled());
    requests.cancelAll();
    expect(emit.mock.calls.map(([event]) => event)).toEqual([
      {
        type: "request.opened",
        request: expect.objectContaining({ id: "kept", diff: "ci.yml: run" }),
      },
      { type: "request.resolved", requestId: "kept", outcome: "cancelled" },
    ]);
  });

  it("describes directory changes alongside the rule being approved", () => {
    const suggestions = [
      {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "x" }],
        behavior: "allow",
        destination: "localSettings",
      },
      { type: "addDirectories", directories: ["D"], destination: "session" },
      { type: "removeDirectories", directories: ["E", "F"], destination: "session" },
    ];
    const request = toolRequest(
      {
        tool_name: "Bash",
        tool_use_id: "bash",
        input: { command: "x" },
        permission_suggestions: suggestions,
      },
      "request-1",
      OPENED_AT,
    );
    if (request === undefined) throw new Error("Expected a tool request");
    expect(request.request).toMatchObject({
      options: expect.arrayContaining([
        {
          id: "allow_always",
          kind: "allow_always",
          label:
            "Always allow Bash(x) in this project and add directory D and remove directories E, F",
        },
      ]),
    });
    expect(toolDecision(request, { type: "option", optionId: "allow_always" })).toMatchObject({
      updatedPermissions: suggestions,
    });
  });

  it("displays the full permission update for unfamiliar suggestions", () => {
    const suggestion = { type: "futureUpdate", scope: "project", value: "example" };
    const request = toolRequest({ ...PLAN, permission_suggestions: [suggestion] }, "r", OPENED_AT);
    expect(request?.request).toMatchObject({
      options: expect.arrayContaining([
        {
          id: "allow_always",
          kind: "allow_always",
          label: "Apply permission update " + JSON.stringify(suggestion),
        },
      ]),
    });
  });

  it.each([
    ["Bash", { command: "ls" }, "posix"],
    ["PowerShell", { command: "ls" }, "powershell"],
    ["Write", { file_path: "a.txt" }, undefined],
  ])("says which shell reads the command of a %s call", (tool_name, input, shell) => {
    const mapped = toolRequest({ tool_name, tool_use_id: "t", input }, "request-1", OPENED_AT);
    const request = mapped?.request;
    expect(request?.kind === "approval" ? request.shell : null).toBe(shell);
  });

  // The fields as Claude Code 2.1 sends them, apart from the reasons.
  it.each([
    [
      { dangerouslyDisableSandbox: true },
      { decision_reason: "Run outside of the sandbox" },
      { leavesSandbox: true, reason: "Run outside of the sandbox" },
    ],
    [
      { dangerouslyDisableSandbox: false },
      { decision_reason: "This command requires approval" },
      {},
    ],
    [{}, { blocked_path: "C:/other/b.txt" }, { reason: "It reaches C:/other/b.txt" }],
    [
      {},
      { decision_reason: "Path is outside allowed working directories", blocked_path: "C:/other" },
      { reason: "Path is outside allowed working directories. It reaches C:/other" },
    ],
    [
      {},
      { decision_reason: "It would touch C:/other", blocked_path: "C:/other" },
      { reason: "It would touch C:/other" },
    ],
    [{ dangerouslyDisableSandbox: "yes" }, { decision_reason: 7, blocked_path: null }, {}],
  ])(
    "says why Claude asks and whether the command leaves its sandbox: %j %j",
    (input, frame, says) => {
      const tool = {
        tool_name: "Bash",
        tool_use_id: "t",
        input: { command: "npm install", ...input },
      };
      const { cwd, reason, leavesSandbox } = toolRequest({ ...tool, ...frame }, "r", OPENED_AT)
        ?.request as Extract<RuntimeRequest, { kind: "approval" }>;
      expect({ cwd, reason, leavesSandbox }).toEqual({ cwd: undefined, ...says });
    },
  );

  it("asks about a PowerShell command as a command", () => {
    const command = "git push --force origin main";
    const request = toolRequest(
      { tool_name: "PowerShell", tool_use_id: "shell", input: { command, timeout: 1000 } },
      "request-1",
      OPENED_AT,
    );
    expect(request?.request).toMatchObject({ subject: "command", detail: command });
  });

  it("preserves the approval title and full command shown to the user", () => {
    const command = "echo 'interface Login { password: string; }'";
    const title = "Show password: string.";
    const request = toolRequest(
      {
        tool_name: "Bash",
        tool_use_id: "bash",
        display_name: title,
        input: { command },
      },
      "request-1",
      OPENED_AT,
    );
    expect(request?.request).toMatchObject({ title, detail: command });
  });
});
