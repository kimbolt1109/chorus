import { isReadOnlyTeamRole, type RequestDecision, type Run } from "@chorus/core";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { PanelTab } from "@/features/panel/Panel";
import { useCommandShortcut } from "@/features/palette/useCommandShortcut";
import { usePreferences } from "@/features/sync/usePreferences";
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
import { modelDisplayName } from "./composerMenus";
import { oldestOrdinal, mergePages, type HistoryPage } from "./historyPages";
import { RequestCard } from "./RequestCard";
import { RunBlock } from "./RunBlock";
import { ThreadFindBar } from "./ThreadFindBar";
import { ThreadHeader } from "./ThreadHeader";
import { groupByRun } from "./transcript";
import { collectAnnouncements } from "./transcriptAnnouncements";
import { ThreadIntro } from "./ThreadIntro";
import { FollowStreamContext } from "./useFollowStream";
import { WorkspaceRootContext } from "./useWorkspaceRoot";
import { threadWorkspaceRoot } from "./workspacePaths";
import { WorktreeHealthNotice } from "./WorktreeHealthNotice";
import "./Thread.css";
import "./ThreadControls.css";

/** How close to the bottom (px) before the view counts as "following" the stream. */
const FOLLOW_MARGIN_PX = 80;
const HISTORY_PAGE_RUNS = 20;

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
  const { preferences } = usePreferences();
  const toast = useToast();
  const [deciding, setDeciding] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [older, setOlder] = useState<HistoryPage | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [revertTarget, setRevertTarget] = useState<Run | null>(null);
  const [reverting, setReverting] = useState(false);
  const [seed, setSeed] = useState<{ text: string } | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [finding, setFinding] = useState(false);

  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const prependAnchor = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const announced = useRef<Set<string>>(new Set());
  const primed = useRef(false);
  const previousAnnouncementMode = useRef(preferences.announcements);

  const thread = data?.thread ?? shell?.threads.find((entry) => entry.id === threadId) ?? null;
  const fallbackProvider = shell?.providers.find((entry) => entry.profile.id === thread?.profileId);
  const project = shell?.projects.find((entry) => entry.id === thread?.projectId);
  const workspaceRoot = thread === null ? null : threadWorkspaceRoot(thread, project?.path ?? null);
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
  const followStream = useCallback(() => {
    const element = scroller.current;
    if (element === null || !follow.current || prependAnchor.current !== null) return;
    element.scrollTop = element.scrollHeight;
  }, []);
  useEffect(followStream);

  const openRequests = useMemo(
    () => (data?.requests ?? []).filter((request) => request.status === "open"),
    [data?.requests],
  );

  // Announce changes politely: status first, then messages or tools, never reasoning.
  useEffect(() => {
    if (data === null) return;
    const modeChanged = previousAnnouncementMode.current !== preferences.announcements;
    previousAnnouncementMode.current = preferences.announcements;
    const batch = collectAnnouncements(
      { runs: data.runs, items: data.items, requests: data.requests },
      preferences.announcements,
      announced.current,
    );
    announced.current = batch.seen;
    if (!primed.current || modeChanged) {
      primed.current = true;
      return;
    }
    if (batch.messages.length > 0) setLiveAnnouncement(batch.messages.join(" "));
  }, [data, preferences.announcements]);

  useCommandShortcut("chat.find", () => setFinding(true), { global: true, allowInModal: false });
  useCommandShortcut(
    "thread.stop",
    () => {
      if (busy) void interrupt();
    },
    { global: true, allowInModal: false, enabled: busy },
  );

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

  const view = (
    <WorkspaceRootContext.Provider value={workspaceRoot}>
      <section className="thread" aria-label="Thread">
        <div className="sr-only" aria-live="polite" role="status">
          {liveAnnouncement}
        </div>

        {finding && <ThreadFindBar scroller={scroller} close={() => setFinding(false)} />}

        {thread && (
          <ThreadHeader
            title={thread.title}
            provider={fallbackProvider}
            modelLabel={modelDisplayName(fallbackProvider, thread.model.model)}
            mode={thread.mode}
            branch={thread.worktree?.branch ?? null}
          />
        )}

        <WorktreeHealthNotice
          threadId={threadId}
          worktreeKey={
            thread?.worktree ? `${thread.worktree.path}\u0000${thread.worktree.branch}` : null
          }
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
                toolDisplay={preferences.toolDisplay}
                onRevert={setRevertTarget}
                onOpenPanel={onOpenPanel}
                onStop={() => void interrupt()}
                key={"older-" + group.run.id}
              />
            ))}
            {older === null && groups.length === 0 && (
              <div className="thread__empty">
                {thread ? (
                  <ThreadIntro
                    agent={fallbackProvider?.profile.label ?? null}
                    projectName={thread.scratch ? null : (project?.name ?? null)}
                    mode={thread.mode}
                    onPick={(text) => setSeed({ text })}
                  />
                ) : (
                  <EmptyState title="Start the conversation" icon="thread" />
                )}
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
                toolDisplay={preferences.toolDisplay}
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

        <div className="thread__dock">
          {actionError && (
            <div className="notice notice--danger" role="alert">
              <Icon name="circle-x" />
              <p>{actionError}</p>
            </div>
          )}

          {openRequests.length > 0 && (
            <div className="thread__requests" role="group" aria-label="Waiting for your answer">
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

          {thread && (
            <Composer thread={thread} textareaRef={null} seed={seed} onOpenPanel={onOpenPanel} />
          )}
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
      </section>
    </WorkspaceRootContext.Provider>
  );
  return <FollowStreamContext.Provider value={followStream}>{view}</FollowStreamContext.Provider>;
}
