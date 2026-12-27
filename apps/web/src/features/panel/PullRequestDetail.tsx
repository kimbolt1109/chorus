import type { PullRequestDetail, RpcResult } from "@chorus/core";
import { useEffect, useMemo, useState } from "react";

import { useShell } from "@/features/sync/useShell";
import { renderProse } from "@/features/thread/TranscriptItem";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { describeFailure, isUnanswered } from "@/lib/rpc/requestFailure";
import { Button } from "@/ui/controls/Button";
import { Select } from "@/ui/controls/Select";
import { Badge } from "@/ui/display/Badge";
import { DiffView } from "@/ui/display/Diff";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

import "./PullRequest.css";

type Check = RpcResult<"git.getPullRequest">["checks"][number];
type MergeMethod = "squash" | "merge" | "rebase";

const FAILED_CONCLUSIONS = new Set([
  "failure",
  "cancelled",
  "error",
  "timed_out",
  "action_required",
  "startup_failure",
]);

function checkIcon(check: Check): "check" | "x" | "clock" {
  const conclusion = check.conclusion?.toLowerCase() ?? null;
  if (conclusion === "success") return "check";
  if (conclusion !== null && FAILED_CONCLUSIONS.has(conclusion)) return "x";
  return "clock";
}

function stateVariant(state: string): "success" | "accent" | "outline" {
  const lower = state.toLowerCase();
  if (lower === "open") return "success";
  if (lower === "merged") return "accent";
  return "outline";
}

