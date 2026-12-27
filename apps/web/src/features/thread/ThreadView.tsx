import {
  isReadOnlyTeamRole,
  lightModeOf,
  runAtWork,
  type RequestDecision,
  type Run,
} from "@chorus/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from "react";

import { RememberProvider } from "@/features/facts/RememberProvider";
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

import { canStop, hasAgentsAtWork } from "./canStop";
import { Composer } from "./Composer";
import { modelDisplayName } from "./composerMenus";
import { RequestCard } from "./RequestCard";
import { RunBlock } from "./RunBlock";
import { ThreadFindBar } from "./ThreadFindBar";
import { ThreadHeader } from "./ThreadHeader";
import { collectAnnouncements } from "./transcriptAnnouncements";
import { ThreadIntro } from "./ThreadIntro";
import { FollowStreamContext } from "./useFollowStream";
import { useHistoryPages } from "./useHistoryPages";
import { useRunGroups } from "./useRunGroups";
import { useStableHandler } from "./useStableHandler";
import { WorkspaceRootContext } from "./useWorkspaceRoot";
import { threadWorkspaceRoot } from "./workspacePaths";
import { WorktreeHealthNotice } from "./WorktreeHealthNotice";
import "./Thread.css";
import "./ThreadControls.css";

/** How close to the bottom (px) before the view counts as "following" the stream. */
const FOLLOW_MARGIN_PX = 80;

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
  const [actionError, setActionError] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [revertTarget, setRevertTarget] = useState<Run | null>(null);
  const [reverting, setReverting] = useState(false);
  const [seed, setSeed] = useState<{ text: string } | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [finding, setFinding] = useState(false);

  const history = useHistoryPages(threadId, data);
  const groups = useRunGroups(data, history.pages);
  const stopTurn = useStableHandler(() => void interrupt());
  const openPanel = useStableHandler((tab?: PanelTab) => onOpenPanel?.(tab));
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const readerOpened = useRef(false);
  const prependAnchor = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const announced = useRef<Set<string>>(new Set());
  const primed = useRef(false);
  const previousAnnouncementMode = useRef(preferences.announcements);

  const thread = data?.thread ?? shell?.threads.find((entry) => entry.id === threadId) ?? null;
  const fallbackProvider = shell?.providers.find((entry) => entry.profile.id === thread?.profileId);
  const project = shell?.projects.find((entry) => entry.id === thread?.projectId);
  const workspaceRoot = thread === null ? null : threadWorkspaceRoot(thread, project?.path ?? null);
  const busy = thread?.status === "running" || thread?.status === "starting";
  const agentsAtWork = useMemo(() => hasAgentsAtWork(thread, data?.items), [thread, data?.items]);
  const stoppable = canStop(thread?.status, agentsAtWork);
  const atWork = runAtWork(data?.runs ?? []);

  // Preserve scroll offset when older history runs are prepended.
  useLayoutEffect(() => {
    const anchor = prependAnchor.current;
    const element = scroller.current;
    if (anchor !== null && element !== null) {
      prependAnchor.current = null;
      element.scrollTop = element.scrollHeight - anchor.scrollHeight + anchor.scrollTop;
    }
  });

  // Follow the stream only while already at the bottom.
  const followStream = useCallback(() => {
    const element = scroller.current;
    if (element === null || !follow.current || prependAnchor.current !== null) return;
    element.scrollTop = element.scrollHeight;
  }, []);
  useEffect(followStream);

  const readPosition = useCallback(() => {
    const element = scroller.current;
    if (element === null) return;
    const nearBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOW_MARGIN_PX;
    follow.current = nearBottom;
    setAtBottom(nearBottom);
  }, []);

  // A turn gets its real height only when it comes near the screen, some time after it was drawn.
  // A row the reader opens also changes the height, and that one has to stay where it is.
  const watchHeight = useCallback(
    (column: HTMLDivElement) => {
      const observer = new ResizeObserver(() => {
        if (readerOpened.current) readPosition();
        else followStream();
      });
      observer.observe(column);
      return () => observer.disconnect();
    },
    [followStream, readPosition],
  );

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
      if (stoppable) void interrupt();
    },
    { global: true, allowInModal: false, enabled: stoppable },
  );

  function onScroll() {
    readerOpened.current = false;
    readPosition();
  }

  function onTranscriptClick(event: MouseEvent<HTMLDivElement>) {
    const target = event.target;
    if (target instanceof Element && target.closest("summary, [aria-expanded]") !== null) {
      readerOpened.current = true;
    }
  }

  function jumpToLatest() {
    const element = scroller.current;
    if (element === null) return;
    follow.current = true;
    setAtBottom(true);
    element.scrollTop = element.scrollHeight;
  }

  async function loadOlder() {
    setActionError(null);
    try {
      await history.loadOlder(() => {
        const element = scroller.current;
        if (element === null) return;
        prependAnchor.current = {
          scrollHeight: element.scrollHeight,
          scrollTop: element.scrollTop,
        };
        follow.current = false;
      });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Could not load earlier messages");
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
      await client.call("threads.interrupt", { threadId, runId: atWork?.id });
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
            light={thread.light ? lightModeOf(thread, fallbackProvider?.capabilities) : undefined}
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
          onClick={onTranscriptClick}
        >
          <div className="thread__col" ref={watchHeight}>
            {history.hasOlder && (
              <div className="thread__more">
                <button
                  type="button"
                  className="btn btn--ghost"
                  disabled={history.loading}
                  onClick={() => void loadOlder()}
                >
                  {history.loading ? "Loading" : "Load earlier messages"}
                </button>
              </div>
            )}
            {groups.length === 0 && (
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
            {groups.map((group, index) => (
              <RunBlock
                group={group}
                threadId={threadId}
                providers={shell?.providers}
                fallbackProvider={fallbackProvider}
                busy={busy}
                toolDisplay={preferences.toolDisplay}
                isLast={index === groups.length - 1}
                onRevert={setRevertTarget}
                onOpenPanel={onOpenPanel && openPanel}
                onStop={atWork === undefined || atWork.id === group.run.id ? stopTurn : undefined}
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
            <Composer
              thread={thread}
              runId={atWork?.id}
              textareaRef={null}
              seed={seed}
              agentsAtWork={agentsAtWork}
              onOpenPanel={onOpenPanel}
            />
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
  return (
    <FollowStreamContext.Provider value={followStream}>
      <RememberProvider projectId={thread?.projectId ?? null}>{view}</RememberProvider>
    </FollowStreamContext.Provider>
  );
}
