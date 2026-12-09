import type { BoundaryViolation, SpecialistRole, WriteBoundaryMode } from "@chorus/core";

import { countOf } from "./layersModel";

/** Violating paths listed on one handoff before "N more". */
export const PATHS_VISIBLE = 6;

export const ROLE_LABELS: Readonly<Record<SpecialistRole, string>> = {
  chief: "Chief",
  thinker: "Thinker",
  coder: "Coder",
  verifier: "Verifier",
  debugger: "Debugger",
  voice: "Voice",
  chair: "Chair",
};

export const BOUNDARY_LABELS: Readonly<Record<WriteBoundaryMode, string>> = {
  read_only: "Read-only",
  scoped_files: "Scoped files",
  isolated_worktree: "Isolated worktree",
};

export const VIOLATION_LABELS: Readonly<Record<BoundaryViolation["reason"], string>> = {
  read_only: "Wrote in a read-only task",
  forbidden: "Forbidden path",
  outside_scope: "Outside its scope",
};

export function violationHeadline(violations: readonly BoundaryViolation[]): string {
  return violations.length === 0
    ? "Stayed inside its boundary"
    : `${countOf(violations.length, "path")} outside the boundary`;
}
