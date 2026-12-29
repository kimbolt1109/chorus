import {
  ValidationError,
  type AdapterEvent,
  type McpServerSpec,
  type RequestDecision,
  type RequestOption,
  type RuntimeRequest,
} from "@chorus/core";

import { literalLine } from "@/infrastructure/providers/agentText.js";
import { approvalContext } from "@/infrastructure/providers/approvalContext.js";
import {
  TEAM_BRIDGE_SERVER,
  TEAM_BRIDGE_TOOLS,
} from "@/infrastructure/providers/teamBridgeTools.js";

import { editDiff } from "./claudeEdits.js";
import { isShellTool } from "./claudeTools.js";
import { textPreview, wireObject, wireObjects, wireString, type WireObject } from "./claudeWire.js";

const ALLOW_ONCE: RequestOption = { id: "allow_once", label: "Allow once", kind: "allow_once" };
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
  if (suggestions.length > 0) {
    const label = suggestions.map(permissionChangeLabel).join(" and ");
    options.push({
      id: "allow_always",
      kind: "allow_always",
      label: label.charAt(0).toUpperCase() + label.slice(1),
    });
  }
  options.push(REJECT_ONCE);
  const shell = isShellTool(name);
  const file = ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name);
  const subject = shell
    ? "command"
    : file
      ? "file_change"
      : name === "ExitPlanMode"
        ? "plan_exit"
        : "tool";
  const diff = editDiff(name, input);
  const detail = shell
    ? input.command
    : file
      ? (input.file_path ?? input.notebook_path)
      : undefined;
  return {
    ...base,
    request: {
      kind: "approval",
      id: requestId,
      subject,
      title: wireString(frame.display_name) ?? name,
      detail: textPreview(detail ?? input),
      ...(shell ? { shell: name === "PowerShell" ? "powershell" : "posix" } : {}),
      ...(diff === undefined ? {} : { diff }),
      ...approvalContext({
        reason: reasonOf(frame),
        leavesSandbox: shell && input.dangerouslyDisableSandbox === true,
      }),
      options,
      openedAt,
    },
  };
}

/** What Claude Code says of nearly every command, so it tells the owner nothing. */
const NO_REASON = "This command requires approval";
const PATH_MAX = 200;

function reasonOf(frame: WireObject): string | undefined {
  const given = wireString(frame.decision_reason);
  const reason = given === NO_REASON ? undefined : given;
  const path = wireString(frame.blocked_path);
  if (path === undefined || reason?.includes(path)) return reason;
  const reaches = `It reaches ${literalLine(path, PATH_MAX)}`;
  return reason === undefined ? reaches : `${reason}. ${reaches}`;
}

/** Where a saved rule counts, by the settings file it goes to. */
const GRANT_PLACES: Partial<Record<string, string>> = {
  localSettings: " in this project",
  projectSettings: " in this project, for everyone who uses it",
  userSettings: " in every project",
};

