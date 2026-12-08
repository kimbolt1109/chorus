import type { RpcResult } from "@chorus/core";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { addComposerReference } from "@/features/thread/composerDraftBus";
import { usePreferences } from "@/features/sync/usePreferences";
import { isOwnKeyEvent } from "@/lib/keyboard";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { DiffView, parseUnifiedDiff } from "@/ui/display/Diff";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { DiffFileList } from "./DiffFileList";
import { DiffScopeBar, type DiffScope } from "./DiffScopeBar";
import { GitActionsBar } from "./GitActionsBar";

type DiffFile = RpcResult<"git.diff">["files"][number];
type Commit = RpcResult<"git.commits">[number];

const EMPTY_TEXT: Record<DiffScope, string> = {
  thread: "This thread hasn't changed any files yet.",
  run: "The last turn hasn't changed any files.",
  uncommitted: "The worktree has no uncommitted changes.",
  changes: "Nothing has changed against the base branch.",
  commit: "This commit changed no files.",
};

// Plain words for the compared range; the raw checkpoint or branch ref stays in the tooltip.
const SUMMARY_TEXT: Record<DiffScope, string> = {
  thread: "changed in this thread",
  run: "changed in the last turn",
  uncommitted: "with uncommitted changes",
  changes: "changed against the base branch",
  commit: "changed in this commit",
};

/** The changed line's source text, so a diff comment carries its anchor. */
function snippetFor(patch: string, line: number, side: "old" | "new"): string {
  const row = parseUnifiedDiff(patch).find((entry) =>
    side === "old" ? entry.old === line : entry.new === line,
  );
  return row?.text ?? "";
}

