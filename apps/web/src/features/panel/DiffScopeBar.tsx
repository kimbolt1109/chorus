import type { RpcResult } from "@chorus/core";

import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Select } from "@/ui/controls/Select";

export type DiffScope = "thread" | "run" | "uncommitted" | "changes" | "commit";

type Commit = RpcResult<"git.commits">[number];

/** Scope, commit, layout, whitespace, and refresh controls for the diff panel. */
export function DiffScopeBar({
  scope,
  onScope,
  commits,
  commitSha,
  onCommit,
  commitsLoading,
  hideWhitespace,
  onHideWhitespace,
  layout,
  onLayout,
  onRefresh,
  onCopy,
  copyDisabled,
}: {
  scope: DiffScope;
  onScope(scope: DiffScope): void;
  commits: readonly Commit[] | null;
  commitSha: string | null;
  onCommit(sha: string): void;
  commitsLoading: boolean;
  hideWhitespace: boolean;
  onHideWhitespace(next: boolean): void;
  layout: "unified" | "split";
  onLayout(layout: "unified" | "split"): void;
  onRefresh(): void;
  onCopy(): void;
  copyDisabled: boolean;
}) {
  return (
    <div className="panel__tools">
      <Select
        label="Diff scope"
        value={scope}
        onChange={(event) => onScope(event.target.value as DiffScope)}
      >
        <option value="thread">Whole thread</option>
        <option value="run">Last turn</option>
        <option value="uncommitted">Uncommitted</option>
        <option value="changes">Changes vs base</option>
        <option value="commit">Commits</option>
      </Select>
      {scope === "commit" && (
        <Select
          label="Commit"
          value={commitSha ?? ""}
          disabled={commitsLoading || commits === null || commits.length === 0}
          onChange={(event) => onCommit(event.target.value)}
        >
          {commits === null || commits.length === 0 ? (
            <option value="">{commitsLoading ? "Loading commits…" : "No commits"}</option>
          ) : null}
          {(commits ?? []).map((commit) => (
            <option value={commit.sha} key={commit.sha}>
              {commit.shortSha} — {commit.subject}
            </option>
          ))}
        </Select>
      )}
      <div className="seg panel__layout-seg" role="group" aria-label="Diff view mode">
        <button
          type="button"
          aria-pressed={layout === "unified"}
          onClick={() => onLayout("unified")}
        >
          Unified
        </button>
        <button type="button" aria-pressed={layout === "split"} onClick={() => onLayout("split")}>
          Split
        </button>
      </div>
      <Button
        variant="ghost"
        icon="columns"
        aria-pressed={hideWhitespace}
        title={
          hideWhitespace ? "Whitespace-only changes are hidden" : "Hide whitespace-only changes"
        }
        onClick={() => onHideWhitespace(!hideWhitespace)}
      >
        Hide whitespace
      </Button>
      <IconButton icon="refresh" label="Refresh diff" onClick={onRefresh} />
      <Button variant="ghost" icon="copy" disabled={copyDisabled} onClick={onCopy}>
        Copy
      </Button>
    </div>
  );
}
