import { resolve } from "node:path";
import { ValidationError, type RequestOption } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { PermissionRequestParams } from "@/infrastructure/providers/acp/acpMessages.js";
import {
  CANCELLED_OUTCOME,
  buildApproval,
  isInteractionRequest,
  isReadOnlyToolKind,
  offeredOptions,
  outcomeForDecision,
} from "@/infrastructure/providers/acp/acpPermissions.js";
import { genericToolFacts } from "@/infrastructure/providers/acp/acpToolCalls.js";

const ALLOW = { optionId: "allow", name: "Allow", kind: "allow_once" };
const DENY = { optionId: "deny", name: "Deny", kind: "reject_once" };

function params(
  toolCall: Record<string, unknown>,
  options: PermissionRequestParams["options"] = [ALLOW, DENY],
): PermissionRequestParams {
  return { sessionId: "s", toolCall: { toolCallId: "t1", ...toolCall }, options };
}

const IDS = { requestId: "r1", openedAt: "2026-12-05T20:00:00.000Z" };

function approvalFor(p: PermissionRequestParams) {
  return buildApproval(p, offeredOptions(p), genericToolFacts(p.toolCall), IDS);
}

describe("offeredOptions", () => {
  it("keeps the agent's option ids and kinds and drops kinds Chorus cannot show", () => {
    const options = offeredOptions(
      params({}, [ALLOW, { optionId: "x", name: "X", kind: "mystery" }, DENY]),
    );
    expect(options).toEqual([
      { id: "allow", label: "Allow", kind: "allow_once" },
      { id: "deny", label: "Deny", kind: "reject_once" },
    ]);
  });

  const always = { optionId: "always", name: "Always allow", kind: "allow_always" };

  it("leaves out what outlasts a session whose folder is thrown away", () => {
    const options = offeredOptions(params({}, [ALLOW, always, DENY]), { sessionGrantsOnly: true });
    expect(options.map(({ id }) => id)).toEqual(["allow", "deny"]);
  });

  it("uses the flavor's words for a lasting grant, and the agent's own without them", () => {
    const label = (nameLastingGrant?: (toolCall: { kind?: string }) => string) =>
      offeredOptions(params({ kind: "edit" }, [ALLOW, always]), { nameLastingGrant }).map(
        (option) => option.label,
      );
    expect(label(({ kind }) => `Always allow ${kind} here`)).toEqual([
      "Allow",
      "Always allow edit here",
    ]);
    expect(label()).toEqual(["Allow", "Always allow"]);
  });
});

describe("isInteractionRequest", () => {
  it("spots agy's questions sent through the permission method", () => {
    expect(isInteractionRequest(params({ toolCallId: "interaction_7" }))).toBe(true);
    expect(isInteractionRequest(params({ toolCallId: "toolu_1" }))).toBe(false);
  });
});

describe("isReadOnlyToolKind", () => {
  it("accepts only the kinds that change nothing", () => {
    for (const kind of ["read", "search", "think"]) expect(isReadOnlyToolKind(kind)).toBe(true);
  });

  it("rejects every other kind and a missing one", () => {
    for (const kind of ["edit", "delete", "move", "execute", "fetch", "switch_mode", "other", ""]) {
      expect(isReadOnlyToolKind(kind)).toBe(false);
    }
    expect(isReadOnlyToolKind(undefined)).toBe(false);
  });
});

