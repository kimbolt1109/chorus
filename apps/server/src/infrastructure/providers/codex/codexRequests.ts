import {
  ValidationError,
  type RequestDecision,
  type RequestOption,
  type RuntimeRequest,
  type TurnItem,
} from "@chorus/core";
import { z } from "zod";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import { literalLine } from "@/infrastructure/providers/agentText.js";
import { approvalContext } from "@/infrastructure/providers/approvalContext.js";
import { wrappingShell } from "@/infrastructure/providers/shellCommand.js";

import { commandText, UNNAMED_COMMAND } from "./codexItems.js";
import { unifiedApprovalDiff } from "./codexPatch.js";

export interface CodexRequest {
  request: RuntimeRequest;
  reply(decision: RequestDecision): unknown;
}

/** Says that a subagent waits, not the agent that the owner talks to and whose work the chat shows. */
export function askedByHelper(request: RuntimeRequest): RuntimeRequest {
  return { ...request, title: `A helper asks: ${request.title}` };
}

export function unsupportedRequest(method: string): { message: string; notice: boolean } {
  if (/auth|credential|token|login|credit|purchase|attestation/i.test(method)) {
    return {
      message: "Uriel does not handle credentials, sign-in, credits, or purchases for Codex.",
      notice: true,
    };
  }
  if (method === "mcpServer/elicitation/request") {
    return { message: "Uriel does not handle Codex MCP elicitation requests.", notice: true };
  }
  return { message: "Uriel does not handle this Codex server request.", notice: false };
}

const questionList = z
  .array(
    z.object({
      id: z.string().min(1),
      header: z.string().optional(),
      question: z.string(),
      isOther: z.boolean().optional(),
      isSecret: z.boolean().optional(),
      options: z.array(z.object({ label: z.string() })).nullish(),
    }),
  )
  .min(1);

const simpleDecisions = {
  accept: { label: "Allow once", kind: "allow_once" },
  acceptForSession: { label: "Allow for this session", kind: "allow_always" },
  decline: { label: "Decline", kind: "reject_once" },
  cancel: { label: "Cancel", kind: "reject_once" },
} satisfies Record<string, Omit<RequestOption, "id">>;

const commandAmendment = z.object({
  acceptWithExecpolicyAmendment: z.object({ execpolicy_amendment: z.array(z.string()) }),
});
const networkAmendment = z.object({
  applyNetworkPolicyAmendment: z.object({
    network_policy_amendment: z.object({ host: z.string(), action: z.enum(["allow", "deny"]) }),
  }),
});
const permissionProfile = z.object({
  network: z.looseObject({}).nullish(),
  fileSystem: z.looseObject({}).nullish(),
});

type OfferedDecision = { option: RequestOption; value: unknown };

const PATTERN_MAX = 80;

/** Codex keeps both kinds of rule in the owner's own settings, where they count in every folder. */
function lastingLabel(words: readonly string[]): string {
  const pattern = words.map((word) => (/^\S+$/.test(word) ? word : `"${word}"`)).join(" ");
  return `Always allow commands that start with \`${literalLine(pattern, PATTERN_MAX)}\`, in every project`;
}

function approvalChoices(
  values: readonly unknown[],
  command: boolean,
  sessionGrantsOnly = false,
): OfferedDecision[] {
  return values.flatMap<OfferedDecision>((value, index) => {
    if (typeof value === "string" && Object.hasOwn(simpleDecisions, value)) {
      return [
        { option: { id: value, ...simpleDecisions[value as keyof typeof simpleDecisions] }, value },
      ];
    }
    if (!command) return [];
    const rule =
      networkAmendment.safeParse(value).data?.applyNetworkPolicyAmendment.network_policy_amendment;
    const words =
      commandAmendment.safeParse(value).data?.acceptWithExecpolicyAmendment.execpolicy_amendment;
    // Compound Codex decisions have no id. Keep the wire value private and return it verbatim.
    let option: RequestOption;
    if (rule !== undefined) {
      option = {
        id: `network-policy-${index}`,
        label: `Always ${rule.action} access to ${literalLine(rule.host, PATTERN_MAX)}, in every project`,
        kind: rule.action === "allow" ? "allow_always" : "reject_always",
      };
    } else if (words !== undefined) {
      option = { id: `exec-policy-${index}`, label: lastingLabel(words), kind: "allow_always" };
    } else return [];
    return sessionGrantsOnly && option.kind === "allow_always" ? [] : [{ option, value }];
  });
}

