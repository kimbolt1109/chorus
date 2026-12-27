import {
  ValidationError,
  type RequestDecision,
  type RequestOption,
  type RuntimeRequest,
} from "@chorus/core";

import type {
  PermissionRequestParams,
  ToolCallRecord,
} from "@/infrastructure/providers/acp/acpMessages.js";
import {
  diffEntries,
  locationPaths,
  type ToolCallFacts,
} from "@/infrastructure/providers/acp/acpToolCalls.js";
import { approvalContext } from "@/infrastructure/providers/approvalContext.js";
import { textChangeDiff } from "@/infrastructure/providers/textChangeDiff.js";
import { valueText } from "@/infrastructure/providers/toolResults.js";

export type ApprovalRequest = Extract<RuntimeRequest, { kind: "approval" }>;

/** The answer sent back to the agent's session/request_permission. */
export type PermissionOutcome =
  { outcome: "selected"; optionId: string } | { outcome: "cancelled" };

export const CANCELLED_OUTCOME: PermissionOutcome = { outcome: "cancelled" };

const OPTION_KINDS: ReadonlySet<string> = new Set([
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
]);
const DETAIL_MAX = 2000;
const INTERACTION_PREFIX = "interaction_";
const READ_ONLY_KINDS: ReadonlySet<string> = new Set(["read", "search", "think"]);

/** Reads, searches and thoughts change nothing. Any other tool kind, or none, does not qualify. */
export function isReadOnlyToolKind(kind: string | undefined): boolean {
  return kind !== undefined && READ_ONLY_KINDS.has(kind);
}

/** agy sends its native questions through the permission method; the options are answers. */
export function isInteractionRequest(params: PermissionRequestParams): boolean {
  return params.toolCall.toolCallId.startsWith(INTERACTION_PREFIX);
}

export interface LastingGrants {
  /** Offer none: ACP has no way to ask for a grant that ends with the session. */
  sessionGrantsOnly?: boolean;
  /** What a lasting grant covers, where the agent's own name for it does not say. */
  nameLastingGrant?: (kind: string | undefined) => string;
}

/** The options the agent offered that Chorus can represent; unknown kinds are dropped. */
export function offeredOptions(
  params: PermissionRequestParams,
  { sessionGrantsOnly, nameLastingGrant }: LastingGrants = {},
): RequestOption[] {
  const options: RequestOption[] = [];
  for (const option of params.options) {
    if (!OPTION_KINDS.has(option.kind)) continue;
    const lasts = option.kind === "allow_always";
    if (lasts && sessionGrantsOnly === true) continue;
    options.push({
      id: option.optionId,
      label: (lasts ? nameLastingGrant?.(params.toolCall.kind) : undefined) ?? option.name,
      kind: option.kind as RequestOption["kind"],
    });
  }
  return options;
}

export function buildApproval(
  params: PermissionRequestParams,
  options: RequestOption[],
  facts: ToolCallFacts,
  ids: { requestId: string; openedAt: string; sessionCwd?: string },
): ApprovalRequest {
  const record = params.toolCall;
  const diffs = diffEntries(record.content);
  const approval: ApprovalRequest = {
    kind: "approval",
    id: ids.requestId,
    subject: subjectOf(record, facts),
    title: record.title ?? facts.toolName,
    detail: detailOf(record, facts),
    ...approvalContext({ cwd: facts.cwd, sessionCwd: ids.sessionCwd }),
    options,
    openedAt: ids.openedAt,
  };
  if (diffs.length > 0) {
    approval.diff = diffs
      .map(({ path, oldText, newText }) => textChangeDiff(path, oldText, newText).diff)
      .join("\n");
  }
  return approval;
}

/** Maps Chorus's decision to the agent's native outcome; option ids go back unchanged. */
export function outcomeForDecision(
  decision: RequestDecision,
  options: readonly RequestOption[],
): PermissionOutcome {
  switch (decision.type) {
    case "option": {
      if (!options.some((option) => option.id === decision.optionId)) {
        throw new ValidationError(`option "${decision.optionId}" was not offered by the agent`);
      }
      return { outcome: "selected", optionId: decision.optionId };
    }
    case "decline": {
      const reject =
        options.find((option) => option.kind === "reject_once") ??
        options.find((option) => option.kind === "reject_always");
      return reject === undefined
        ? CANCELLED_OUTCOME
        : { outcome: "selected", optionId: reject.id };
    }
    case "answers":
      throw new ValidationError("an approval is answered with an option or a decline");
  }
}

function subjectOf(record: ToolCallRecord, facts: ToolCallFacts): ApprovalRequest["subject"] {
  if (facts.isMcp) return "tool";
  switch (record.kind) {
    case "execute":
      return "command";
    case "edit":
    case "delete":
    case "move":
      return "file_change";
    case "switch_mode":
      return "plan_exit";
    case "read":
    case "search":
    case "fetch":
    case "other":
      return "tool";
    default:
      return "other";
  }
}

function detailOf(record: ToolCallRecord, facts: ToolCallFacts): string {
  if (facts.command !== undefined) return facts.command;
  const paths = locationPaths(record);
  if (paths.length > 0) return paths.join("\n").slice(0, DETAIL_MAX);
  const input = valueText(facts.input ?? record.rawInput);
  return (input ?? record.title ?? facts.toolName).slice(0, DETAIL_MAX);
}
