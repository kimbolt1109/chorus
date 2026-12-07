import type { PullRequestSummary, RpcResult } from "@chorus/core";
import { useEffect, useState } from "react";

import { useShell } from "@/features/sync/useShell";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { Button } from "@/ui/controls/Button";
import { Badge } from "@/ui/display/Badge";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import "./PullRequest.css";

import { PullRequestDetail } from "./PullRequestDetail";

type Listing = RpcResult<"git.listPullRequests">;

function linkPayload(pr: PullRequestSummary) {
  return { number: pr.number, url: pr.url, title: pr.title, state: pr.state };
}

/** Open pull requests for the workspace, linked onto the thread through `git.linkPullRequest`. */
export function PullRequestTab({
  projectId,
  threadId,
  client,
  active,
}: {
  projectId: string | null;
  threadId: string | null;
  client: RpcClient;
  active: boolean;
}) {
  const toast = useToast();
  const shell = useShell();
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [detailNumber, setDetailNumber] = useState<number | null>(null);
  const [linkingNumber, setLinkingNumber] = useState<number | null>(null);
  const [connectionState, setConnectionState] = useState(client.state);

  const linked = shell.data?.threads.find((entry) => entry.id === threadId)?.linkedPr ?? null;

  useEffect(() => client.onStateChange(setConnectionState), [client]);

  useEffect(() => {
    setDetailNumber(null);
  }, [projectId, threadId]);

  useEffect(() => {
    if (!active || connectionState !== "open") return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    client
      .call("git.listPullRequests", {
        projectId,
        ...(threadId === null ? {} : { threadId }),
        state: "open",
      })
      .then((result) => {
        if (!cancelled) setListing(result);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setListing(null);
          setError(reason instanceof Error ? reason.message : "Could not list pull requests");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active, attempt, client, connectionState, projectId, threadId]);

  async function link(pr: PullRequestSummary, next: boolean) {
    if (threadId === null) return;
    setLinkingNumber(pr.number);
    try {
      await client.call("git.linkPullRequest", {
        threadId,
        pullRequest: next ? linkPayload(pr) : null,
      });
      toast({
        kind: "success",
        title: next ? `Linked #${pr.number} to this thread` : `Unlinked #${pr.number}`,
      });
      setAttempt((n) => n + 1);
    } catch (reason) {
      toast({
        kind: "danger",
        title: "Could not update the linked pull request",
        message: reason instanceof Error ? reason.message : "Try again.",
      });
    } finally {
      setLinkingNumber(null);
    }
  }

  if (detailNumber !== null) {
    return (
      <PullRequestDetail
        projectId={projectId}
        threadId={threadId}
        client={client}
        number={detailNumber}
        onClose={() => setDetailNumber(null)}
        onLinkedChanged={() => setAttempt((n) => n + 1)}
      />
    );
  }

  if (error !== null) {
    return (
      <EmptyState title="Can't list pull requests" description={error} icon="git-pull-request">
        <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
      </EmptyState>
    );
  }

  if (listing === null) {
    return (
      <div
        className="skeleton"
        style={{ height: 220 }}
        aria-busy="true"
        aria-label="Loading pull requests"
      />
    );
  }

  if (!listing.available) {
    return (
      <EmptyState
        title="Pull requests unavailable"
        description={listing.reason ?? "GitHub CLI is not available for this workspace."}
        icon="git-pull-request"
      />
    );
  }

  if (listing.items.length === 0) {
    return (
      <EmptyState
        title="No open pull requests"
        description={
          loading
            ? "Checking GitHub…"
            : "Open a pull request from the diff panel to review it here."
        }
        icon="git-pull-request"
      >
        <Button variant="ghost" icon="refresh" onClick={() => setAttempt((n) => n + 1)}>
          Refresh
        </Button>
      </EmptyState>
    );
  }

  return (
    <div className="panel__prs">
      <div className="panel__tools">
        <span className="faint num">
          {listing.items.length} open{" "}
          {listing.items.length === 1 ? "pull request" : "pull requests"}
        </span>
        <span className="spacer" />
        <Button variant="ghost" icon="refresh" onClick={() => setAttempt((n) => n + 1)}>
          Refresh
        </Button>
      </div>
      <div className="filelist" role="list" aria-label="Pull requests">
        {listing.items.map((pr) => {
          const isLinked = linked?.number === pr.number;
          return (
            <div className="pr-row" key={pr.number}>
              <button
                type="button"
                className="file pr-row__main"
                onClick={() => setDetailNumber(pr.number)}
              >
                <span className="num faint">#{pr.number}</span>
                <span className="path truncate" title={pr.title}>
                  {pr.title}
                </span>
                {pr.draft && <Badge variant="outline">draft</Badge>}
                <Badge variant={pr.state.toLowerCase() === "open" ? "success" : "outline"} mono>
                  {pr.state.toLowerCase()}
                </Badge>
              </button>
              {threadId !== null && (
                <Button
                  variant={isLinked ? "ghost" : "secondary"}
                  className="pr-row__link"
                  loading={linkingNumber === pr.number}
                  loadingLabel={isLinked ? "Unlinking…" : "Linking…"}
                  disabled={linkingNumber === pr.number}
                  onClick={() => void link(pr, !isLinked)}
                >
                  {isLinked ? "Unlink" : "Link to thread"}
                </Button>
              )}
            </div>
          );
        })}
      </div>
      {linked !== null && (
        <div className="notice">
          <Icon name="git-pull-request" size="sm" />
          <p>
            This thread is linked to #{linked.number}: {linked.title}
          </p>
        </div>
      )}
    </div>
  );
}
