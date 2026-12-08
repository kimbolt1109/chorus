import type { ProviderEntry, ShellSnapshot } from "@chorus/core";

export function anAgent(
  label: string,
  kind: ProviderEntry["profile"]["kind"],
  status: { installed: boolean; signedIn: "yes" | "no" | "unknown" } | null,
  enabled = true,
): ProviderEntry {
  const id = label.toLowerCase().replace(/\W+/g, "-");
  return {
    profile: {
      id,
      kind,
      label,
      binaryPath: null,
      enabled,
      lean: false,
      maxConcurrentSessions: 1,
    },
    capabilities: {
      permissionModes: ["ask"],
      supportsInterrupt: true,
      supportsResume: false,
      supportsFork: false,
      supportsSteer: false,
      supportsModelSwitch: false,
      supportsModeSwitch: false,
      supportsApprovals: true,
      supportsQuestions: false,
      supportsSystemPromptAppend: false,
      supportsMcpInjection: false,
      supportsImages: false,
      streamsCommandOutput: false,
      hasBackgroundWork: false,
      reportsQuota: false,
    },
    status:
      status === null
        ? null
        : {
            profileId: id,
            version: null,
            binaryPath: null,
            models: [],
            warnings: [],
            checkedAt: "2026-12-08T00:00:00.000Z",
            ...status,
          },
    quota: null,
  };
}

export function aShell(providers: ProviderEntry[], projectCount = 0): ShellSnapshot {
  return {
    projects: Array.from({ length: projectCount }, (_, index) => ({
      id: "p" + index,
      name: "project-" + index,
      path: "C:\\work\\project-" + index,
      checkCommand: null,
    })) as ShellSnapshot["projects"],
    threads: [],
    teamRuns: [],
    providers,
  };
}
