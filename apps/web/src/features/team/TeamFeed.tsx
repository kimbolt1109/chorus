import type { TeamMessage, TeamRun, TeamTask } from "@chorus/core";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { useShortcut } from "@/features/palette/useShortcut";
import { usePreferences } from "@/features/sync/usePreferences";
import { isSendKey } from "@/lib/keyboard";
import { Button } from "@/ui/controls/Button";
import { Icon } from "@/ui/icons/Icon";

import { useTeamDraft } from "./useTeamDraft";

interface RecipientOption {
  value: string;
  label: string;
}

function buildRecipients(run: TeamRun, tasks: readonly TeamTask[]): RecipientOption[] {
  const options: RecipientOption[] = [{ value: "all", label: "To everyone" }];
  const seen = new Set<string>(["all", "user"]);

  if (run.conductorThreadId && !seen.has(run.conductorThreadId)) {
    seen.add(run.conductorThreadId);
    options.push({ value: run.conductorThreadId, label: "Conductor" });
  }

  for (const task of tasks) {
    const threadIds =
      task.workerThreadIds.length > 0
        ? task.workerThreadIds
        : task.activeThreadId !== null
          ? [task.activeThreadId]
          : [];
    threadIds.forEach((threadId, idx) => {
      if (seen.has(threadId)) return;
      seen.add(threadId);
      const suffix = threadIds.length > 1 ? ` ${String.fromCharCode(65 + idx)}` : "";
      options.push({ value: threadId, label: `Worker${suffix} · ${task.planned.id}` });
    });
  }

  options.push({ value: "user", label: "You (note)" });
  return options;
}

/** Conversation feed with recipient selector, Mod+Shift+M focus, IME guard, smart scroll-follow. */
export function TeamFeed({
  run,
  tasks,
  messages,
  busy,
  onPost,
}: {
  run: TeamRun;
  tasks: readonly TeamTask[];
  messages: readonly TeamMessage[];
  busy: boolean;
  onPost(to: string, text: string): Promise<boolean>;
}) {
  const draft = useTeamDraft(run.id);
  const [unreadWhileScrolled, setUnreadWhileScrolled] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const recipients = useMemo(() => buildRecipients(run, tasks), [run, tasks]);

  const activeRecipient = recipients.some((item) => item.value === draft.recipient)
    ? draft.recipient
    : "all";
  const recipientNames = useMemo(
    () => new Map(recipients.map((item) => [item.value, item.label])),
    [recipients],
  );

  useShortcut("Mod+Shift+M", () => {
    inputRef.current?.focus();
  });

  useEffect(() => {
    const element = scrollerRef.current;
    if (element === null) return;
    if (stickToBottomRef.current) {
      element.scrollTop = element.scrollHeight;
      setUnreadWhileScrolled(false);
    } else if (messages.length > 0) {
      setUnreadWhileScrolled(true);
    }
  }, [messages.length]);

  function handleScroll() {
    const element = scrollerRef.current;
    if (element === null) return;
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight <= 48;
    stickToBottomRef.current = nearBottom;
    if (nearBottom) setUnreadWhileScrolled(false);
  }

  function jumpToLatest() {
    const element = scrollerRef.current;
    if (element === null) return;
    stickToBottomRef.current = true;
    element.scrollTop = element.scrollHeight;
    setUnreadWhileScrolled(false);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const { text } = draft;
    if (text.trim() === "" || busy) return;
    const ok = await onPost(activeRecipient, text.trim());
    if (ok) {
      draft.removeSent(text);
      stickToBottomRef.current = true;
    }
  }

  const { preferences } = usePreferences();
  const canPost = run.status !== "completed" && run.status !== "cancelled";
  const isOver = !canPost || run.status === "failed";

  return (
    <section className="feed-wrap" aria-labelledby="team-feed-heading">
      <div className="feed-head">
        <h3 id="team-feed-heading">Conversation</h3>
        <span className="faint num">
          {messages.length} {messages.length === 1 ? "message" : "messages"}
        </span>
      </div>

      <div className="feed-scroll" ref={scrollerRef} onScroll={handleScroll}>
        <div className="feed" role="log" aria-label="Team conversation" aria-live="polite">
          {messages.length === 0 && (
            <p className="faint feed__empty">No messages yet. Agents talk here as they work.</p>
          )}
          {messages.map((message) => (
            <FeedMessage
              key={message.id}
              message={message}
              recipientNames={recipientNames}
              isOver={isOver}
            />
          ))}
        </div>
      </div>

      {unreadWhileScrolled && (
        <div className="feed-jump">
          <Button variant="secondary" icon="chevron-down" onClick={jumpToLatest}>
            Jump to latest
          </Button>
        </div>
      )}

      {canPost && (
        <form className="feed-compose" onSubmit={(event) => void submit(event)}>
          <div className="feed-compose__box">
            <label className="sr-only" htmlFor="team-message">
              Message the team
            </label>
            <textarea
              ref={inputRef}
              id="team-message"
              className="feed-compose__input"
              rows={2}
              placeholder="Message the team…"
              value={draft.text}
              onChange={(event) => draft.setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (isSendKey(event, preferences.sendKey)) {
                  event.preventDefault();
                  void submit(event);
                }
              }}
            />
            <div className="feed-compose__bar">
              <label className="sr-only" htmlFor="team-recipient">
                Recipient
              </label>
              <select
                id="team-recipient"
                className="select feed-compose__recipient"
                aria-label="Recipient"
                value={activeRecipient}
                onChange={(event) => draft.setRecipient(event.target.value)}
              >
                {recipients.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <span className="spacer" />
              <Button
                type="submit"
                variant="primary"
                icon="arrow-up"
                disabled={busy || draft.text.trim() === ""}
              >
                Send
              </Button>
            </div>
          </div>
        </form>
      )}
    </section>
  );
}

