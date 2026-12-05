import type { PermissionMode } from "@chorus/core";

export type GatedKind = "command" | "file_change";

/** `run` executes the step, `ask` opens an approval, `decline` records a declined item. */
export type GateVerdict = "run" | "ask" | "decline";

export interface GateInput {
  mode: PermissionMode;
  kind: GatedKind;
  /** Scenario author asked for an approval on this step (only matters where edits auto-run). */
  needsApproval: boolean;
  /** An allow_always decision already covers this command or path in the session. */
  remembered: boolean;
}

/** How the simulator enforces each permission mode natively for one scripted step. */
export function gateStep(input: GateInput): GateVerdict {
  if (input.mode === "plan") return "decline";
  if (!requiresApproval(input)) return "run";
  return input.remembered ? "run" : "ask";
}

function requiresApproval({ mode, kind, needsApproval }: GateInput): boolean {
  switch (mode) {
    case "ask":
      return true;
    case "edits":
      return kind === "command" || needsApproval;
    case "auto":
    case "full":
    case "plan":
      return false;
  }
}
