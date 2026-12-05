import { z } from "zod";

/**
 * How much an agent may do without asking. Ordered from most to least restrictive:
 * - plan:  read-only; the agent may only read and propose.
 * - ask:   every file write and command needs the user's approval.
 * - edits: file edits inside the workspace are auto-approved; commands still ask.
 * - auto:  the provider's own automatic mode decides (Claude "auto", Codex on-request).
 * - full:  nothing asks.
 * An adapter only offers modes its CLI enforces natively (see ProviderCapabilities.permissionModes).
 */
export const PermissionModeSchema = z.enum(["plan", "ask", "edits", "auto", "full"]);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

export const PERMISSION_MODE_ORDER: readonly PermissionMode[] = [
  "plan",
  "ask",
  "edits",
  "auto",
  "full",
];

/** Returns `requested` unless it exceeds `ceiling`, in which case `ceiling` wins. */
export function clampPermissionMode(
  requested: PermissionMode,
  ceiling: PermissionMode,
): PermissionMode {
  return PERMISSION_MODE_ORDER.indexOf(requested) > PERMISSION_MODE_ORDER.indexOf(ceiling)
    ? ceiling
    : requested;
}
