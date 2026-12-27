import { runsOutside, type RuntimeRequest } from "@chorus/core";

import { cleanText } from "./ansi.js";

type Approval = Extract<RuntimeRequest, { kind: "approval" }>;

export interface ApprovalFacts {
  /** What the owner must not miss: the command leaves the project or the sandbox. */
  readonly warnings: readonly string[];
  readonly notes: readonly string[];
}

/** Where an approval runs and why the agent asks, one sentence each. `folder` is the thread's own. */
export function approvalFacts(request: Approval, folder: string | null): ApprovalFacts {
  const { cwd, reason, leavesSandbox } = request;
  const isOutside = runsOutside(request, folder);
  const warnings = [
    ...(isOutside ? [`Runs in ${cwd}, outside this project`] : []),
    ...(leavesSandbox === true ? ["Asks to run outside the sandbox"] : []),
  ];
  const notes = [
    ...(cwd !== undefined && !isOutside ? [`Runs in ${cwd}`] : []),
    ...(reason ? [`Reason given: ${reason}`] : []),
  ];
  return { warnings: warnings.map(cleanText), notes: notes.map(cleanText) };
}
