import { resolve } from "node:path";
import type { TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { mapRequest, unsupportedRequest } from "./codexRequests.js";

const envelope = { id: "approval-1", openedAt: "2026-12-05T15:00:00.000Z" };

describe("Codex request mapping", () => {
  it("passes compound policy decisions back unchanged and uses cancel when decline is absent", () => {
    const rule = {
      acceptWithExecpolicyAmendment: { execpolicy_amendment: ["pwsh", "-Command", "echo okay"] },
    };
    const mapping = mapRequest(
      "item/commandExecution/requestApproval",
      { availableDecisions: ["accept", rule, "futureChoice", "cancel"], command: "echo okay" },
      envelope,
    );
    expect(mapping?.request).toMatchObject({
      kind: "approval",
      options: [
        { id: "accept", kind: "allow_once" },
        { kind: "allow_always" },
        { id: "cancel", kind: "reject_once" },
      ],
    });
    if (mapping?.request.kind !== "approval") throw new Error("Expected a command approval");
    expect(mapping.reply({ type: "option", optionId: mapping.request.options[1]!.id })).toEqual({
      decision: rule,
    });
    expect(mapping.reply({ type: "decline" })).toEqual({ decision: "cancel" });
  });

  it("says where a command runs, why, and that it leaves the sandbox", () => {
    const cwd = resolve("/work/ledger");
    const params = {
      command: "Remove-Item -Recurse -Force .\\*",
      cwd: resolve("/owners-other-folder"),
      reason: "Delete everything in the other folder, outside the sandbox?",
    };
    const requestFor = (extra: object) =>
      mapRequest("item/commandExecution/requestApproval", { ...params, ...extra }, envelope, {
        cwd,
      })?.request;
    expect(requestFor({})).toMatchObject({
      title: "Run command",
      detail: params.command,
      cwd: params.cwd,
      reason: params.reason,
      leavesSandbox: true,
    });
    const plain = requestFor({ cwd, reason: null });
    for (const field of ["cwd", "reason", "leavesSandbox"]) expect(plain).not.toHaveProperty(field);
    const network = { networkApprovalContext: { host: "example.com", protocol: "https" } };
    expect(requestFor(network)).not.toHaveProperty("leavesSandbox");
  });

  it("does not let a command without a reason pass for one that stays in the sandbox", () => {
    const titleOf = (extra: object) =>
      mapRequest(
        "item/commandExecution/requestApproval",
        { command: "npm run deploy", ...extra },
        envelope,
      )?.request.title;
    expect(titleOf({})).toBe("Run command (may leave the sandbox)");
    expect(titleOf({ reason: "" })).toBe("Run command (may leave the sandbox)");
    const network = { networkApprovalContext: { host: "example.com", protocol: "https" } };
    expect(titleOf(network)).toBe("Run command");
  });

  it("gives the reason of a file change beside its files, once", () => {
    const item = {
      id: "i",
      type: "file_change",
      status: "running",
      changes: [{ path: "a.txt", kind: "modify" }],
    } as TurnItem;
    const requestFor = (context: { item?: TurnItem }) =>
      mapRequest("item/fileChange/requestApproval", { reason: "Extra access" }, envelope, context)
        ?.request;
    expect(requestFor({ item })).toMatchObject({ detail: "a.txt", reason: "Extra access" });
    expect(requestFor({})).toMatchObject({ detail: "Extra access" });
    expect(requestFor({})).not.toHaveProperty("reason");
  });

  const lasting = {
    command: "npm test",
    availableDecisions: [
      "accept",
      "acceptForSession",
      { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["npm"] } },
      {
        applyNetworkPolicyAmendment: {
          network_policy_amendment: { host: "example.com", action: "allow" },
        },
      },
      {
        applyNetworkPolicyAmendment: {
          network_policy_amendment: { host: "example.com", action: "deny" },
        },
      },
      "cancel",
    ],
  };

  it("names what a lasting approval covers, which can be more than the command", () => {
    const mapping = mapRequest("item/commandExecution/requestApproval", lasting, envelope);
    expect(mapping?.request).toMatchObject({
      detail: "npm test",
      options: [
        { label: "Allow once" },
        { label: "Allow for this session" },
        {
          label: "Always allow commands that start with `npm`, in every project",
          kind: "allow_always",
        },
        { label: "Always allow access to example.com, in every project", kind: "allow_always" },
        { label: "Always deny access to example.com, in every project", kind: "reject_always" },
        { label: "Cancel" },
      ],
    });
  });

  it("shows a pattern as one short line, with the words that hold a space in quotes", () => {
    const label = (words: string[]): string | undefined => {
      const decision = { acceptWithExecpolicyAmendment: { execpolicy_amendment: words } };
      const request = mapRequest(
        "item/commandExecution/requestApproval",
        { command: "x", availableDecisions: [decision] },
        envelope,
      )?.request;
      return request?.kind === "approval" ? request.options[0]?.label : undefined;
    };
    expect(label(["git", "commit", "-m", "two\nwords\u202e"])).toBe(
      'Always allow commands that start with `git commit -m "two words�"`, in every project',
    );
    expect(label(["node", "-e", "x".repeat(300)])?.length).toBeLessThan(160);
  });

  it("offers no lasting grant in a session whose grants end with it", () => {
    const mapping = mapRequest("item/commandExecution/requestApproval", lasting, envelope, {
      sessionGrantsOnly: true,
    });
    if (mapping?.request.kind !== "approval") throw new Error("Expected a command approval");
    expect(mapping.request.options.map(({ id }) => id)).toEqual([
      "accept",
      "acceptForSession",
      "network-policy-4",
      "cancel",
    ]);
    expect(() => mapping.reply({ type: "option", optionId: "exec-policy-2" })).toThrow(
      "did not offer",
    );
  });

  it.each([
    [
      "bash -lc 'rg -l TODO src | xargs rm -rf'",
      ["rg -l TODO src"],
      "rg -l TODO src | xargs rm -rf",
    ],
    [
      "bash -lc 'cat notes.txt | tee /etc/hosts'",
      ["cat notes.txt"],
      "cat notes.txt | tee /etc/hosts",
    ],
    ["bash -lc 'cd /etc && cat hosts'", ["cat hosts"], "cd /etc && cat hosts"],
    ["bash -lc 'cat a' extra", ["cat a"], "bash -lc 'cat a' extra"],
  ])("shows all of %s, not Codex's short version", (command, actions, detail) => {
    const mapping = mapRequest(
      "item/commandExecution/requestApproval",
      { command, commandActions: actions.map((action) => ({ type: "read", command: action })) },
      envelope,
    );
    expect(mapping?.request).toMatchObject({ subject: "command", detail });
  });

  it.each([
    [{ command: "/bin/bash -lc 'rg \"a|b\" src'" }, "posix"],
    [{ command: "powershell.exe -Command 'git status'" }, "powershell"],
    [{ command: "git status" }, undefined],
    [{ command: null, commandActions: [{ type: "read", command: "cat a" }] }, undefined],
  ])("names the shell only when the command says it: %j", (params, shell) => {
    const mapping = mapRequest("item/commandExecution/requestApproval", params, envelope);
    const request = mapping?.request;
    expect(request?.kind === "approval" ? request.shell : null).toBe(shell);
  });

  it.each([
    [
      { command: null, commandActions: [{ type: "read", command: "cat a" }], reason: "Look" },
      "cat a",
    ],
    [{ command: "ls", commandActions: null, reason: "Look" }, "ls"],
  ])("shows the best text Codex sends for an approval: %j", (params, detail) => {
    const mapping = mapRequest("item/commandExecution/requestApproval", params, envelope);
    expect(mapping?.request).toMatchObject({ subject: "command", detail });
  });

  it.each([
    [{ command: null, commandActions: null, reason: "Reach example.com" }, "Reach example.com"],
    [{ command: null, commandActions: [], reason: "Reach example.com" }, "Reach example.com"],
    [{ command: "", commandActions: [], reason: "Reach example.com" }, "Reach example.com"],
    [{ command: null, commandActions: [], reason: null }, "Codex command"],
  ])("does not pass other text off as a command: %j", (params, detail) => {
    const mapping = mapRequest("item/commandExecution/requestApproval", params, envelope);
    expect(mapping?.request).toMatchObject({ subject: "other", detail });
  });

  it("declines a permissions request with an empty grant and turn scope", () => {
    const mapping = mapRequest(
      "item/permissions/requestApproval",
      { permissions: { network: { enabled: true }, fileSystem: null } },
      envelope,
    );
    expect(mapping?.reply({ type: "decline" })).toEqual({ permissions: {}, scope: "turn" });
  });

  it("rejects secret questions and emits a notice for unsupported credential methods", () => {
    const reason = unsupportedRequest("account/chatgptAuthTokens/refresh");
    expect(reason).toMatchObject({
      notice: true,
      message: expect.stringContaining("does not handle credentials"),
    });
    expect(() =>
      mapRequest(
        "item/tool/requestUserInput",
        { questions: [{ id: "key", question: "Type a key", isSecret: true }] },
        envelope,
      ),
    ).toThrow(reason.message);
    expect(unsupportedRequest("mcpServer/elicitation/request").notice).toBe(true);
    expect(unsupportedRequest("item/tool/call").notice).toBe(false);
  });

  it("rejects answers keyed to a question Codex did not ask", () => {
    const mapping = mapRequest(
      "item/tool/requestUserInput",
      { questions: [{ id: "known", question: "Type a color", isOther: true, options: null }] },
      envelope,
    );
    expect(mapping?.request).toMatchObject({
      kind: "question",
      questions: [{ id: "known", allowFreeText: true, multiSelect: false, choices: [] }],
    });
    expect(() => mapping?.reply({ type: "answers", answers: { unknown: "Blue" } })).toThrow(
      "Unknown Codex question",
    );
    expect(mapping?.reply({ type: "decline" })).toEqual({ answers: {} });
  });
});
