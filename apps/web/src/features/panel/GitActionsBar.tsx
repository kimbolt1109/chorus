import type { GitStatus } from "@chorus/core";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { isOwnKeyEvent } from "@/lib/keyboard";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Kbd } from "@/ui/controls/Kbd";
import { Badge } from "@/ui/display/Badge";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

export function GitActionsBar({
  projectId,
  threadId,
  client,
  active,
  settledRunId,
  refreshKey,
  commitTrigger,
  onMutated,
}: {
  projectId: string | null;
  threadId: string | null;
  client: RpcClient;
  active: boolean;
  settledRunId?: string | null;
  refreshKey: number;
  commitTrigger?: number;
  onMutated?(): void;
}) {
  const toast = useToast();
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [commitOpen, setCommitOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState("");
  const [committing, setCommitting] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [prOpen, setPrOpen] = useState(false);
  const [prTitle, setPrTitle] = useState("");
  const [prBody, setPrBody] = useState("");
  const [prDraft, setPrDraft] = useState(false);
  const [openingPr, setOpeningPr] = useState(false);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [connectionState, setConnectionState] = useState(client.state);
  const lastCommitTrigger = useRef(0);
  const prFormId = useId();

  useEffect(() => client.onStateChange(setConnectionState), [client]);

  useEffect(() => {
    if (commitTrigger && commitTrigger > lastCommitTrigger.current && status?.isRepo) {
      lastCommitTrigger.current = commitTrigger;
      setCommitOpen(true);
    }
  }, [commitTrigger, status?.isRepo]);

  useEffect(() => {
    if (!active || (projectId === null && threadId === null) || connectionState !== "open") {
      setStatus(null);
      return;
    }
    let cancelled = false;
    client
      .call("git.status", {
        projectId,
        ...(threadId === null ? {} : { threadId }),
      })
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch(() => {
        if (!cancelled) setStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [
    active,
    client,
    connectionState,
    projectId,
    threadId,
    refreshKey,
    localRefresh,
    settledRunId,
  ]);

  if ((projectId === null && threadId === null) || status === null || !status.isRepo) return null;

  async function submitCommit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ((projectId === null && threadId === null) || committing) return;
    setCommitting(true);
    try {
      const result = await client.call("git.commit", {
        projectId,
        ...(threadId === null ? {} : { threadId }),
        ...(commitMessage.trim() === "" ? {} : { message: commitMessage.trim() }),
      });
      setCommitMessage("");
      setCommitOpen(false);
      setLocalRefresh((n) => n + 1);
      onMutated?.();
      toast({
        kind: "success",
        title: `Committed ${result.commit.slice(0, 7)}`,
        message: result.message,
      });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Commit failed",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setCommitting(false);
    }
  }

  async function push() {
    if ((projectId === null && threadId === null) || pushing) return;
    setPushing(true);
    try {
      await client.call("git.push", {
        projectId,
        ...(threadId === null ? {} : { threadId }),
      });
      setLocalRefresh((n) => n + 1);
      toast({
        kind: "success",
        title: "Branch pushed",
        message: status?.branch ?? undefined,
      });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Push failed",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setPushing(false);
    }
  }

  async function submitPr(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ((projectId === null && threadId === null) || openingPr) return;
    setOpeningPr(true);
    try {
      const result = await client.call("git.openPullRequest", {
        projectId,
        ...(threadId === null ? {} : { threadId }),
        ...(prTitle.trim() === "" ? {} : { title: prTitle.trim() }),
        ...(prBody.trim() === "" ? {} : { body: prBody.trim() }),
        draft: prDraft,
      });
      setPrOpen(false);
      setPrTitle("");
      setPrBody("");
      setPrDraft(false);
      toast({
        kind: "success",
        title: "Pull request opened",
        message: result.url,
        actions: (
          <a className="btn btn--ghost" href={result.url} target="_blank" rel="noopener noreferrer">
            <Icon name="external-link" size="sm" />
            Open PR
          </a>
        ),
      });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not open pull request",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setOpeningPr(false);
    }
  }

  return (
    <div className="git-bar" aria-label="Git actions">
      {commitOpen && (
        <form
          className="git-bar__commit-form"
          onSubmit={(event) => void submitCommit(event)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && isOwnKeyEvent(event)) setCommitOpen(false);
          }}
        >
          <Input
            label="Commit message"
            placeholder="Leave blank to generate a commit message"
            value={commitMessage}
            disabled={committing}
            onChange={(event) => setCommitMessage(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div className="git-bar__commit-actions">
            <Button variant="ghost" onClick={() => setCommitOpen(false)} disabled={committing}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              icon="git-commit"
              loading={committing}
              loadingLabel="Committing…"
            >
              Commit changes
              <Kbd keys="Mod+Enter" />
            </Button>
          </div>
        </form>
      )}

      <div className="git-bar__status">
        <Icon name="branch" size="sm" />
        <span className="mono truncate">{status.branch ?? "detached"}</span>
        {(status.ahead > 0 || status.behind > 0) && (
          <Badge mono>
            <span className="num">
              {status.ahead > 0 ? `↑${status.ahead}` : ""}
              {status.ahead > 0 && status.behind > 0 ? " " : ""}
              {status.behind > 0 ? `↓${status.behind}` : ""}
            </span>
          </Badge>
        )}
        <span className="spacer" />
        <span className="faint num">
          {status.files.length} {status.files.length === 1 ? "file" : "files"}
        </span>
      </div>

      <div className="git-bar__actions">
        <Button
          variant="primary"
          icon="git-commit"
          aria-expanded={commitOpen}
          onClick={() => setCommitOpen((open) => !open)}
        >
          Commit
          <Kbd keys="Mod+Enter" />
        </Button>
        <Button
          variant="secondary"
          icon="upload"
          loading={pushing}
          loadingLabel="Pushing…"
          onClick={() => void push()}
        >
          Push
        </Button>
        <Button
          variant="secondary"
          icon="git-pull-request"
          disabled={!status.canOpenPullRequest}
          title={
            status.canOpenPullRequest
              ? "Create a pull request from this branch"
              : "Sign in to GitHub CLI (gh) to open pull requests"
          }
          onClick={() => setPrOpen(true)}
        >
          Open PR
        </Button>
      </div>

      {prOpen && (
        <Dialog
          title="Open pull request"
          description={status.branch ? `From branch ${status.branch}` : undefined}
          onDismiss={() => setPrOpen(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setPrOpen(false)}>
                Cancel
                <Kbd keys="Esc" />
              </Button>
              <Button
                form={prFormId}
                type="submit"
                variant="primary"
                icon="git-pull-request"
                loading={openingPr}
                loadingLabel="Opening…"
              >
                Create pull request
              </Button>
            </>
          }
        >
          <form id={prFormId} className="stack" onSubmit={(event) => void submitPr(event)}>
            <Input
              label="Title"
              placeholder="Optional — defaults to latest commit subject"
              value={prTitle}
              disabled={openingPr}
              onChange={(event) => setPrTitle(event.target.value)}
            />
            <div className="field">
              <label className="field__label" htmlFor={prFormId + "-body"}>
                Description
              </label>
              <textarea
                id={prFormId + "-body"}
                className="textarea"
                rows={4}
                placeholder="Summarize the changes and verification steps"
                value={prBody}
                disabled={openingPr}
                onChange={(event) => setPrBody(event.target.value)}
              />
            </div>
            <label className="check-row">
              <input
                type="checkbox"
                checked={prDraft}
                disabled={openingPr}
                onChange={(event) => setPrDraft(event.target.checked)}
              />
              <span>Open as draft pull request</span>
            </label>
          </form>
        </Dialog>
      )}
    </div>
  );
}