export function DiffTab({
  threadId,
  projectId,
  client,
  active = true,
  settledRunId,
  onFileCount,
}: {
  threadId: string;
  projectId: string | null;
  client: RpcClient;
  active?: boolean;
  settledRunId?: string | null;
  onFileCount?(count: number | undefined): void;
}) {
  const toast = useToast();
  const { preferences } = usePreferences();
  const [scope, setScope] = useState<DiffScope>("thread");
  const [layout, setLayout] = useState<"unified" | "split">(preferences.diffLayout);
  const [hideWhitespace, setHideWhitespace] = useState(preferences.diffHideWhitespace);
  const [filter, setFilter] = useState("");
  const [baseRef, setBaseRef] = useState<string | null>(null);
  const [files, setFiles] = useState<DiffFile[] | null>(null);
  const [commits, setCommits] = useState<Commit[] | null>(null);
  const [commitsLoading, setCommitsLoading] = useState(false);
  const [commitSha, setCommitSha] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [commitTrigger, setCommitTrigger] = useState(0);
  const [connectionState, setConnectionState] = useState(client.state);
  const diffContainerRef = useRef<HTMLDivElement>(null);
  const hunkIndexRef = useRef(-1);

  useEffect(() => client.onStateChange(setConnectionState), [client]);

  useEffect(() => {
    setLayout(preferences.diffLayout);
  }, [preferences.diffLayout]);

  useEffect(() => {
    setHideWhitespace(preferences.diffHideWhitespace);
  }, [preferences.diffHideWhitespace]);

  useEffect(() => {
    setCommits(null);
    setCommitSha(null);
  }, [threadId]);

  useEffect(() => {
    if (scope !== "commit" || !active || connectionState !== "open") return;
    let cancelled = false;
    setCommitsLoading(true);
    client
      .call("git.commits", {
        projectId,
        threadId,
        limit: 50,
      })
      .then((list) => {
        if (cancelled) return;
        setCommits(list);
        setCommitSha((current) =>
          list.some((commit) => commit.sha === current) ? current : (list[0]?.sha ?? null),
        );
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setCommits([]);
        setError(reason instanceof Error ? reason.message : "Could not read the commits");
      })
      .finally(() => {
        if (!cancelled) setCommitsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active, client, connectionState, projectId, scope, threadId]);

  const noCommitToShow = scope === "commit" && commits !== null && commitSha === null;

  useEffect(() => {
    if (!noCommitToShow) return;
    setBaseRef(null);
    setFiles([]);
    onFileCount?.(0);
  }, [noCommitToShow, onFileCount]);

  useEffect(() => {
    if (!active || connectionState !== "open") return;
    if (scope === "commit" && commitSha === null) return;
    let cancelled = false;
    setFiles(null);
    setError(null);
    client
      .call("git.diff", {
        threadId,
        scope,
        ...(scope === "commit" && commitSha !== null ? { commitSha } : {}),
        ...(hideWhitespace ? { hideWhitespace: true } : {}),
      })
      .then((result) => {
        if (cancelled) return;
        setBaseRef(result.baseRef);
        setFiles(result.files);
        onFileCount?.(result.files.length);
        setSelected(
          (current) =>
            result.files.find((file) => file.path === current)?.path ??
            result.files[0]?.path ??
            null,
        );
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          onFileCount?.(undefined);
          setError(reason instanceof Error ? reason.message : "Could not read the diff");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    active,
    client,
    connectionState,
    threadId,
    scope,
    commitSha,
    hideWhitespace,
    attempt,
    onFileCount,
    settledRunId,
  ]);

  const visibleFiles = useMemo(() => {
    if (!files) return [];
    const trimmed = filter.trim().toLowerCase();
    if (trimmed === "") return files;
    return files.filter(
      (file) =>
        file.path.toLowerCase().includes(trimmed) ||
        (file.oldPath?.toLowerCase().includes(trimmed) ?? false) ||
        file.patch.toLowerCase().includes(trimmed),
    );
  }, [files, filter]);

  const current = visibleFiles.find((file) => file.path === selected) ?? visibleFiles[0] ?? null;

  useEffect(() => {
    hunkIndexRef.current = -1;
  }, [current?.path, layout, hideWhitespace, scope]);

  const totals = useMemo(
    () =>
      (files ?? []).reduce(
        (acc, file) => ({
          additions: acc.additions + file.additions,
          deletions: acc.deletions + file.deletions,
        }),
        { additions: 0, deletions: 0 },
      ),
    [files],
  );

  function copyAll() {
    if (!files || files.length === 0) return;
    const all = files.map((file) => file.patch).join("\n");
    const write = navigator.clipboard?.writeText(all);
    if (!write) {
      toast({
        kind: "danger",
        title: "Clipboard unavailable",
        message: "Copy directly from the diff view.",
      });
      return;
    }
    void write
      .then(() => toast({ kind: "success", title: "Diff copied" }))
      .catch((reason: unknown) =>
        toast({
          kind: "danger",
          title: "Could not copy diff",
          message: reason instanceof Error ? reason.message : "Clipboard permission denied.",
        }),
      );
  }

  function commentOnLine(info: { line: number; side: "old" | "new"; text: string }) {
    if (current === null) return;
    addComposerReference(threadId, {
      kind: "diff_comment",
      file: current.path,
      line: info.line,
      side: info.side,
      snippet: snippetFor(current.patch, info.line, info.side),
      comment: info.text,
    });
    toast({ kind: "success", title: "Comment added to composer" });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!isOwnKeyEvent(event)) return;
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])") !==
        null
    ) {
      return;
    }

    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      setCommitTrigger((n) => n + 1);
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if ((event.key === "j" || event.key === "J") && visibleFiles.length > 0) {
      event.preventDefault();
      const idx = visibleFiles.findIndex((file) => file.path === current?.path);
      const next = visibleFiles[(idx + 1) % visibleFiles.length];
      if (next) setSelected(next.path);
    } else if ((event.key === "k" || event.key === "K") && visibleFiles.length > 0) {
      event.preventDefault();
      const idx = visibleFiles.findIndex((file) => file.path === current?.path);
      const prev = visibleFiles[(idx - 1 + visibleFiles.length) % visibleFiles.length];
      if (prev) setSelected(prev.path);
    } else if (event.key === "]" || event.key === "[") {
      const hunks = [
        ...(diffContainerRef.current?.querySelectorAll<HTMLElement>("[data-diff-hunk=true]") ?? []),
      ];
      if (hunks.length === 0) return;
      event.preventDefault();
      const delta = event.key === "]" ? 1 : -1;
      const nextIndex =
        hunkIndexRef.current < 0
          ? event.key === "]"
            ? 0
            : hunks.length - 1
          : (hunkIndexRef.current + delta + hunks.length) % hunks.length;
      hunkIndexRef.current = nextIndex;
      hunks[nextIndex]?.scrollIntoView({ block: "start" });
    }
  }

  return (
    <div className="panel__diff-shell" onKeyDown={onKeyDown}>
      <div className="panel__diff-body">
        <DiffScopeBar
          scope={scope}
          onScope={(next) => {
            setScope(next);
            setError(null);
            setFiles(null);
          }}
          commits={commits}
          commitSha={commitSha}
          onCommit={setCommitSha}
          commitsLoading={commitsLoading}
          hideWhitespace={hideWhitespace}
          onHideWhitespace={setHideWhitespace}
          layout={layout}
          onLayout={setLayout}
          onRefresh={() => setAttempt((n) => n + 1)}
          onCopy={copyAll}
          copyDisabled={!files || files.length === 0}
        />

        <Input
          label="Find in diff"
          icon="search"
          placeholder="Filter files or changed text"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />

        {error !== null ? (
          <EmptyState title="Can't read the diff" description={error} icon="alert-circle">
            <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
          </EmptyState>
        ) : files === null ? (
          <div
            className="skeleton"
            style={{ height: 220 }}
            aria-busy="true"
            aria-label="Loading diff"
          />
        ) : files.length === 0 ? (
          <EmptyState title="No changes" description={EMPTY_TEXT[scope]} icon="branch" />
        ) : (
          <>
            <div className="panel__diff-summary">
              <span title={baseRef ?? undefined}>
                <strong className="num">{files.length}</strong>{" "}
                {files.length === 1 ? "file" : "files"}{" "}
                {scope === "changes" && baseRef ? (
                  <>
                    changed against <span className="mono">{baseRef}</span>
                  </>
                ) : (
                  SUMMARY_TEXT[scope]
                )}
              </span>
              <span className="diffstat num">
                <span className="add">+{totals.additions}</span>
                <span className="del">-{totals.deletions}</span>
              </span>
            </div>

            {visibleFiles.length === 0 ? (
              <p className="faint">No files match &ldquo;{filter}&rdquo;.</p>
            ) : (
              <>
                <DiffFileList
                  files={visibleFiles}
                  selected={current?.path ?? null}
                  onSelect={setSelected}
                />

                {current && (
                  <div className="panel__file" ref={diffContainerRef}>
                    {current.truncated && (
                      <div className="notice notice--warning panel__notice">
                        <Icon name="alert-triangle" size="sm" />
                        <p>Diff output was truncated because this file change is large.</p>
                      </div>
                    )}
                    {current.binary ? (
                      <div className="notice panel__notice">
                        <Icon name="file" size="sm" />
                        <p>Binary file — line diff is not available.</p>
                      </div>
                    ) : (
                      <DiffView
                        key={`${current.path}:${layout}`}
                        diff={current.patch}
                        mode={layout}
                        wrap={layout === "unified"}
                        onAddComment={commentOnLine}
                      />
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>

      <GitActionsBar
        projectId={projectId}
        threadId={threadId}
        client={client}
        active={active}
        settledRunId={settledRunId}
        refreshKey={attempt}
        commitTrigger={commitTrigger}
        onMutated={() => setAttempt((n) => n + 1)}
      />
    </div>
  );
}