describe("buildApproval", () => {
  it("describes a shell command with its command line", () => {
    const approval = approvalFor(
      params({ kind: "execute", title: "node --version", rawInput: { command: "node --version" } }),
    );
    expect(approval).toMatchObject({
      kind: "approval",
      id: "r1",
      subject: "command",
      title: "node --version",
      detail: "node --version",
      openedAt: IDS.openedAt,
    });
    expect(approval.options.map((option) => option.id)).toEqual(["allow", "deny"]);
    expect(approval.diff).toBeUndefined();
  });

  it("says where a command runs when that is not the session's folder", () => {
    const session = resolve("/work/ledger");
    const cwdFor = (rawInput: object) => {
      const p = params({ kind: "execute", rawInput: { command: "npm test", ...rawInput } });
      const ids = { ...IDS, sessionCwd: session };
      return buildApproval(p, offeredOptions(p), genericToolFacts(p.toolCall), ids).cwd;
    };
    expect(cwdFor({ cwd: resolve("/other") })).toBe(resolve("/other"));
    expect(cwdFor({ workdir: resolve("/other") })).toBe(resolve("/other"));
    expect(cwdFor({ cwd: session })).toBeUndefined();
    expect(cwdFor({})).toBeUndefined();
  });

  it("describes an edit with its files and a unified diff", () => {
    const approval = approvalFor(
      params({
        kind: "edit",
        title: "File strict.txt",
        locations: [{ path: "C:/lab/agy/strict.txt" }],
        content: [{ type: "diff", path: "C:\\lab\\agy\\strict.txt", newText: "x" }],
      }),
    );
    expect(approval.subject).toBe("file_change");
    expect(approval.detail).toBe("C:\\lab\\agy\\strict.txt");
    expect(approval.diff).toContain("+x");
  });

  it("shows the line an edit changes within the first lines of its diff", () => {
    const lines = Array.from({ length: 5000 }, (_, index) => `line ${index}`);
    const oldText = lines.join("\n");
    lines[4000] = "the new line";
    const newText = lines.join("\n");
    const approval = approvalFor(
      params({ kind: "edit", content: [{ type: "diff", path: "big.ts", oldText, newText }] }),
    );
    const shown = approval.diff?.split("\n").slice(0, 12);
    expect(shown).toContain("-line 4000");
    expect(shown).toContain("+the new line");
  });

  it.each([
    ["switch_mode", "plan_exit"],
    ["read", "tool"],
    ["fetch", "tool"],
    ["think", "other"],
    [undefined, "other"],
  ])("files a %s call under %s", (kind, subject) => {
    const approval = approvalFor(params(kind === undefined ? {} : { kind }));
    expect(approval.subject).toBe(subject);
  });

  it("falls back to the title, then the tool name, for the detail", () => {
    expect(approvalFor(params({ title: "Do thing" })).detail).toBe("Do thing");
    expect(approvalFor(params({ name: "tool_x" })).title).toBe("tool_x");
  });

  it("shows a very long command in full", () => {
    const approval = approvalFor(
      params({ kind: "execute", rawInput: { command: "x".repeat(5000) } }),
    );
    expect(approval.detail).toHaveLength(5000);
  });
});

describe("outcomeForDecision", () => {
  const options: RequestOption[] = [
    { id: "allow", label: "Allow", kind: "allow_once" },
    { id: "always", label: "Always", kind: "allow_always" },
    { id: "deny", label: "Deny", kind: "reject_once" },
  ];

  it("passes an offered option id back unchanged", () => {
    expect(outcomeForDecision({ type: "option", optionId: "always" }, options)).toEqual({
      outcome: "selected",
      optionId: "always",
    });
  });

  it("rejects an option the agent did not offer", () => {
    expect(() => outcomeForDecision({ type: "option", optionId: "other" }, options)).toThrow(
      ValidationError,
    );
  });

  it("turns a decline into the agent's reject option", () => {
    expect(outcomeForDecision({ type: "decline" }, options)).toEqual({
      outcome: "selected",
      optionId: "deny",
    });
    const onlyAlways: RequestOption[] = [{ id: "never", label: "Never", kind: "reject_always" }];
    expect(outcomeForDecision({ type: "decline" }, onlyAlways)).toEqual({
      outcome: "selected",
      optionId: "never",
    });
  });

  it("cancels when a decline has no reject option to pick", () => {
    expect(outcomeForDecision({ type: "decline" }, [options[0] as RequestOption])).toBe(
      CANCELLED_OUTCOME,
    );
  });

  it("refuses question answers on an approval", () => {
    expect(() => outcomeForDecision({ type: "answers", answers: { q: "a" } }, options)).toThrow(
      ValidationError,
    );
  });
});
