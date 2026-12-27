import { OUTPUT_TAIL_CHARS, type TurnItem } from "@chorus/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/ui/controls/Button";
import { Spinner } from "@/ui/display/Spinner";

import { CutNote } from "./CutNote";
import { useFollowStream } from "./useFollowStream";
import { useLiveOutput } from "./useLiveOutput";
import { useRowBody } from "./useRowBody";
import { useWorkspaceRoot } from "./useWorkspaceRoot";
import { relativeToRoot } from "./workspacePaths";

/** A page with more text than this in one block takes long to lay out, so the rest is on request. */
const WINDOW_CHARS = 32_768;

type CommandItem = Extract<TurnItem, { type: "command" }>;

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function CommandCard({
  item,
  threadId,
  turnOver = false,
  onStop,
}: {
  item: CommandItem;
  threadId?: string;
  /** Its turn has ended, so Stop ends the programs left in the background and no turn. */
  turnOver?: boolean;
  onStop?(): void;
}) {
  const workspaceRoot = useWorkspaceRoot();
  // The workspace root is the default directory, so only a different one is worth showing.
  const shownCwd = item.cwd ? relativeToRoot(item.cwd, workspaceRoot) : null;
  const running = item.status === "running";
  const liveOutput = useLiveOutput(threadId, item.id, running);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [showAll, setShowAll] = useState(false);
  /** Where the shown text starts while the reader is scrolled up; it grows then instead of moving. */
  const [heldStart, setHeldStart] = useState<number | null>(null);
  const outRef = useRef<HTMLPreElement>(null);
  const followRef = useRef(true);
  const keepBelow = useRef<number | null>(null);
  const watched = useRef(running);

  useEffect(() => {
    if (!running) return;
    setElapsedSeconds(0);
    const timer = window.setInterval(() => {
      setElapsedSeconds((current) => current + 1);
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [running, item.id]);

  const displayedOutput = running
    ? (liveOutput ?? item.outputPreview ?? "")
    : (item.outputPreview ?? liveOutput ?? "");

  const tailStart = Math.max(0, displayedOutput.length - WINDOW_CHARS);
  const start = showAll ? 0 : Math.min(heldStart ?? tailStart, tailStart);
  const shownOutput = displayedOutput.slice(start);
  const cut =
    displayedOutput === item.outputPreview
      ? item.outputTruncated
      : displayedOutput.length >= OUTPUT_TAIL_CHARS;

  // Reading the height lays the page out, so commands that were over before they were shown skip it.
  const follow = useFollowStream();
  useLayoutEffect(() => {
    if (running) watched.current = true;
    if (!watched.current) return;
    const element = outRef.current;
    if (element !== null && followRef.current) element.scrollTop = element.scrollHeight;
    else if (element !== null && keepBelow.current !== null) {
      element.scrollTop = element.scrollHeight - keepBelow.current;
    }
    keepBelow.current = null;
    if (running) follow();
  }, [follow, running, displayedOutput, start]);

  function onOutputScroll() {
    const element = outRef.current;
    if (element === null) return;
    const atEnd = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
    followRef.current = atEnd;
    setHeldStart((held) => (atEnd ? null : (held ?? start)));
  }

  /** The earlier text goes in front of the line the reader is at, which must not move. */
  function showWholeOutput() {
    const element = outRef.current;
    if (element !== null) keepBelow.current = element.scrollHeight - element.scrollTop;
    setShowAll(true);
  }

  const failed = item.status === "failed" || item.status === "declined";
  const hasOutput = displayedOutput !== "" || running;
  const holdsOpen =
    hasOutput && (running || failed || (item.exitCode !== undefined && item.exitCode !== 0));
  const { hasBody, onToggle } = useRowBody(holdsOpen);

  return (
    <details
      className="tool cmdcard"
      data-status={failed ? "error" : running ? "running" : undefined}
      open={holdsOpen}
      onToggle={onToggle}
    >
      <summary className="tool__row">
        <span className="tool__verb">{running ? "Running" : "Ran"}</span>
        <code className="tool__target truncate">{item.command}</code>
        {shownCwd !== null && (
          <span className="tool__cwd truncate" title={item.cwd ?? undefined}>
            {shownCwd}
          </span>
        )}
        {item.exitCode !== undefined && (
          <span
            className={
              "thread-chip " + (item.exitCode === 0 ? "thread-chip--ok" : "thread-chip--warn")
            }
          >
            exit {item.exitCode}
          </span>
        )}
        {failed && item.exitCode === undefined && (
          <span className="thread-chip thread-chip--warn">
            {item.status === "failed" ? "Failed" : "Declined"}
          </span>
        )}
        {running && <Spinner label="Running" />}
        {running && (
          <span className="tool__meta cmdcard__timer num" aria-label="Elapsed time">
            {formatElapsed(elapsedSeconds)}
          </span>
        )}
      </summary>
      {hasOutput && hasBody && (
        <div className="tool__body">
          {running && onStop && (
            <Button variant="ghost" className="btn--chip cmdcard__stop" onClick={onStop}>
              {turnOver ? "Stop background work" : "Stop the turn"}
            </Button>
          )}
          {start > 0 ? (
            <div className="cmdcard__window">
              <span className="tool__cut">
                Showing the last {Math.round(shownOutput.length / 1_024)} KB
              </span>
              <Button variant="ghost" className="btn--chip" onClick={showWholeOutput}>
                Show all
              </Button>
            </div>
          ) : (
            cut && <CutNote />
          )}
          <pre
            ref={outRef}
            className="cmdcard__out"
            aria-label="Command output"
            onScroll={onOutputScroll}
          >
            {shownOutput}
            {running && <span className="caret" aria-hidden="true" />}
          </pre>
        </div>
      )}
    </details>
  );
}
