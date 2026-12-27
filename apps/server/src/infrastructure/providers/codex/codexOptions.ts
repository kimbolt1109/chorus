import {
  UnsupportedError,
  ValidationError,
  type ModelSelection,
  type PermissionMode,
  type ProviderCapabilities,
  type ProviderProfile,
  type TurnInput,
} from "@chorus/core";

// Subset of AskForApproval, SandboxMode and SandboxPolicy in the 0.173.0 v2 schema.
const presets = {
  plan: {
    approvalPolicy: "never",
    sandbox: "read-only",
    sandboxPolicy: { type: "readOnly", networkAccess: false },
  },
  ask: {
    approvalPolicy: "untrusted",
    sandbox: "read-only",
    sandboxPolicy: { type: "readOnly", networkAccess: false },
  },
  edits: {
    approvalPolicy: "on-request",
    sandbox: "workspace-write",
    sandboxPolicy: {
      type: "workspaceWrite",
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    },
  },
  full: {
    approvalPolicy: {
      granular: {
        sandbox_approval: false,
        rules: false,
        skill_approval: false,
        request_permissions: false,
        mcp_elicitations: true,
      },
    },
    sandbox: "danger-full-access",
    sandboxPolicy: { type: "dangerFullAccess" },
  },
} as const;

export function permissionSettings(mode: PermissionMode, profileId: string) {
  if (mode === "auto") throw new UnsupportedError("permission mode auto", profileId);
  return { ...presets[mode], approvalsReviewer: "user" as const };
}

export function codexCapabilities(
  { lean }: Pick<ProviderProfile, "lean"> = { lean: false },
): ProviderCapabilities {
  return {
    permissionModes: ["plan", "ask", "edits", "full"],
    supportsInterrupt: true,
    supportsResume: true,
    supportsFork: true,
    supportsSteer: true,
    supportsModelSwitch: true,
    supportsModeSwitch: true,
    supportsApprovals: true,
    supportsQuestions: true,
    supportsSystemPromptAppend: false,
    supportsMcpInjection: false,
    supportsImages: true,
    ...(lean ? {} : { lightThreads: "leavesProjectOut" as const }),
    streamsCommandOutput: true,
    hasBackgroundWork: false,
    reportsQuota: true,
  };
}

export function modelSettings(selection: ModelSelection): Required<ModelSelection> {
  return { model: selection.model, effort: selection.effort ?? "low" };
}

type CodexInput =
  { type: "text"; text: string; text_elements: [] } | { type: "localImage"; path: string };

export function turnInput(input: TurnInput): CodexInput[] {
  const result: CodexInput[] = [{ type: "text", text: input.text, text_elements: [] }];
  for (const attachment of input.attachments) {
    if (attachment.kind !== "image")
      throw new ValidationError("Codex only accepts image attachments");
    result.push({ type: "localImage", path: attachment.path });
  }
  return result;
}
