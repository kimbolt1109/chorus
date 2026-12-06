import { PERMISSION_MODE_ORDER, type ProviderCapabilities } from "@chorus/core";

/**
 * What the simulator honours. It accepts no image input, attaches no MCP servers and runs no work
 * after a turn ends, so those three flags are false; everything else is on.
 */
export function replayCapabilities(): ProviderCapabilities {
  return {
    permissionModes: [...PERMISSION_MODE_ORDER],
    supportsInterrupt: true,
    supportsResume: true,
    supportsFork: true,
    supportsSteer: true,
    supportsModelSwitch: true,
    supportsModeSwitch: true,
    supportsApprovals: true,
    supportsQuestions: true,
    supportsSystemPromptAppend: true,
    supportsMcpInjection: false,
    supportsImages: false,
    streamsCommandOutput: true,
    hasBackgroundWork: false,
    reportsQuota: true,
  };
}
