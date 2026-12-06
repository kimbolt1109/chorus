import {
  ValidationError,
  type AdapterEvent,
  type RequestDecision,
  type RequestOption,
  type RuntimeRequest,
} from "@chorus/core";

import { textPreview, wireObject, wireObjects, wireString, type WireObject } from "./claudeWire.js";

const ALLOW_ONCE: RequestOption = { id: "allow_once", label: "Allow once", kind: "allow_once" };
const ALLOW_ALWAYS: RequestOption = {
  id: "allow_always",
  label: "Always allow",
  kind: "allow_always",
};
const REJECT_ONCE: RequestOption = { id: "reject_once", label: "Reject", kind: "reject_once" };

interface ClaudeToolRequest {
  request: RuntimeRequest;
  input: WireObject;
  toolUseId: string;
  suggestions: WireObject[];
  questionIds: Set<string>;
}

export function toolRequest(
  frame: WireObject,
  requestId: string,
  openedAt: string,
): ClaudeToolRequest | undefined {
  const name = wireString(frame.tool_name);
  const toolUseId = wireString(frame.tool_use_id);
  const input = wireObject(frame.input);
  if (name === undefined || toolUseId === undefined || input === undefined) return undefined;
  const suggestions = wireObjects(frame.permission_suggestions);
  const questionIds = new Set<string>();
  const base = { input, toolUseId, suggestions, questionIds };
  if (name === "AskUserQuestion") {
    const questions = wireObjects(input.questions).flatMap((raw) => {
      const question = wireString(raw.question);
      if (question === undefined || questionIds.has(question)) return [];
      questionIds.add(question);
      const choices = wireObjects(raw.options).flatMap((option) =>
        typeof option.label === "string" ? [option.label] : [],
      );
      return [
        {
          id: question,
          prompt: question,
          choices,
          multiSelect: raw.multiSelect === true,
          allowFreeText: raw.allowFreeText !== false,
        },
      ];
    });
    if (questions.length === 0) return undefined;
    return {
      ...base,
      request: {
        kind: "question",
        id: requestId,
        title: "Claude needs input",
        questions,
        openedAt,
      },
    };
  }

  const options = [ALLOW_ONCE];
  if (suggestions.length > 0)
    options.push({ ...ALLOW_ALWAYS, label: alwaysAllowLabel(suggestions) });
  options.push(REJECT_ONCE);
  const file = ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name);
  const subject =
    name === "Bash"
      ? "command"
      : file
        ? "file_change"
        : name === "ExitPlanMode"
          ? "plan_exit"
          : "tool";
  const detail =
    name === "Bash" ? input.command : file ? (input.file_path ?? input.notebook_path) : undefined;
  return {
    ...base,
    request: {
      kind: "approval",
      id: requestId,
      subject,
      title: wireString(frame.display_name) ?? name,
      detail: textPreview(detail ?? input),
      options,
      openedAt,
    },
  };
}

function alwaysAllowLabel(suggestions: WireObject[]): string {
  const labels = suggestions.flatMap((suggestion) => {
    if (suggestion.type === "setMode" && suggestion.mode === "acceptEdits") {
      return ["Allow edits for this session"];
    }
    if (suggestion.type !== "addRules") return [];
    const rules = wireObjects(suggestion.rules).flatMap((rule) => {
      const toolName = wireString(rule.toolName);
      if (toolName === undefined) return [];
      const pattern = wireString(rule.ruleContent);
      return [pattern === undefined ? toolName : toolName + "(" + pattern + ")"];
    });
    return rules.length === 0 ? [] : ["Always allow " + rules.join(", ")];
  });
  return labels.length === 0 ? ALLOW_ALWAYS.label : labels.join(" and ");
}

export function toolDecision(pending: ClaudeToolRequest, decision: RequestDecision): WireObject {
  const toolUseID = pending.toolUseId;
  if (
    decision.type === "decline" ||
    (decision.type === "option" &&
      decision.optionId === "reject_once" &&
      pending.request.kind === "approval")
  ) {
    return {
      behavior: "deny",
      toolUseID,
      message: decision.note ?? "The user declined the request.",
    };
  }
  if (decision.type === "answers" && pending.request.kind === "question") {
    const ids = Object.keys(decision.answers);
    if (ids.length === 0) throw new ValidationError("Claude needs at least one answer");
    if (ids.some((id) => !pending.questionIds.has(id)))
      throw new ValidationError("Unknown Claude question id");
    return {
      behavior: "allow",
      toolUseID,
      updatedInput: { ...pending.input, answers: decision.answers },
    };
  }
  if (decision.type === "option" && pending.request.kind === "approval") {
    const option = pending.request.options.find(({ id }) => id === decision.optionId);
    if (option?.kind === "allow_once")
      return { behavior: "allow", toolUseID, updatedInput: pending.input };
    if (option?.kind === "allow_always") {
      return {
        behavior: "allow",
        toolUseID,
        updatedInput: pending.input,
        updatedPermissions: pending.suggestions,
      };
    }
  }
  throw new ValidationError("Invalid Claude request decision");
}

export class ClaudeRequests {
  private readonly pending = new Map<string, ClaudeToolRequest>();
  private readonly seen = new Set<string>();

  constructor(
    private readonly send: (frame: WireObject) => void,
    private readonly emit: (event: AdapterEvent) => void,
    private readonly clock: () => string,
  ) {}

  open(frame: WireObject, duringTurn: boolean): boolean {
    const id = wireString(frame.request_id);
    if (id === undefined) return false;
    if (this.seen.has(id)) return true;
    const request = wireObject(frame.request);
    const mapped =
      duringTurn && request?.subtype === "can_use_tool"
        ? toolRequest(request, id, this.clock())
        : undefined;
    if (mapped === undefined) {
      this.send({
        type: "control_response",
        response: {
          subtype: "error",
          request_id: id,
          error: "Unsupported Claude control request.",
        },
      });
      return false;
    }
    this.pending.set(id, mapped);
    this.seen.add(id);
    this.emit({ type: "request.opened", request: mapped.request });
    return true;
  }

  respond(id: string, decision: RequestDecision): string | undefined {
    const pending = this.pending.get(id);
    if (pending === undefined)
      throw new ValidationError("The Claude request is no longer answerable");
    const answer = toolDecision(pending, decision);
    this.send({
      type: "control_response",
      response: { subtype: "success", request_id: id, response: answer },
    });
    this.resolve(id, "answered");
    return answer.behavior === "deny" ? pending.toolUseId : undefined;
  }

  cancel(id: string): void {
    this.resolve(id, "cancelled");
  }

  cancelAll(): void {
    for (const id of this.pending.keys()) this.cancel(id);
  }

  private resolve(id: string, outcome: "answered" | "cancelled"): void {
    if (this.pending.delete(id)) this.emit({ type: "request.resolved", requestId: id, outcome });
  }
}
