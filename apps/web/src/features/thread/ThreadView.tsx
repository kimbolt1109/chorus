import {
  isReadOnlyTeamRole,
  type RequestDecision,
  type RequestState,
  type Run,
  type ThreadItem,
} from "@chorus/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { PanelTab } from "@/features/panel/Panel";
import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { useThread } from "@/features/sync/useThread";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

import { Composer } from "./Composer";
import { RequestCard } from "./RequestCard";
import { RunBlock } from "./RunBlock";
import { groupByRun } from "./transcript";
import { WorktreeHealthNotice } from "./WorktreeHealthNotice";
import "./Thread.css";

/** How close to the bottom (px) before the view counts as "following" the stream. */
const FOLLOW_MARGIN_PX = 80;
const HISTORY_PAGE_RUNS = 20;

/** Earlier runs loaded on demand; the thread itself lives in the live snapshot. */
interface HistoryPage {
  runs: Run[];
  items: ThreadItem[];
  requests: RequestState[];
  hasOlder: boolean;
}

export function ThreadView({
  threadId,
  onOpenPanel,
}: {
  threadId: string;
  onOpenPanel?(tab?: PanelTab): void;
}) {
  const { data, status, endReason } = useThread(threadId);
  const { data: shell } = useShell();
  const { client } = useRpc();
  const toast = useToast();
  const [deciding, setDeciding] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [older, setOlder] = useState<HistoryPage | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [revertTarget, setRevertTarget] = useState<Run | null>(null);
  const [reverting, setReverting] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const prependAnchor = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const announcedRequests = useRef<Set<string>>(new Set());

  const thread = data?.thread ?? shell?.threads.find((entry) => entry.id === threadId) ?? null;
  const fallbackProvider = shell?.providers.find((entry) => entry.profile.id === thread?.profileId);
  const busy = thread?.status === "running" || thread?.status === "starting";

  // Preserve scroll offset when older history runs are prepended.
  useLayoutEffect(() => {
    const anchor = prependAnchor.current;
    const element = scroller.current;
    if (anchor !== null && element !== null) {
      prependAnchor.current = null;
      element.scrollTop = element.scrollHeight - anchor.scrollHeight + anchor.scrollTop;
    }
  }, [older]);

  // Follow the stream only while already at the bottom.
  useEffect(() => {
    const element = scroller.current;
    if (element === null || !follow.current || prependAnchor.current !== null) return;
    element.scrollTop = element.scrollHeight;
  });

  const openRequests = useMemo(
    () => (data?.requests ?? []).filter((request) => request.status === "open"),
    [data?.requests],
  );

  useEffect(() => {
    for (const req of openRequests) {
      if (!announcedRequests.current.has(req.request.id)) {
        announcedRequests.current.add(req.request.id);
        const prefix = req.request.kind === "approval" ? "Approval needed" : "Question from agent";
        setLiveAnnouncement(`${prefix}: ${req.request.title}`);
      }
    }
  }, [openRequests]);

  function onScroll() {
    const element = scroller.current;
    if (element === null) return;
    const nearBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOW_MARGIN_PX;
    follow.current = nearBottom;
    setAtBottom(nearBottom);
  }

  function jumpToLatest() {
    const element = scroller.current;
    if (element === null) return;
    follow.current = true;
    setAtBottom(true);
    element.scrollTop = element.scrollHeight;
  }

  async function loadOlder() {
    if (data === null || loadingOlder || older?.hasOlder === false) return;
    setLoadingOlder(true);
    setActionError(null);
    try {
      const page = await client.call("threads.history", {
        threadId,
        beforeOrdinal: oldestOrdinal(older, data),
        maxRuns: HISTORY_PAGE_RUNS,
      });
      const element = scroller.current;
      if (element !== null) {
        prependAnchor.current = {
          scrollHeight: element.scrollHeight,
          scrollTop: element.scrollTop,
        };
        follow.current = false;
      }
      setOlder((current) => mergePages(current, page));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Could not load earlier messages");
    } finally {
      setLoadingOlder(false);
    }
  }

  async function decide(requestId: string, decision: RequestDecision) {
    setDeciding(requestId);
    setActionError(null);
    try {
      await client.call("threads.respond", { threadId, requestId, decision });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Could not send your answer");
    } finally {
      setDeciding(null);
    }
  }

  async function interrupt() {
    try {
      await client.call("threads.interrupt", { threadId });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not stop",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  async function confirmRevert() {
    if (revertTarget === null || reverting) return;
    setReverting(true);
    try {
      await client.call("threads.revert", { threadId, runId: revertTarget.id });
      toast({
        kind: "success",
        title: "Workspace reverted",
        message: `Restored files to before turn ${revertTarget.ordinal}.`,
      });
      setRevertTarget(null);
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not revert workspace",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setReverting(false);
    }
  }

  if (status === "loading") {
    return (
      <div className="thread thread--loading" aria-busy="true" aria-label="Loading thread">
        <div className="thread__col">
          {[0, 1, 2].map((index) => (
            <div className="skeleton" style={{ height: 56 + index * 24 }} key={index} />
          ))}
        </div>
      </div>
    );
  }

  if (data === null) {
    return (
      <EmptyState
        title={endReason === "removed" ? "Thread unavailable" : (thread?.title ?? "Thread")}
        icon="thread"
        description={
          endReason === "removed"
            ? "This thread is no longer available."
            : endReason === "error"
              ? "Can't load this thread right now. Retrying…"
              : endReason === "closed"
                ? "The thread connection closed."
                : "The conversation will appear here."
        }
      />
    );
  }

  const allRequests = [...(older?.requests ?? []), ...data.requests];
  const requestsById = new Map(allRequests.map((req) => [req.request.id, req]));
  const groups = groupByRun(data);
  const olderGroups = older === null ? [] : groupByRun(older);
  const showLoadOlder = older === null ? data.hasOlder : older.hasOlder;

  return (
    <div className="thread">
      <div className="sr-only" aria-live="polite" role="status">
        {liveAnnouncement}
      </div>

      <WorktreeHealthNotice
        threadId={threadId}
        hasWorktree={thread !== null && thread.worktree !== null}
      />

      <div
        className="thread__scroll"
        ref={scroller}
        role="log"
        aria-label="Conversation transcript"
        onScroll={onScroll}
      >
        <div className="thread__col">
          {showLoadOlder && (
            <div className="thread__more">
              <button
                type="button"
                className="btn btn--ghost"
                disabled={loadingOlder}
                onClick={() => void loadOlder()}
              >
                {loadingOlder ? "Loading" : "Load earlier messages"}
              </button>
            </div>
          )}
          {olderGroups.map((group) => (
            <RunBlock
              group={group}
              threadId={threadId}
              providers={shell?.providers}
              fallbackProvider={fallbackProvider}
              requestsById={requestsById}
              runRequests={allRequests.filter(
                (req) => req.runId === group.run.id && req.status !== "open",
              )}
              busy={busy}
              onRevert={setRevertTarget}
              onOpenPanel={onOpenPanel}
              onStop={() => void interrupt()}
              key={"older-" + group.run.id}
            />
          ))}
          {older === null && groups.length === 0 && (
            <div className="thread__empty">
              <EmptyState title="Start the conversation" icon="thread" />
            </div>
          )}
          {groups.map((group) => (
            <RunBlock
              group={group}
              threadId={threadId}
              providers={shell?.providers}
              fallbackProvider={fallbackProvider}
              requestsById={requestsById}
              runRequests={allRequests.filter(
                (req) => req.runId === group.run.id && req.status !== "open",
              )}
              busy={busy}
              onRevert={setRevertTarget}
              onOpenPanel={onOpenPanel}
              onStop={() => void interrupt()}
              key={group.run.id}
            />
          ))}
          {status === "resyncing" && (
            <div className="notice" role="status">
              <Icon name="refresh" /> Catching up
            </div>
          )}
          {!atBottom && (
            <div className="thread__jump-wrap">
              <Button
                variant="secondary"
                icon="arrow-down"
                className="thread__jump"
                onClick={jumpToLatest}
              >
                Jump to latest
              </Button>
            </div>
          )}
        </div>
      </div>

      {actionError && (
        <div className="thread__requests">
          <div className="notice notice--danger" role="alert">
            <Icon name="circle-x" />
            <p>{actionError}</p>
          </div>
        </div>
      )}

      {openRequests.length > 0 && (
        <div className="thread__requests" aria-label="Waiting for your answer">
          {openRequests.map((request, index) => (
            <RequestCard
              key={request.request.id}
              request={request}
              busy={deciding === request.request.id}
              allowApproval={!isReadOnlyTeamRole(thread?.team?.role)}
              enableShortcuts={index === 0}
              onDecide={(decision) => void decide(request.request.id, decision)}
            />
          ))}
        </div>
      )}

      <div className="thread__foot">
        {thread && <Composer thread={thread} textareaRef={null} onOpenPanel={onOpenPanel} />}
      </div>

      {revertTarget !== null && (
        <Dialog
          title="Revert to before this turn?"
          description={`Restore workspace files to the checkpoint taken before turn #${revertTarget.ordinal}? Uncommitted changes made during or after this turn will be undone.`}
          onDismiss={() => setRevertTarget(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setRevertTarget(null)}>
                Cancel
                <Kbd keys="Esc" />
              </Button>
              <Button
                variant="danger-solid"
                icon="rotate-ccw"
                loading={reverting}
                loadingLabel="Reverting…"
                onClick={() => void confirmRevert()}
              >
                Revert workspace
              </Button>
            </>
          }
        />
      )}
    </div>
  );
}

/** Prepends a history page's runs and items to the pages already loaded. */
export function mergePages(
  current: HistoryPage | null,
  page: { runs: Run[]; items: ThreadItem[]; requests?: RequestState[]; hasOlder: boolean },
): HistoryPage {
  const incomingRequests = page.requests ?? [];
  if (current === null) {
    return {
      runs: page.runs,
      items: page.items,
      requests: incomingRequests,
      hasOlder: page.hasOlder,
    };
  }
  return {
    runs: [...page.runs, ...current.runs],
    items: [...page.items, ...current.items],
    requests: [...incomingRequests, ...current.requests],
    hasOlder: page.hasOlder,
  };
}

/** The ordinal to page from: the oldest run already shown. */
export function oldestOrdinal(
  older: HistoryPage | null,
  data: { runs: { ordinal: number }[] },
): number {
  const all = [...(older?.runs ?? []), ...data.runs];
  if (all.length === 0) return 1;
  return Math.min(...all.map((run) => run.ordinal));
}
