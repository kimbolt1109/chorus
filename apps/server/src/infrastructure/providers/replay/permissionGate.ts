import type { PermissionMode } from "@chorus/core";

export type GatedKind = "command" | "file_change";

/** `run` executes the step, `ask` opens an approval, `decline` records a declined item. */
export type GateVerdict = "run" | "ask" | "decline";

export interface GateInput {
  mode: PermissionMode;
  kind: GatedKind;
  /** An allow_always decision already covers this command or path in the session. */
  remembered: boolean;
}

/** How the simulator enforces each permission mode natively for one scripted step. */
export function gateStep(input: GateInput): GateVerdict {
  if (input.mode === "plan") return "decline";
  if (!asksInMode(input)) return "run";
  return input.remembered ? "run" : "ask";
}

function asksInMode({ mode, kind }: GateInput): boolean {
  switch (mode) {
    case "ask":
      return true;
    case "edits":
      return kind === "command";
    case "auto":
    case "full":
    case "plan":
      return false;
  }
}