/** Whether what the owner said has reached anyone; null for messages that are for no agent. */
function deliveryOf({ deliveredTo }: TeamMessage, isOver: boolean): string | null {
  if (deliveredTo === undefined) return null;
  if (deliveredTo.length === 1) return "Given to 1 agent";
  if (deliveredTo.length > 1) return `Given to ${deliveredTo.length} agents`;
  return isOver ? "No agent was given this" : "Waiting for the next agent";
}

function FeedMessage({
  message,
  recipientNames,
  isOver,
}: {
  message: TeamMessage;
  recipientNames: ReadonlyMap<string, string>;
  isOver: boolean;
}) {
  const delivery = deliveryOf(message, isOver);
  const fromUser = message.from.role === "user";
  const fromSystem = message.from.role === "system";
  const targetLabel =
    message.to === "all"
      ? null
      : message.to === "user"
        ? "you"
        : (recipientNames.get(message.to) ?? shortId(message.to));

  return (
    <div className={"fm" + (fromUser ? " fm--user" : fromSystem ? " fm--system" : "")}>
      <div className="fm__head">
        {fromSystem ? (
          <Icon name="info" size="sm" />
        ) : fromUser ? (
          <Icon name="user" size="sm" />
        ) : (
          <span className="fm__avatar" aria-hidden="true">
            {message.from.label.slice(0, 2)}
          </span>
        )}
        <span className="fm__name">{fromUser ? "You" : message.from.label}</span>
        {targetLabel !== null && (
          <span className="fm__to">
            <Icon name="corner-down-right" size="sm" />
            <span>{targetLabel}</span>
          </span>
        )}
        <span className="spacer" />
        <span className="fm__time num">{timeOf(message.at)}</span>
      </div>
      <div className="fm__text">{message.text}</div>
      {delivery !== null && <div className="fm__delivery faint">{delivery}</div>}
    </div>
  );
}

function shortId(id: string): string {
  return id.length > 12 ? id.slice(0, 8) + "…" : id;
}

function timeOf(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
