import { runsOutside, type RuntimeRequest } from "@chorus/core";

import { relativeToRoot } from "./workspacePaths";

/** Where the request runs and why the agent asks, as plain text: the agent wrote both. */
export function ApprovalFacts({
  request,
  workspaceRoot,
}: {
  request: Extract<RuntimeRequest, { kind: "approval" }>;
  workspaceRoot: string | null;
}) {
  const { cwd, reason } = request;
  const folder =
    cwd === undefined || runsOutside(request, workspaceRoot)
      ? cwd
      : relativeToRoot(cwd, workspaceRoot);
  if (!folder && !reason) return null;
  return (
    <dl className="dock__facts">
      {folder && (
        <div>
          <dt>Runs in</dt>
          <dd>
            <code>{folder}</code>
          </dd>
        </div>
      )}
      {reason && (
        <div>
          <dt>Reason given</dt>
          <dd>{reason}</dd>
        </div>
      )}
    </dl>
  );
}
