import type { TurnItem } from "@chorus/core";
import { useLayoutEffect } from "react";

import { useFollowStream } from "./useFollowStream";
import { useLiveOutput } from "./useLiveOutput";
import { useRowBody } from "./useRowBody";

type ReasoningItem = Extract<TurnItem, { type: "reasoning" }>;

/** A block of the agent's thinking: open and live while it is written, one line once done. */
export function ReasoningRow({ item, threadId }: { item: ReasoningItem; threadId?: string }) {
  const writing = item.streaming && item.status === "running";
  const live = useLiveOutput(threadId, item.id, writing);
  const text = item.streaming ? (live ?? item.text) : item.text;
  const { hasBody, onToggle } = useRowBody(item.streaming);
  const follow = useFollowStream();
  useLayoutEffect(() => {
    if (writing) follow();
  }, [follow, writing, text]);
  // A saved first line is whole once a line break follows it; until then the live text knows more.
  const heading = /\S.*\n/.test(item.text) ? item.text : text;
  return (
    <details
      className="tool tool--standalone tool--reasoning"
      open={item.streaming}
      onToggle={onToggle}
    >
      <summary className="tool__row">
        <span className="tool__verb">Thinking</span>
        <span className="tool__target truncate">{firstLine(heading)}</span>
      </summary>
      {hasBody && (
        <div className="tool__body">
          <pre className="snippet snippet--reasoning">{text}</pre>
        </div>
      )}
    </details>
  );
}

function firstLine(text: string): string {
  const line = text.split("\n").find((candidate) => candidate.trim() !== "");
  return line?.slice(0, 160) ?? "";
}
