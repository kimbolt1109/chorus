import type { Council } from "@chorus/core";
import { useState, type KeyboardEvent } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { FORMAT_LABELS } from "./councilView";

/**
 * Asks the same voices a follow-up: a new round in which they also see the earlier decision.
 * The format and group stay as they were, so they are shown, not offered.
 */
export function FollowUp({
  council,
  groupName,
  onAsked,
}: {
  council: Council;
  groupName: string | null;
  onAsked(next: Council): void;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const question = text.trim();

  async function send() {
    if (question === "" || sending) return;
    setSending(true);
    try {
      const next = await client.call("councils.followUp", { councilId: council.id, question });
      setText("");
      onAsked(next);
    } catch (failure) {
      toast({
        kind: "danger",
        title: "Could not ask the follow-up",
        message: failure instanceof Error ? failure.message : "Try again.",
      });
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  }

  return (
    <div className="council-dock">
      <form
        className="council-composer"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          className="council-composer__input"
          aria-label="Follow-up question"
          placeholder="Ask the same voices a follow-up. They will see the last decision."
          rows={2}
          maxLength={20_000}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="council-composer__row">
          <span className="council-pill">{FORMAT_LABELS[council.format]}</span>
          {groupName !== null && <span className="council-pill">{groupName}</span>}
          <span className="council-spacer" />
          <button
            type="submit"
            className="council-btn council-btn--primary council-btn--mini"
            disabled={question === "" || sending}
          >
            Send
            <Icon name="arrow-up" />
          </button>
        </div>
      </form>
    </div>
  );
}
