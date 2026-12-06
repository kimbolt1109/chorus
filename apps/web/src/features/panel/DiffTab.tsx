import type { RpcResult } from "@chorus/core";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Input } from "@/ui/controls/Input";
import { Select } from "@/ui/controls/Select";
import { DiffView } from "@/ui/display/Diff";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { GitActionsBar } from "./GitActionsBar";

type DiffFile = RpcResult<"git.diff">["files"][number];

const STATUS_BADGE: Record<DiffFile["kind"], "A" | "M" | "D" | "R"> = {
  add: "A",
  modify: "M",
  delete: "D",
  rename: "R",
};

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
  const [scope, setScope] = useState<"thread" | "run">("thread");
  const [layout, setLayout] = useState<"unified" | "split">("unified");
  const [filter, setFilter] = useState("");
  const [baseRef, setBaseRef] = useState<string | null>(null);
  const [files, setFiles] = useState<DiffFile[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [commitTrigger, setCommitTrigger] = useState(0);
  const [connectionState, setConnectionState] = useState(client.state);
  const diffContainerRef = useRef<HTMLDivElement>(null);
  const hunkIndexRef = useRef(-1);

  useEffect(() => client.onStateChange(setConnectionState), [client]);

  useEffect(() => {
    if (!active || connectionState !== "open") return;
    let cancelled = false;
    setFiles(null);
    setError(null);
    client
      .call("git.diff", { threadId, scope })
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
  }, [active, client, connectionState, threadId, scope, attempt, onFileCount, settledRunId]);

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
  }, [current?.path, layout]);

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

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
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
        <div className="panel__tools">
          <Select
            label="Diff scope"
            value={scope}
            onChange={(event) => setScope(event.target.value === "run" ? "run" : "thread")}
          >
            <option value="thread">Whole thread</option>
            <option value="run">Last turn</option>
          </Select>
          <div className="seg panel__layout-seg" role="group" aria-label="Diff view mode">
            <button
              type="button"
              aria-pressed={layout === "unified"}
              onClick={() => setLayout("unified")}
            >
              Unified
            </button>
            <button
              type="button"
              aria-pressed={layout === "split"}
              onClick={() => setLayout("split")}
            >
              Split
            </button>
          </div>
          <IconButton
            icon="refresh"
            label="Refresh diff"
            onClick={() => setAttempt((n) => n + 1)}
          />
          <Button
            variant="ghost"
            icon="copy"
            disabled={!files || files.length === 0}
            onClick={copyAll}
          >
            Copy
          </Button>
        </div>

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
          <EmptyState
            title="No changes"
            description={
              scope === "thread"
                ? "This thread hasn't changed any files yet."
                : "The last turn hasn't changed any files."
            }
            icon="branch"
          />
        ) : (
          <>
            <div className="panel__diff-summary">
              <span>
                <strong className="num">{files.length}</strong>{" "}
                {files.length === 1 ? "file" : "files"}
                {baseRef ? (
                  <>
                    {" "}
                    against <span className="mono">{baseRef}</span>
                  </>
                ) : null}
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
                <div className="filelist" role="list" aria-label="Changed files">
                  {visibleFiles.map((file) => {
                    const st = STATUS_BADGE[file.kind];
                    const label =
                      file.kind === "rename" && file.oldPath
                        ? `${file.oldPath} → ${file.path}`
                        : file.path;
                    return (
                      <button
                        type="button"
                        className="file"
                        key={file.path}
                        aria-current={file.path === current?.path}
                        onClick={() => setSelected(file.path)}
                      >
                        <span className="file__st" data-s={st} aria-label={file.kind}>
                          {st}
                        </span>
                        <span className="path mono truncate" title={label}>
                          {label}
                        </span>
                        <span className="diffstat num">
                          {file.additions > 0 && <span className="add">+{file.additions}</span>}
                          {file.deletions > 0 && <span className="del">-{file.deletions}</span>}
                        </span>
                      </button>
                    );
                  })}
                </div>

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
                      <DiffView diff={current.patch} mode={layout} wrap={layout === "unified"} />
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