function selected(decision: RequestDecision, choices: OfferedDecision[]): unknown {
  const choice =
    decision.type === "option"
      ? choices.find(({ option }) => option.id === decision.optionId)
      : decision.type === "decline"
        ? (choices.find(({ option }) => option.id === "decline") ??
          choices.find(({ option }) => option.id === "cancel"))
        : undefined;
  if (choice === undefined) throw new ValidationError("Codex did not offer that approval decision");
  return choice.value;
}

/** What the session knows about a request that Codex does not repeat in it. */
export interface RequestContext {
  item?: TurnItem;
  /** The session's folder. */
  cwd?: string;
  sessionGrantsOnly?: boolean;
}

export function mapRequest(
  method: string,
  params: Record<string, unknown>,
  base: { id: string; openedAt: string },
  { item, cwd, sessionGrantsOnly }: RequestContext = {},
): CodexRequest | undefined {
  if (method === "item/tool/requestUserInput") {
    const { data } = questionList.safeParse(params.questions);
    if (data === undefined) throw new JsonRpcError(-32602, "Malformed Codex user input request");
    if (data.some(({ isSecret }) => isSecret === true))
      throw new JsonRpcError(-32601, unsupportedRequest("credential").message);
    return {
      request: {
        ...base,
        kind: "question",
        title: data[0]?.header || "Codex question",
        questions: data.map((question) => ({
          id: question.id,
          prompt: question.question,
          choices: question.options?.map(({ label }) => label) ?? [],
          multiSelect: false,
          allowFreeText: question.isOther === true || !question.options?.length,
        })),
      },
      reply(decision) {
        if (decision.type === "decline") return { answers: {} };
        if (decision.type !== "answers")
          throw new ValidationError("Codex expected answers to its questions");
        return {
          answers: Object.fromEntries(
            Object.entries(decision.answers).map(([id, answer]) => {
              if (!data.some((question) => question.id === id))
                throw new ValidationError("Unknown Codex question");
              return [id, { answers: [answer] }];
            }),
          ),
        };
      },
    };
  }

  if (method === "item/permissions/requestApproval") {
    const { data } = permissionProfile.safeParse(params.permissions);
    if (data === undefined) throw new JsonRpcError(-32602, "Malformed Codex permissions request");
    const permissions = Object.fromEntries(
      Object.entries(data).filter(([, value]) => value != null),
    );
    const choices = approvalChoices(["accept", "decline"], false);
    return {
      request: {
        ...base,
        kind: "approval",
        subject: "other",
        title: "Codex permissions",
        detail: JSON.stringify({ reason: params.reason, permissions }),
        options: choices.map(({ option }) => option),
      },
      reply: (decision) => ({
        permissions: selected(decision, choices) === "accept" ? permissions : {},
        scope: "turn",
      }),
    };
  }

  const command = method === "item/commandExecution/requestApproval";
  if (!command && method !== "item/fileChange/requestApproval") return undefined;
  const defaults = ["accept", "acceptForSession", "decline", "cancel"];
  const choices = approvalChoices(
    Array.isArray(params.availableDecisions) ? params.availableDecisions : defaults,
    command,
    sessionGrantsOnly,
  );
  if (choices.length === 0)
    throw new JsonRpcError(-32602, "Codex did not offer a supported approval decision");
  const changes = item?.type === "file_change" ? item.changes : [];
  const reason = typeof params.reason === "string" ? params.reason : undefined;
  const text = command ? commandText(params.command, params.commandActions) : undefined;
  const isForNetwork = params.networkApprovalContext != null;
  // An escalation without a justification comes in exactly the form of an ordinary command.
  const mayLeaveSandbox = command && !reason && !isForNetwork;
  const detail = command
    ? (text ?? (reason || UNNAMED_COMMAND))
    : changes.map(({ path }) => path).join("\n") || reason || "Apply the requested changes";
  return {
    request: {
      ...base,
      kind: "approval",
      // Clients read a "command" detail as a command line, which a reason in plain words is not.
      subject: !command ? "file_change" : text === undefined ? "other" : "command",
      title: !command
        ? "Apply file changes"
        : mayLeaveSandbox
          ? "Run command (may leave the sandbox)"
          : "Run command",
      detail,
      ...(command && typeof params.command === "string"
        ? { shell: wrappingShell(params.command) }
        : {}),
      diff: unifiedApprovalDiff(changes, cwd),
      ...approvalContext({
        cwd: command ? params.cwd : undefined,
        sessionCwd: cwd,
        reason: detail === reason ? undefined : reason,
        // Codex gives a reason to a command it cannot keep in the sandbox, not to an ordinary one.
        leavesSandbox: text !== undefined && Boolean(reason) && !isForNetwork,
      }),
      options: choices.map(({ option }) => option),
    },
    reply: (decision) => ({ decision: selected(decision, choices) }),
  };
}
