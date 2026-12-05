import { PERMISSION_MODE_ORDER, type ProviderCapabilities } from "@chorus/core";

/** Every flag is on except image input, which the simulator does not accept. */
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
    supportsMcpInjection: true,
    supportsImages: false,
    streamsCommandOutput: true,
    hasBackgroundWork: true,
    reportsQuota: true,
  };
}
