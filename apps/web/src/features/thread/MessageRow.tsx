import { newestText, type TurnItem } from "@chorus/core";
import { useLayoutEffect, useMemo } from "react";

import { renderMarkdown } from "./markdown";
import { useFollowStream } from "./useFollowStream";
import { useLiveOutput } from "./useLiveOutput";

type MessageItem = Extract<TurnItem, { type: "assistant_message" }>;

/** What the agent says. While it is written, the live stream is ahead of the saved text. */
export function MessageRow({ item, threadId }: { item: MessageItem; threadId?: string }) {
  const writing = item.streaming && item.status === "running";
  const live = useLiveOutput(threadId, item.id, writing);
  const text = item.streaming ? newestText(item.text, live) : item.text;
  const prose = useMemo(() => renderMarkdown(text), [text]);
  const follow = useFollowStream();
  useLayoutEffect(() => {
    if (writing) follow();
  }, [follow, writing, text]);
  return (
    <section className="turn turn--agent" aria-label="Assistant">
      <div className="turn__body">
        <div className="prose">
          {prose}
          {item.streaming && <span className="caret" aria-label="Writing" />}
        </div>
      </div>
    </section>
  );
}
