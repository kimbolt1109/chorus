import { join } from "node:path";

import type { PermissionMode, ProviderCapabilities } from "@chorus/core";

import { findOnPath, npmGlobalRoot } from "@/infrastructure/process/findExecutable.js";
import {
  limitCapabilities,
  type AcpFlavor,
  type ModeMapping,
  type ProbeResult,
} from "@/infrastructure/providers/acp/acpFlavor.js";
import { genericToolFacts } from "@/infrastructure/providers/acp/acpToolCalls.js";
import { readCliVersion, type CliContext } from "@/infrastructure/providers/acp/cliCommand.js";

const CAPABILITIES: ProviderCapabilities = {
  permissionModes: ["auto"],
  supportsInterrupt: true,
  supportsResume: true,
  supportsFork: true,
  supportsSteer: false,
  supportsModelSwitch: true,
  supportsModeSwitch: false,
  supportsApprovals: true,
  supportsQuestions: false,
  supportsSystemPromptAppend: false,
  supportsMcpInjection: true,
  supportsImages: true,
  streamsCommandOutput: false,
  hasBackgroundWork: false,
  reportsQuota: false,
};

/**
 * Only `auto` (`build`) is advertised: opencode behaviour beyond the handshake is unverified
 * (research section 16), so `plan` is not advertised as a read-only guarantee.
 */
const MODES: Partial<Record<PermissionMode, ModeMapping>> = {
  auto: { level: null, sessionModes: ["build"] },
};

export const opencodeFlavor: AcpFlavor = {
  id: "opencode",
  clientName: "chorus",
  reapplyOnResume: true,
  repliesEndWithUsageUpdate: false,
  acceptsUnadvertisedHttpMcp: false,
  supportsStdioMcp: true,
  capabilities: () => CAPABILITIES,
  sessionCapabilities: (agent) => limitCapabilities(CAPABILITIES, agent),
  findBinary: (profile, deps) => {
    if (profile.binaryPath !== null) return profile.binaryPath;
    const onPath = findOnPath(["opencode"], { env: deps.env });
    if (onPath !== null) return onPath;
    const root = npmGlobalRoot(deps.env);
    if (root === null) return null;
    return findOnPath(["opencode"], { env: { PATH: join(root, "@opencode", "cli", "bin") } });
  },
  mapMode: (mode) => MODES[mode] ?? null,
  launch: ({ binary, deps }) => ({ command: binary, args: ["acp"], env: deps.env }),
  probe: probeOpencode,
  readQuota: () => Promise.resolve(null),
  classifyReply: () => null,
  normalizeToolCall: genericToolFacts,
  systemPromptMeta: () => undefined,
};

async function probeOpencode(context: CliContext): Promise<ProbeResult> {
  const version = await readCliVersion(context);
  return {
    version: version.version,
    models: [],
    warnings: [
      ...version.warnings,
      "opencode lists its models only inside a session, so the probe cannot name them",
    ],
  };
}