/** One pull request: header, checks, comments, commits, changed files, and merge. */
export function PullRequestDetail({
  projectId,
  threadId,
  client,
  number,
  onClose,
  onLinkedChanged,
}: {
  projectId: string | null;
  threadId: string | null;
  client: RpcClient;
  number: number;
  onClose(): void;
  onLinkedChanged?(): void;
}) {
  const toast = useToast();
  const shell = useShell();
  const [detail, setDetail] = useState<PullRequestDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [comment, setComment] = useState("");
  const [commenting, setCommenting] = useState(false);
  const [method, setMethod] = useState<MergeMethod>("squash");
  const [confirming, setConfirming] = useState(false);
  const [merging, setMerging] = useState(false);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState(client.state);

  useEffect(() => client.onStateChange(setConnectionState), [client]);

  useEffect(() => {
    if (connectionState !== "open") return;
    let cancelled = false;
    setDetail(null);
    setError(null);
    client
      .call("git.getPullRequest", {
        projectId,
        ...(threadId === null ? {} : { threadId }),
        number,
      })
      .then((result) => {
        if (cancelled) return;
        setDetail(result);
        setFilePath(result.files[0]?.path ?? null);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : "Could not read the pull request");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [attempt, client, connectionState, number, projectId, threadId]);

  const currentFile = useMemo(
    () => detail?.files.find((file) => file.path === filePath) ?? detail?.files[0] ?? null,
    [detail, filePath],
  );

  async function addComment() {
    if (detail === null || comment.trim() === "") return;
    setCommenting(true);
    try {
      await client.call("git.commentPullRequest", {
        projectId,
        ...(threadId === null ? {} : { threadId }),
        number: detail.number,
        body: comment.trim(),
      });
      setComment("");
      toast({ kind: "success", title: "Comment posted" });
      setAttempt((n) => n + 1);
    } catch (reason) {
      toast(describeFailure("Could not post the comment", reason));
      if (isUnanswered(reason)) setAttempt((n) => n + 1);
    } finally {
      setCommenting(false);
    }
  }

  async function merge() {
    if (detail === null) return;
    setMerging(true);
    try {
      await client.call("git.mergePullRequest", {
        projectId,
        ...(threadId === null ? {} : { threadId }),
        number: detail.number,
        method,
      });
      const linked = shell.data?.threads.find((entry) => entry.id === threadId)?.linkedPr ?? null;
      if (threadId !== null && linked?.number === detail.number) {
        await client
          .call("git.linkPullRequest", {
            threadId,
            pullRequest: {
              number: detail.number,
              url: detail.url,
              title: detail.title,
              state: "merged",
            },
          })
          .catch(() => undefined);
      }
      setConfirming(false);
      toast({ kind: "success", title: "Pull request merged" });
      onLinkedChanged?.();
      setAttempt((n) => n + 1);
    } catch (reason) {
      toast(describeFailure("Could not merge", reason));
      if (isUnanswered(reason)) {
        setConfirming(false);
        setAttempt((n) => n + 1);
      }
    } finally {
      setMerging(false);
    }
  }

  if (error !== null) {
    return (
      <EmptyState title="Can't read the pull request" description={error} icon="alert-circle">
        <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
        <Button variant="ghost" onClick={onClose}>
          Back to pull requests
        </Button>
      </EmptyState>
    );
  }

  if (detail === null) {
    return (
      <div
        className="skeleton"
        style={{ height: 220 }}
        aria-busy="true"
        aria-label="Loading pull request"
      />
    );
  }

  return (
    <div className="panel__pr">
      <div className="panel__tools">
        <Button variant="ghost" icon="arrow-left" onClick={onClose}>
          Pull requests
        </Button>
        <span className="spacer" />
        <a className="mono truncate" href={detail.url} target="_blank" rel="noreferrer">
          Open on GitHub
        </a>
      </div>

      <div className="pr-head">
        <h2 className="pr-head__title">
          #{detail.number} {detail.title}
        </h2>
        <div className="row pr-head__meta">
          <Badge variant={stateVariant(detail.state)}>{detail.state}</Badge>
          {detail.draft && <Badge variant="outline">draft</Badge>}
          <span className="mono faint truncate" title={`${detail.author} wants to merge`}>
            {detail.headRefName} → {detail.baseRefName}
          </span>
          <span className="diffstat num">
            <span className="add">+{detail.additions}</span>
            <span className="del">-{detail.deletions}</span>
            <span className="faint">
              {detail.changedFiles} {detail.changedFiles === 1 ? "file" : "files"}
            </span>
          </span>
        </div>
        {detail.body.trim() !== "" && <div className="prose">{renderProse(detail.body)}</div>}
      </div>

      {detail.checks.length > 0 && (
        <section className="pr-section" aria-label="Checks">
          <h3 className="pr-section__title">Checks</h3>
          <ul className="pr-checks">
            {detail.checks.map((check) => (
              <li className="pr-check" key={check.name + check.url}>
                <Icon name={checkIcon(check)} size="sm" className="pr-check__icon" />
                <span className="truncate">{check.name}</span>
                <span className="faint">{check.conclusion ?? check.status}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="pr-section" aria-label="Comments">
        <h3 className="pr-section__title">Comments</h3>
        {detail.comments.length === 0 ? (
          <p className="faint">No comments yet.</p>
        ) : (
          <ul className="pr-comments">
            {detail.comments.map((item) => (
              <li className="pr-comment" key={item.id}>
                <div className="pr-comment__head">
                  <strong>{item.author}</strong>
                  <span className="faint num">{item.createdAt}</span>
                  {item.path !== null && (
                    <span className="mono faint truncate">
                      {item.path}
                      {item.line === null ? "" : ":" + item.line}
                    </span>
                  )}
                </div>
                <div className="prose">{renderProse(item.body)}</div>
              </li>
            ))}
          </ul>
        )}
        <label className="field">
          <span className="field__label">Add comment</span>
          <textarea
            className="pr-comment__input"
            aria-label="Comment body"
            rows={3}
            placeholder="Leave a comment on this pull request"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
        </label>
        <div className="pr-section__actions">
          <Button
            variant="primary"
            icon="send"
            loading={commenting}
            loadingLabel="Posting…"
            disabled={commenting || comment.trim() === ""}
            onClick={() => void addComment()}
          >
            Add comment
          </Button>
        </div>
      </section>

      {detail.commits.length > 0 && (
        <section className="pr-section" aria-label="Commits">
          <h3 className="pr-section__title">Commits</h3>
          <ul className="pr-commits">
            {detail.commits.map((commit) => (
              <li className="pr-commit" key={commit.sha}>
                <span className="mono faint truncate">{commit.sha.slice(0, 8)}</span>
                <span className="truncate">{commit.message}</span>
                <span className="faint truncate">{commit.author}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {detail.files.length > 0 && (
        <section className="pr-section" aria-label="Changed files">
          <h3 className="pr-section__title">Changed files</h3>
          <div className="filelist" role="list" aria-label="Pull request files">
            {detail.files.map((file) => (
              <button
                type="button"
                className="file"
                key={file.path}
                aria-current={file.path === currentFile?.path}
                onClick={() => setFilePath(file.path)}
              >
                <span className="path mono truncate">{file.path}</span>
                <span className="diffstat num">
                  {file.additions > 0 && <span className="add">+{file.additions}</span>}
                  {file.deletions > 0 && <span className="del">-{file.deletions}</span>}
                </span>
              </button>
            ))}
          </div>
          {currentFile !== null &&
            (currentFile.binary ? (
              <div className="notice">
                <Icon name="file" size="sm" />
                <p>Binary file — line diff is not available.</p>
              </div>
            ) : (
              <div className="panel__file">
                <DiffView diff={currentFile.patch} wrap />
              </div>
            ))}
        </section>
      )}

      <div className="pr-merge">
        <Select
          label="Merge method"
          value={method}
          onChange={(event) => setMethod(event.target.value as MergeMethod)}
        >
          <option value="squash">Squash and merge</option>
          <option value="merge">Create a merge commit</option>
          <option value="rebase">Rebase and merge</option>
        </Select>
        <Button
          variant="primary"
          icon="git-pull-request"
          disabled={detail.state.toLowerCase() !== "open"}
          onClick={() => setConfirming(true)}
        >
          Merge PR
        </Button>
      </div>

      {confirming && (
        <Dialog
          title={`Merge #${detail.number}?`}
          description={`Uriel will ${method === "squash" ? "squash and merge" : method === "merge" ? "create a merge commit for" : "rebase and merge"} this pull request on GitHub.`}
          onDismiss={() => {
            if (!merging) setConfirming(false);
          }}
          footer={
            <>
              <Button variant="ghost" disabled={merging} onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button
                variant="danger-solid"
                loading={merging}
                loadingLabel="Merging…"
                onClick={() => void merge()}
              >
                Merge pull request
              </Button>
            </>
          }
        />
      )}
    </div>
  );
}
