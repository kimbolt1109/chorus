import type { ProviderEntry, RequestDecision, Run, ThreadItem } from "@chorus/core";
import { useEffect, useRef, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { useThread } from "@/features/sync/useThread";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";

import { Composer } from "./Composer";
import "./Thread.css";
import { RequestCard } from "./RequestCard";
import { groupByRun, type RunGroup } from "./transcript";
import { TranscriptItem } from "./TranscriptItem";

/** How close to the bottom (px) before the view counts as "following" the stream. */
const FOLLOW_MARGIN_PX = 80;
const HISTORY_PAGE_RUNS = 20;

/** Earlier runs loaded on demand; the thread itself lives in the live snapshot. */
interface HistoryPage {
  runs: Run[];
  items: ThreadItem[];
  hasOlder: boolean;
}

export function ThreadView({ threadId }: { threadId: string }) {
  const { data, status, endReason } = useThread(threadId);
  const { data: shell } = useShell();
  const { client } = useRpc();
  const [deciding, setDeciding] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [older, setOlder] = useState<HistoryPage | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  const thread = data?.thread ?? shell?.threads.find((entry) => entry.id === threadId) ?? null;
  const provider = shell?.providers.find((entry) => entry.profile.id === thread?.profileId);

  // Follow the stream only while the person is already at the bottom; never yank them back
  // if they scrolled up to read.
  useEffect(() => {
    const element = scroller.current;
    if (element === null || !follow.current) return;
    element.scrollTop = element.scrollHeight;
  });

  function onScroll() {
    const element = scroller.current;
    if (element === null) return;
    follow.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOW_MARGIN_PX;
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

  const groups = groupByRun(data);
  const olderGroups = older === null ? [] : groupByRun(older);
  const openRequests = data.requests.filter((request) => request.status === "open");
  const showLoadOlder = data.hasOlder || older?.hasOlder === true;

  return (
    <div className="thread">
      <div className="thread__scroll" ref={scroller} onScroll={onScroll}>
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
            <RunBlock group={group} provider={provider} key={"older-" + group.run.id} />
          ))}
          {older === null && groups.length === 0 && (
            <div className="thread__empty">
              <EmptyState
                title={thread?.title ?? "New thread"}
                icon="thread"
                description="Describe a task below to start."
              />
            </div>
          )}
          {groups.map((group) => (
            <RunBlock group={group} provider={provider} key={group.run.id} />
          ))}
          {status === "resyncing" && (
            <div className="notice" role="status">
              <Icon name="refresh" /> Catching up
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
          {openRequests.map((request) => (
            <RequestCard
              key={request.request.id}
              request={request}
              busy={deciding === request.request.id}
              onDecide={(decision) => void decide(request.request.id, decision)}
            />
          ))}
        </div>
      )}

      <div className="thread__foot">
        {thread && <Composer thread={thread} textareaRef={null} />}
      </div>
    </div>
  );
}

/** One run: the person's message, then what the agent did, in arrival order. */
function RunBlock({ group, provider }: { group: RunGroup; provider: ProviderEntry | undefined }) {
  const running = group.run.status === "running" || group.run.status === "queued";
  const userMessages = group.items.filter((entry) => entry.item.type === "user_message");
  const agentItems = group.items.filter((entry) => entry.item.type !== "user_message");

  return (
    <section className="run" aria-label={running ? "Turn in progress" : "Turn"}>
      {userMessages.map((entry) => (
        <TranscriptItem item={entry.item} key={entry.item.id} />
      ))}
      {agentItems.length > 0 && provider && (
        <div className="run__agent">
          <ProviderBadge {...badgeForProfile(provider.profile)} model={group.run.model.model} />
        </div>
      )}
      {agentItems.length === 0 && running && (
        <div className="thinking" role="status" aria-label="Agent is working">
          <span />
          <span />
          <span />
        </div>
      )}
      {agentItems.map((entry) => (
        <TranscriptItem item={entry.item} key={entry.item.id} />
      ))}
      {group.run.failure && (
        <div className="notice notice--danger" role="alert">
          <Icon name="circle-x" />
          <p>{group.run.failure.message}</p>
        </div>
      )}
    </section>
  );
}

/** Prepends a history page's runs and items to the pages already loaded. */
export function mergePages(
  current: HistoryPage | null,
  page: { runs: Run[]; items: ThreadItem[]; hasOlder: boolean },
): HistoryPage {
  if (current === null) {
    return { runs: page.runs, items: page.items, hasOlder: page.hasOlder };
  }
  return {
    runs: [...page.runs, ...current.runs],
    items: [...page.items, ...current.items],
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
