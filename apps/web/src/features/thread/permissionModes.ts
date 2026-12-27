import {
  PERMISSION_MODE_ORDER,
  type PermissionMode,
  type ProviderCapabilities,
} from "@chorus/core";

const LABELS: Record<PermissionMode, string> = {
  plan: "Plan",
  ask: "Ask",
  edits: "Edits",
  auto: "Auto",
  full: "Full",
};

const HINTS: Record<PermissionMode, string> = {
  plan: "Read-only. The agent proposes a plan and changes nothing.",
  ask: "Every file change and command needs your approval.",
  edits: "File edits are allowed. Commands still need your approval.",
  auto: "The agent's own automatic mode decides when to ask.",
  full: "Nothing asks. Use only in a project you trust.",
};

const SENTENCES: Record<PermissionMode, string> = {
  plan: "Plan only",
  ask: "Ask before changes",
  edits: "Edits allowed",
  auto: "Automatic",
  full: "Full access",
};

/** Risk-changing modes get a tint so the current level is visible at a glance. */
export function modeTone(mode: PermissionMode): "plan" | "full" | undefined {
  if (mode === "plan") return "plan";
  if (mode === "full" || mode === "auto") return "full";
  return undefined;
}

export function modeLabel(mode: PermissionMode): string {
  return LABELS[mode];
}

/** The mode as the thread header and the composer picker word it. */
export function modeSentence(mode: PermissionMode): string {
  return SENTENCES[mode];
}

export function modeHint(mode: PermissionMode): string {
  return HINTS[mode];
}

/**
 * The next mode when Shift+Tab is pressed: cycles through the modes the provider supports,
 * in order from most to least restrictive, wrapping back to the start. A mode the provider does
 * not support, which a switch to another agent can leave behind, leads to the first it does.
 */
export function nextMode(
  current: PermissionMode,
  supported: readonly PermissionMode[] | undefined,
): PermissionMode {
  const modes = (supported ?? PERMISSION_MODE_ORDER).filter((mode) =>
    PERMISSION_MODE_ORDER.includes(mode),
  );
  const index = modes.indexOf(current);
  return modes[(index + 1) % modes.length] ?? current;
}

/** True when the provider offers another mode than the current one to change to. */
export function canCycleModes(
  current: PermissionMode,
  capabilities: ProviderCapabilities | undefined,
): boolean {
  return capabilities !== undefined && nextMode(current, capabilities.permissionModes) !== current;
}
