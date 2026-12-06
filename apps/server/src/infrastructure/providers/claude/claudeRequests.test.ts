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
