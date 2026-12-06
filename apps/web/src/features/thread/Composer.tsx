import type { PermissionMode, Thread } from "@chorus/core";
import { useEffect, useRef, useState, type KeyboardEvent, type Ref } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { useCompactLayout } from "@/features/shell/useCompactLayout";
import { useToast } from "@/ui/overlays/useToast";
import { Icon } from "@/ui/icons/Icon";
import { Kbd } from "@/ui/controls/Kbd";

import { canCycleModes, modeHint, modeLabel, modeTone, nextMode } from "./permissionModes";

const MIN_HEIGHT = 44;
const MAX_HEIGHT = 240;

export function Composer({
  thread,
  textareaRef,
  onSent,
}: {
  thread: Thread;
  /** Focused when the thread opens and when a dialog closes. */
  textareaRef: Ref<HTMLTextAreaElement>;
  onSent?(): void;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const { data: shell } = useShell();
  const compact = useCompactLayout();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [focused, setFocused] = useState(false);
  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  const [mode, setMode] = useState<PermissionMode>(thread.mode);
  const capabilities = shell?.providers.find(
    (entry) => entry.profile.id === thread.profileId,
  )?.capabilities;
  const busy = thread.status === "running" || thread.status === "starting";
  const empty = text.trim() === "";

  // Keep the local mode in step when the thread's mode changes elsewhere (fork, handoff).
  useEffect(() => {
    setMode(thread.mode);
  }, [thread.mode]);

  // Textareas do not grow on their own; size to content within a sensible range.
  useEffect(() => {
    const element = innerRef.current;
    if (element === null) return;
    element.style.height = "auto";
    element.style.height = Math.min(Math.max(element.scrollHeight, MIN_HEIGHT), MAX_HEIGHT) + "px";
  }, [text]);

  // New threads start with the composer focused on wide screens. On a narrow screen the
  // sidebar toggle keeps focus after navigation, so nothing is pulled out from under it.
  useEffect(() => {
    if (compact) return;
    innerRef.current?.focus();
  }, [thread.id, compact]);

  async function send() {
    if (empty || sending) return;
    const body = text;
    setText("");
    setSending(true);
    try {
      await client.call("threads.send", {
        threadId: thread.id,
        text: body,
        attachments: [],
        // A running turn takes new input through its queue; an idle thread starts a turn.
        delivery: "queue",
      });
      if (mode !== thread.mode) {
        await client.call("threads.update", { threadId: thread.id, patch: { mode } });
      }
      onSent?.();
    } catch (error) {
      // Keep what the person wrote so a failed send never costs them the message.
      setText(body);
      toast({
        kind: "danger",
        title: "Message not sent",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setSending(false);
      innerRef.current?.focus();
    }
  }

  async function stop() {
    try {
      await client.call("threads.interrupt", { threadId: thread.id });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not stop",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    } else if (event.key === "Escape" && busy) {
      event.preventDefault();
      void stop();
    } else if (event.key === "Tab" && event.shiftKey && canCycleModes(capabilities)) {
      event.preventDefault();
      setMode((current) => nextMode(current, capabilities?.permissionModes));
    }
  }

  return (
    <div
      className={
        "composer" + (focused ? " composer--focused" : "") + (busy ? " composer--busy" : "")
      }
    >
      {thread.queuedCount > 0 && (
        <div className="composer__queued" role="status">
          <Icon name="clock" size="sm" />
          <span>
            {thread.queuedCount} {thread.queuedCount === 1 ? "message" : "messages"} queued
          </span>
        </div>
      )}
      <textarea
        ref={(element) => {
          innerRef.current = element;
          if (typeof textareaRef === "function") textareaRef(element);
          else if (textareaRef !== null && "current" in textareaRef) textareaRef.current = element;
        }}
        className="composer__text"
        aria-label="Message"
        placeholder={busy ? "Queue a message for when this turn finishes" : "Describe a task"}
        value={text}
        rows={1}
        disabled={sending}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
      <div className="composer__bar">
        <button
          type="button"
          className="pill"
          data-tone={modeTone(mode)}
          title={modeHint(mode) + " Press Shift+Tab to change."}
          aria-label={"Permission mode: " + modeLabel(mode) + ". " + modeHint(mode)}
          aria-keyshortcuts="Shift+Tab"
          disabled={!canCycleModes(capabilities)}
          onClick={() => setMode((current) => nextMode(current, capabilities?.permissionModes))}
        >
          <Icon name="shield" size="sm" />
          <span>{modeLabel(mode)}</span>
          {canCycleModes(capabilities) && <Icon name="refresh" size="sm" />}
        </button>
        <span className="composer__hint faint">
          <Kbd keys="Enter" /> to {busy ? "queue" : "send"}
          <Kbd keys="Shift+Enter" /> for a new line
          {canCycleModes(capabilities) && (
            <>
              <Kbd keys="Shift+Tab" /> changes the mode
            </>
          )}
        </span>
        <span className="spacer" />
        {busy ? (
          <button
            type="button"
            className="icon-btn icon-btn--stop"
            aria-label="Stop the running turn"
            aria-keyshortcuts="Escape"
            onClick={() => void stop()}
          >
            <Icon name="stop" />
          </button>
        ) : null}
        <button
          type="button"
          className="icon-btn icon-btn--send"
          aria-label={busy ? "Queue message" : "Send message"}
          aria-keyshortcuts="Enter"
          disabled={empty || sending}
          onClick={() => void send()}
        >
          <Icon name="arrow-up" />
        </button>
      </div>
    </div>
  );
}