function permissionChangeLabel(suggestion: WireObject): string {
  const { type, destination } = suggestion;
  if (type === "setMode") {
    const mode = wireString(suggestion.mode);
    if (mode === "acceptEdits" && (destination === "session" || destination === undefined)) {
      return "allow edits for this session";
    }
    if (mode !== undefined) {
      const scope = wireString(destination);
      return "set permission mode to " + mode + (scope === undefined ? "" : " in " + scope);
    }
  }
  if (
    type === "addRules" &&
    (suggestion.behavior === "allow" || suggestion.behavior === undefined)
  ) {
    const rules = wireObjects(suggestion.rules).flatMap((rule) => {
      const toolName = wireString(rule.toolName);
      if (toolName === undefined) return [];
      const pattern = wireString(rule.ruleContent);
      return [pattern === undefined ? toolName : toolName + "(" + pattern + ")"];
    });
    if (
      Array.isArray(suggestion.rules) &&
      rules.length > 0 &&
      rules.length === suggestion.rules.length
    ) {
      const place = GRANT_PLACES[wireString(destination) ?? ""] ?? "";
      return destination === "session"
        ? "allow " + rules.join(", ") + " for this session"
        : "always allow " + rules.join(", ") + place;
    }
  }
  if (type === "addDirectories" || type === "removeDirectories") {
    const directories = suggestion.directories;
    if (
      Array.isArray(directories) &&
      directories.length > 0 &&
      directories.every((directory) => typeof directory === "string" && directory !== "")
    ) {
      const verb = type === "addDirectories" ? "add " : "remove ";
      const noun = directories.length === 1 ? "directory " : "directories ";
      return verb + noun + directories.join(", ");
    }
  }
  return "apply permission update " + textPreview(suggestion);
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

/**
 * Where a saved rule would be gone or not count in the next session, "always" means this session
 * and writes no settings file.
 */
function forSession(request: WireObject): WireObject {
  const suggestions = wireObjects(request.permission_suggestions).map((suggestion) =>
    wireString(suggestion.destination) !== undefined
      ? { ...suggestion, destination: "session" }
      : suggestion,
  );
  return { ...request, permission_suggestions: suggestions };
}

/**
 * The tools a session may use without asking: those of the team bridge, when Uriel gave it one.
 * A server of the project with the same name cannot take its place, because Claude Code prefers
 * the one from its command line (seen on 2.1.358).
 */
export function ownTools(servers: readonly McpServerSpec[] = []): ReadonlySet<string> {
  const hasBridge = servers.some(({ name }) => name === TEAM_BRIDGE_SERVER);
  return new Set(
    hasBridge ? TEAM_BRIDGE_TOOLS.map((tool) => `mcp__${TEAM_BRIDGE_SERVER}__${tool}`) : [],
  );
}

interface ClaudeRequestOptions {
  sessionGrantsOnly?: boolean;
  /** Tools whose use is allowed at once and not shown. */
  allowedTools?: ReadonlySet<string>;
  /** Says what a Write does to the file that is there now. Must not take long. */
  writeDiff?: (path: string, content: string) => Promise<string>;
}

export class ClaudeRequests {
  private readonly pending = new Map<string, ClaudeToolRequest>();
  /** Open requests that an agent of the CLI asked, which can outlive the turn. */
  private readonly ofAgents = new Set<string>();
  private readonly seen = new Set<string>();
  private readonly shown = new Set<string>();

  constructor(
    private readonly send: (frame: WireObject) => void,
    private readonly emit: (event: AdapterEvent) => void,
    private readonly clock: () => string,
    private readonly options: ClaudeRequestOptions = {},
  ) {}

  open(frame: WireObject, someoneAtWork: boolean): boolean {
    const id = wireString(frame.request_id);
    if (id === undefined) return false;
    if (this.seen.has(id)) return true;
    const request = wireObject(frame.request);
    const mapped =
      someoneAtWork && request?.subtype === "can_use_tool"
        ? toolRequest(
            this.options.sessionGrantsOnly === true ? forSession(request) : request,
            id,
            this.clock(),
          )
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
    this.seen.add(id);
    if (this.options.allowedTools?.has(wireString(request?.tool_name) ?? "") === true) {
      this.answer(id, toolDecision(mapped, { type: "option", optionId: "allow_once" }));
      return true;
    }
    this.pending.set(id, mapped);
    if (wireString(request?.agent_id) !== undefined) this.ofAgents.add(id);
    const { request: asked, input } = mapped;
    const { file_path: path, content } = input;
    const { writeDiff } = this.options;
    const isWrite = asked.kind === "approval" && wireString(request?.tool_name) === "Write";
    if (isWrite && writeDiff && typeof path === "string" && typeof content === "string")
      void writeDiff(path, content).then((diff) => this.show(id, { ...asked, diff }));
    else this.show(id, asked);
    return true;
  }

  private show(id: string, request: RuntimeRequest): void {
    // The CLI may have taken it back while the file was read.
    if (!this.pending.has(id)) return;
    this.shown.add(id);
    this.emit({ type: "request.opened", request });
  }

  respond(id: string, decision: RequestDecision): string | undefined {
    const pending = this.pending.get(id);
    if (pending === undefined)
      throw new ValidationError("The Claude request is no longer answerable");
    const answer = toolDecision(pending, decision);
    this.answer(id, answer);
    this.resolve(id, "answered");
    return answer.behavior === "deny" ? pending.toolUseId : undefined;
  }

  private answer(id: string, response: WireObject): void {
    this.send({
      type: "control_response",
      response: { subtype: "success", request_id: id, response },
    });
  }

  cancel(id: string): void {
    this.resolve(id, "cancelled");
  }

  cancelAll(): void {
    for (const id of this.pending.keys()) this.cancel(id);
  }

  /** The CLI goes on waiting for the answers its background agents need after a turn has ended. */
  cancelAllButAgents(): void {
    for (const id of this.pending.keys()) if (!this.ofAgents.has(id)) this.cancel(id);
  }

  private resolve(id: string, outcome: "answered" | "cancelled"): void {
    this.ofAgents.delete(id);
    this.pending.delete(id);
    if (this.shown.delete(id)) this.emit({ type: "request.resolved", requestId: id, outcome });
  }
}
