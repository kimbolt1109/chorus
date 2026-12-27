import { relative, resolve } from "node:path";
import type { RuntimeRequest } from "@chorus/core";

import { literalLine, proseLine } from "./agentText.js";

type Approval = Extract<RuntimeRequest, { kind: "approval" }>;

const REASON_MAX = 300;
const FOLDER_MAX = 1000;

/** What an approval says beside its command, from fields that an agent may fill with anything. */
export function approvalContext(says: {
  /** Where the command runs, and the session's own folder, which is not worth a word. */
  cwd?: unknown;
  sessionCwd?: string;
  reason?: unknown;
  leavesSandbox?: boolean;
}): Pick<Approval, "cwd" | "reason" | "leavesSandbox"> {
  const reason = typeof says.reason === "string" ? proseLine(says.reason, REASON_MAX) : "";
  const cwd = otherFolder(says.cwd, says.sessionCwd);
  return {
    ...(cwd === undefined ? {} : { cwd: literalLine(cwd, FOLDER_MAX) }),
    ...(reason === "" ? {} : { reason }),
    ...(says.leavesSandbox === true ? { leavesSandbox: true } : {}),
  };
}

function otherFolder(cwd: unknown, sessionCwd: string | undefined): string | undefined {
  if (typeof cwd !== "string" || cwd === "") return undefined;
  if (sessionCwd === undefined) return cwd;
  const folder = resolve(sessionCwd, cwd);
  return relative(sessionCwd, folder) === "" ? undefined : folder;
}
